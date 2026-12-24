import type { DatabaseType, DBField, DBTable } from "../domain";
import { isAutoIncrement } from "../export/column-utils";

/** BigQuery and Snowflake have no CHECK. */
const WITHOUT_CHECKS: readonly DatabaseType[] = ["bigquery", "snowflake"];

const FAMILY: Partial<Record<DatabaseType, DatabaseType>> = {
  supabase: "postgresql",
  cockroachdb: "postgresql",
  mariadb: "mysql",
};

/** Where `\` escapes in a text, and `length` counts bytes. */
const LIKE_MYSQL: readonly DatabaseType[] = ["mysql", "clickhouse"];

const CAST = /::\s*(?:text|varchar|character\s+varying|numeric|integer|bigint|smallint)\b(?:\(\d+(?:,\s*\d+)?\))?/.source;

const tokens = (text: RegExp) => new RegExp([
  /(?<space>\s+)/,
  /(?<escaped>[eE]'(?:[^'\\]|''|\\[\s\S])*')/,
  text,
  /(?<quoted>"(?:[^"]|"")*"|`(?:[^`]|``)*`)/,
  /(?<word>[\p{L}_][\p{L}\p{N}_$]*)/u,
  /(?<number>\d+(?:\.\d+)?(?![\w.]))/,
  /(?<operator>[=<>!+*%-]+)/,
  /(?<mark>[(),])/,
  new RegExp(`(?<cast>${CAST}(?!\\s*\\[))`),
  /(?<bracket>\[[\p{L}_][^\]]*\])/u,
  /(?<other>[\s\S])/,
].map((part) => part.source).join("|"), "gu");
const TOKEN = tokens(/(?<text>'(?:[^']|'')*')/);
const TOKEN_MYSQL = tokens(/(?<text>'(?:[^'\\]|''|\\[\s\S])*')/);

const VALUE = `(?:'(?:[^']|'')*'|-?\\d+(?:\\.\\d+)?)`;
const ITEM = `(?:\\(${VALUE}(?:${CAST})?\\)|${VALUE})(?:${CAST})?`;
const ARRAY = `ARRAY\\[(?:${ITEM})(?:,\\s*${ITEM})*\\]`;
/** The second branch is a text, left alone whatever it holds. */
const IN_ARRAY = new RegExp(`(?<![<>!=~*])(?<operator>=\\s*ANY|<>\\s*ALL)\\s*\\((?<array>\\(${ARRAY}\\)|${ARRAY})(?:${CAST}\\[\\])?\\)|'(?:[^']|'')*'`, "gi");

/** PostgreSQL keeps `a IN ('x', 'y')` as `a = ANY (ARRAY['x', 'y'])`, which the others do not read. */
function arraysAsLists(expression: string): string {
  return expression.replace(IN_ARRAY, (match, operator?: string, array?: string) => {
    if (!operator || !array) return match;
    const values = [...array.matchAll(new RegExp(`(${VALUE})(?:${CAST})?`, "gi"))].map((item) => item[1]);
    return `${operator.startsWith("=") ? "IN" : "NOT IN"} (${values.join(", ")})`;
  });
}

/** What all the databases read alike. */
const KEYWORDS = new Set(["AND", "OR", "NOT", "IN", "IS", "NULL", "BETWEEN", "LIKE", "TRUE", "FALSE", "CASE", "WHEN", "THEN", "ELSE", "END"]);
const FUNCTIONS = new Set(["ABS", "COALESCE", "LOWER", "NULLIF", "TRIM", "UPPER"]);
const OPERATORS = /^(?:=|<>|!=|<=?|>=?|[-+*%])?-?$/;

function isBoolean(field: DBField): boolean {
  return /^bool(?:ean)?\b/i.test(field.type.trim());
}

/** MySQL refuses the whole table for a check on such a column. */
function isRefusedByMySQL(field: DBField): boolean {
  const { onDelete, onUpdate } = field.references ?? {};
  return isAutoIncrement(field) || onDelete === "SET NULL" || onUpdate === "SET NULL" || onUpdate === "CASCADE";
}

/**
 * The expression of a check as the target reads it; undefined when it has no checks, or when
 * the expression may mean nothing there: one wrong word stops the whole CREATE TABLE.
 */
export function checkExpression(
  expression: string,
  table: DBTable,
  source: DatabaseType,
  target: DatabaseType,
  quote: (name: string) => string,
): string | undefined {
  if (WITHOUT_CHECKS.includes(target)) return undefined;
  const from = FAMILY[source] ?? source;
  const to = FAMILY[target] ?? target;
  const columns = new Map(table.fields.map((field) => [field.name.toLowerCase(), field]));
  const asLists = from === "postgresql" && to !== from ? arraysAsLists(expression) : expression;
  const read = [...asLists.matchAll(LIKE_MYSQL.includes(from) ? TOKEN_MYSQL : TOKEN)];
  const next = (i: number) => read.slice(i + 1).find((token) => !token.groups!.space)?.[0] ?? "";

  if (from === to) {
    if (to !== "postgresql") return expression;
    // The columns are created with quotes: there, a bare `Price` would be read as `price`
    return read.map((token, i) => {
      const field = token.groups!.word && columns.get(token[0].toLowerCase());
      const isColumn = field && field.name !== field.name.toLowerCase() && !/^['"(.]/.test(next(i)) && !/^[.:]$/.test(read[i - 1]?.[0] ?? "");
      return isColumn ? quote(field.name) : token[0];
    }).join("");
  }

  let out = "";
  let hasBoolean = false;
  let hasNumber = false;
  const column = (name: string): boolean => {
    const field = columns.get(name.toLowerCase());
    if (!field || (to === "mysql" && isRefusedByMySQL(field))) return false;
    if (isBoolean(field)) hasBoolean = true;
    out += quote(field.name);
    return true;
  };
  for (const [i, token] of read.entries()) {
    const { space, text, quoted, word, number, operator, mark, cast, bracket } = token.groups!;
    if (space || mark) {
      out += token[0];
    } else if (text) {
      if (text.includes("\\") && (LIKE_MYSQL.includes(from) || LIKE_MYSQL.includes(to))) return undefined;
      out += text;
    } else if (number) {
      hasNumber = true;
      out += number;
    } else if (operator) {
      if (!OPERATORS.test(operator)) return undefined;
      out += operator;
    } else if (cast) {
      // pg_dump writes them everywhere; the others convert by themselves
      if (from !== "postgresql") return undefined;
    } else if (quoted?.startsWith('"') && from === "mysql") {
      if (quoted.includes("\\")) return undefined;
      out += `'${quoted.slice(1, -1).replace(/""/g, '"').replace(/'/g, "''")}'`;
    } else if (quoted || bracket) {
      if (!column(token[0].slice(1, -1))) return undefined;
    } else if (word) {
      const upper = word.toUpperCase();
      if (KEYWORDS.has(upper)) out += word;
      else if (next(i) !== "(") {
        if (!column(word)) return undefined;
      } else if (FUNCTIONS.has(upper)) out += word;
      else if (upper === "CHAR_LENGTH" || (upper === "LENGTH" && !LIKE_MYSQL.includes(from))) {
        out += to === "sqlite" ? "length" : to === "clickhouse" ? "lengthUTF8" : "char_length";
      } else return undefined;
    } else return undefined;
  }
  // SQLite and MySQL keep a boolean as 0 or 1, and check it so; the others refuse to compare them
  if (hasBoolean && hasNumber && to !== "sqlite" && to !== "mysql") return undefined;
  return out;
}
