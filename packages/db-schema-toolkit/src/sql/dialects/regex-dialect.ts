import type { DatabaseType, DBCheck } from "../../domain";
import type { ParseResult, ParsedTable, ParsedColumn, ParsedRelationship } from "../../parsing/types";
import { foreignKeyPairs } from "../../parsing/foreign-key";
import { sqlActions } from "../../parsing/referential-actions";
import { addIndex } from "../add-index";

// One identifier: quoted ("x", `x`, [x]) or bare. Quoted forms may hold dashes and dots.
const IDENT = String.raw`(?:"[^"]+"|\`[^\`]+\`|\[[^\]]+\]|'[^']+'|\w+)`;
// Dotted, optionally quoted, qualified name such as `my-project.ds.t` or warehouse.public.events.
const QUALIFIED = String.raw`${IDENT}(?:\s*\.\s*${IDENT})*`;

// The columns of a foreign key and what it refers to
const FOREIGN_KEY = String.raw`FOREIGN\s+KEY\s*\(\s*(${IDENT}(?:\s*,\s*${IDENT})*)\s*\)\s*REFERENCES\s+(${QUALIFIED})\s*\(\s*(${IDENT}(?:\s*,\s*${IDENT})*)\s*\)`;

const DROP_TABLES = new RegExp(
  String.raw`^DROP\s+(?:TEMPORARY\s+|EXTERNAL\s+|MATERIALIZED\s+)?(?:TABLE|VIEW)\s+(?:IF\s+EXISTS\s+)?(${QUALIFIED}(?:\s*,\s*${QUALIFIED})*)`,
  "i",
);

/** The tables and views that a DROP takes away; undefined for another statement. */
export function droppedTables(stmt: string): { name: string; schema?: string }[] | undefined {
  return stmt.match(DROP_TABLES)?.[1]!.match(new RegExp(QUALIFIED, "g"))!.map(splitQualifiedName);
}

const NUMBERS_COLUMN = new RegExp(
  String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${QUALIFIED})\s+ALTER\s+(?:COLUMN\s+)?(${IDENT})\s+` +
    String.raw`(?:SET\s+DEFAULT\s+(nextval\s*\([^;]*\))|ADD\s+GENERATED\s+(?:ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY\b[^;]*)\s*$`,
  "i",
);

/** How pg_dump numbers a column, after its CREATE TABLE: a sequence as default, or an identity. */
export function numberedColumn(stmt: string): { name: string; schema?: string; column: string; default: string } | undefined {
  const match = NUMBERS_COLUMN.exec(stmt);
  return match ? { ...splitQualifiedName(match[1]!), column: unquote(match[2]!), default: match[3] ?? "autoincrement()" } : undefined;
}

/** As a foreign key names a table: another schema can have one of the same name. */
export function qualified({ name, schema }: { name: string; schema?: string }): string {
  return schema ? `${schema}.${name}` : name;
}

export function parseWithRegex(sql: string, _dbType: DatabaseType): ParseResult {
  const tables: ParsedTable[] = [];
  const relationships: ParsedRelationship[] = [];

  // Match CREATE TABLE headers; the body is read with a balanced-parenthesis scan
  const createTableRegex = new RegExp(
    String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:TEMP|TEMPORARY|TRANSIENT|EXTERNAL)\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QUALIFIED})\s*\(`,
    "gi",
  );

  let match;
  while ((match = createTableRegex.exec(sql)) !== null) {
    const openIndex = match.index + match[0].length - 1;
    const closeIndex = findClosingParen(sql, openIndex);
    if (closeIndex === -1) continue;

    const { name: tableName, schema } = splitQualifiedName(match[1]!);
    const { body, checks } = cutChecks(sql.slice(openIndex + 1, closeIndex));
    createTableRegex.lastIndex = closeIndex + 1;

    const columns = parseColumns(body);
    const tableRels = parseInlineFK(body, qualified({ name: tableName, schema }));
    relationships.push(...tableRels);

    const table: ParsedTable = { name: tableName, schema, columns, indexes: [], checks, isView: false };
    applyTableKeys(table, body);
    tables.push(table);
  }

  // Match CREATE VIEW
  const createViewRegex = new RegExp(
    String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:SECURE|RECURSIVE)\s+)?(?:MATERIALIZED\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QUALIFIED})`,
    "gi",
  );

  while ((match = createViewRegex.exec(sql)) !== null) {
    const { name, schema } = splitQualifiedName(match[1]!);
    tables.push({
      name,
      schema,
      columns: [],
      indexes: [],
      isView: true,
    });
  }

  // ALTER TABLE FK
  const alterFKRegex = new RegExp(
    String.raw`ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${QUALIFIED})\s+ADD\s+(?:CONSTRAINT\s+${IDENT}\s+)?${FOREIGN_KEY}`,
    "gi",
  );

  while ((match = alterFKRegex.exec(sql)) !== null) {
    relationships.push(...foreignKeyPairs({
      sourceTable: qualified(splitQualifiedName(match[1]!)),
      sourceColumns: columnList(match[2]!),
      targetTable: qualified(splitQualifiedName(match[3]!)),
      targetColumns: columnList(match[4]!),
      ...sqlActions(sql.slice(alterFKRegex.lastIndex)),
    }));
  }

  return { tables, relationships };
}

function columnList(written: string): string[] {
  return written.match(new RegExp(IDENT, "g"))!.map(unquote);
}

function unquote(ident: string): string {
  const first = ident[0];
  if (first === '"' || first === "`" || first === "'" || first === "[") {
    return ident.slice(1, -1);
  }
  return ident;
}

/**
 * Split a qualified name into its parts. A single backticked name may hold the
 * whole path (BigQuery `my-project.dataset.table`), so backticked parts are split on dots.
 */
function splitQualifiedName(raw: string): { name: string; schema?: string } {
  const parts: string[] = [];
  const partRegex = new RegExp(IDENT, "g");
  let part;
  while ((part = partRegex.exec(raw)) !== null) {
    const token = part[0];
    if (token.startsWith("`")) {
      parts.push(...unquote(token).split(".").filter(Boolean));
    } else {
      parts.push(unquote(token));
    }
  }
  const name = parts[parts.length - 1] ?? raw;
  // Keep the first qualifier part as schema (e.g. "mydb." or "warehouse.public.")
  const schema = parts.length > 1 ? parts[0] : undefined;
  return { name, schema };
}

/** Skip a quoted section starting at `index`; returns the index just past it. */
function skipQuoted(text: string, index: number): number {
  const quote = text[index]!;
  let i = index + 1;
  while (i < text.length) {
    if (text[i] === "\\" && quote === "'") {
      i += 2;
      continue;
    }
    if (text[i] === quote) {
      if (text[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return text.length;
}

function isQuote(char: string | undefined): boolean {
  return char === "'" || char === '"' || char === "`";
}

/** Index of the `)` matching the `(` at `openIndex`, or -1 when unbalanced. */
export function findClosingParen(text: string, openIndex: number): number {
  let depth = 0;
  let i = openIndex;
  while (i < text.length) {
    const char = text[i];
    if (isQuote(char)) {
      i = skipQuoted(text, i);
      continue;
    }
    if (char === "(") depth++;
    if (char === ")") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

const CHECK = new RegExp(String.raw`(?:\bCONSTRAINT\s+(?:(${IDENT})\s+)?)?\bCHECK\s*(?=\()`, "iy");
const CHECK_OPTIONS = /(?:\s+(?:NO\s+INHERIT|NOT\s+VALID|(?:NOT\s+)?ENFORCED))*/iy;
/** ClickHouse writes no parentheses, or some that end before the expression does. */
const BARE_CHECK = new RegExp(String.raw`^(?:ADD\s+)?CONSTRAINT\s+(${IDENT})\s+CHECK\b\s*(\S[\s\S]*)$`, "i");
/** All that is left of a check that stood alone, in a table or in an ALTER TABLE. */
const NOTHING_ELSE = /^(?:(?:WITH\s+(?:NO)?CHECK\s+)?ADD)?$/i;

/** Takes the checks out of one column, one constraint or one action of an ALTER TABLE. */
function cutPartChecks(part: string): { rest: string; checks: DBCheck[] } {
  const checks: DBCheck[] = [];
  let rest = "";
  let start = 0;
  let depth = 0;
  let i = 0;
  while (i < part.length) {
    const char = part[i]!;
    if (isQuote(char)) {
      i = skipQuoted(part, i);
      continue;
    }
    if (char === "(") depth++;
    if (char === ")") depth--;
    CHECK.lastIndex = i;
    const head = depth === 0 && /c/i.test(char) ? CHECK.exec(part) : null;
    const close = head ? findClosingParen(part, CHECK.lastIndex) : -1;
    if (!head || close === -1) {
      i++;
      continue;
    }
    CHECK_OPTIONS.lastIndex = close + 1;
    // MySQL does nothing with a check that is NOT ENFORCED: exported, it could refuse rows
    if (!/NOT\s+ENFORCED/i.test(CHECK_OPTIONS.exec(part)![0])) {
      checks.push(toCheck(head[1], part.slice(CHECK.lastIndex + 1, close)));
    }
    rest += part.slice(start, i);
    start = i = CHECK_OPTIONS.lastIndex;
  }
  rest = (rest + part.slice(start)).trim();
  const bare = NOTHING_ELSE.test(rest) ? null : BARE_CHECK.exec(part);
  return bare ? { rest: "", checks: [toCheck(bare[1], bare[2]!)] } : { rest, checks };
}

function toCheck(name: string | undefined, expression: string): DBCheck {
  return { ...(name && { name: unquote(name) }), expression: expression.trim() };
}

/** Takes the checks out of what a CREATE TABLE has between its parentheses, or an ALTER TABLE after the name. */
function cutChecks(body: string): { body: string; checks: DBCheck[]; cut: boolean } {
  if (!/\bCHECK\b/i.test(body)) return { body, checks: [], cut: false };
  const parts = splitTopLevel(body);
  const read = parts.map(cutPartChecks);
  if (read.every(({ rest }, i) => rest === parts[i])) return { body, checks: [], cut: false };
  const others = read.map(({ rest }) => rest).filter((rest) => !NOTHING_ELSE.test(rest));
  return { body: others.join(",\n"), checks: read.flatMap(({ checks }) => checks), cut: true };
}

const CREATE_HEAD = new RegExp(String.raw`^CREATE\s+(?:\w+\s+){0,3}TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QUALIFIED})\s*(?=\()`, "i");
const ALTER_HEAD = new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${QUALIFIED})\s+`, "i");

/**
 * The checks that a statement gives to a table, and the statement without them: a parser
 * needs none of what they can hold. Empty when there was nothing else.
 */
export function takeChecks(stmt: string): { sql: string; checks: DBCheck[]; table?: { name: string; schema?: string } } {
  const create = CREATE_HEAD.exec(stmt);
  const head = create ?? ALTER_HEAD.exec(stmt);
  if (!head) return { sql: stmt, checks: [] };
  const start = create ? head[0].length + 1 : head[0].length;
  const end = create ? findClosingParen(stmt, start - 1) : stmt.length;
  const { body, checks, cut } = cutChecks(stmt.slice(start, end));
  if (end === -1 || !cut) return { sql: stmt, checks: [] };
  return {
    sql: body || create ? stmt.slice(0, start) + body + stmt.slice(end) : "",
    checks,
    table: splitQualifiedName(head[1]!),
  };
}

const GENERIC_TYPE = /\b(?:STRUCT|ARRAY|MAP|RANGE)\s*$/i;

/** Split on commas outside parentheses, `STRUCT<…>` / `ARRAY<…>` and quotes. */
function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let parenDepth = 0;
  let angleDepth = 0;
  let start = 0;
  let i = 0;
  while (i < body.length) {
    const char = body[i];
    if (isQuote(char)) {
      i = skipQuoted(body, i);
      continue;
    }
    if (char === "(") parenDepth++;
    else if (char === ")") parenDepth--;
    else if (char === "<" && (angleDepth > 0 || GENERIC_TYPE.test(body.slice(start, i)))) angleDepth++;
    else if (char === ">" && angleDepth > 0) angleDepth--;
    else if (char === "," && parenDepth === 0 && angleDepth === 0) {
      parts.push(body.slice(start, i).trim());
      start = i + 1;
    }
    i++;
  }
  const last = body.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

const TYPE_NAME = /^(?:double\s+precision|(?:national\s+)?(?:character|char)\s+varying|bit\s+varying|(?:(?:"[^"]+"|\w+)\.)*(?:"[^"]+"|\w+))/i;
const TYPE_END = /^(?:\s+with\s+time\s+zone|(?:\s+(?:unsigned|zerofill))+)?(?:\s*\[\d*\])*/i;

/** Read a type name followed by optional `<…>` and `(…)` sections, then what else belongs to it: `unsigned`, `[]`. */
function readType(text: string): string {
  const head = text.match(TYPE_NAME);
  if (!head) return "";
  let end = head[0].length;
  for (const [open, close] of [["<", ">"], ["(", ")"]] as const) {
    const gap = text.slice(end).match(/^\s*/)![0].length;
    if (text[end + gap] !== open) continue;
    let depth = 0;
    for (let i = end + gap; i < text.length; i++) {
      if (text[i] === open) depth++;
      if (text[i] === close && --depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  end += text.slice(end).match(TYPE_END)![0].length;
  return text.slice(0, end).trim();
}

/** A default that is one text, one number, one word or one call, with its cast. */
const DEFAULT = /(?<!\b(?:BY|SET)\s+)\bDEFAULT\s+('(?:[^']|'')*'|-?[\d.]+|[\w.]+(?:\s*\([^()]*\))?)((?:\s*::\s*(?:(?:"[^"]+"|\w+)\.)*(?:"[^"]+"|\w+)(?:\s*\[\])*)*)/i;
const NUMBERED = /\b(?:AUTO_?INCREMENT|IDENTITY)\b/i;

function readDefault(modifiers: string): string | undefined {
  const [, value, cast] = DEFAULT.exec(modifiers.split(/\b(?:REFERENCES|CHECK|COMMENT)\b/i)[0]!) ?? [];
  if (value === undefined) return NUMBERED.test(modifiers) ? "autoincrement()" : undefined;
  if (cast) return value + cast;
  if (/^null$/i.test(value)) return undefined;
  return value.startsWith("'") ? value.slice(1, -1) : value;
}

const COLUMN_HEAD = new RegExp(String.raw`^(${IDENT})\s+`);
const INLINE_REFERENCES = new RegExp(
  String.raw`\bREFERENCES\s+(${QUALIFIED})\s*\(\s*(${IDENT})\s*\)`,
  "i",
);

function parseColumns(body: string): ParsedColumn[] {
  const columns: ParsedColumn[] = [];

  for (const part of splitTopLevel(body)) {
    // Skip constraints
    if (/^\s*(PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK|CONSTRAINT|INDEX|KEY)\b/i.test(part)) {
      continue;
    }

    const head = part.match(COLUMN_HEAD);
    if (!head) continue;
    const type = readType(part.slice(head[0].length));
    if (!type) continue;
    // Inspect modifiers after the type only, so STRUCT<… NOT NULL> fields don't leak out
    const modifiers = part.slice(head[0].length + type.length);

    const column: ParsedColumn = {
      name: unquote(head[1]!),
      type,
      primaryKey: /PRIMARY\s+KEY/i.test(modifiers),
      unique: /\bUNIQUE\b/i.test(modifiers),
      // A key says NOT NULL by itself.
      nullable: !/NOT\s+NULL|PRIMARY\s+KEY/i.test(modifiers),
      default: readDefault(modifiers),
    };

    const ref = modifiers.match(INLINE_REFERENCES);
    if (ref) {
      column.references = {
        table: qualified(splitQualifiedName(ref[1]!)),
        column: unquote(ref[2]!),
        ...sqlActions(modifiers.slice(ref.index! + ref[0].length)),
      };
    }

    columns.push(column);
  }

  return columns;
}

const TABLE_KEY = new RegExp(
  String.raw`^(?:CONSTRAINT\s+(${IDENT})\s+)?(PRIMARY\s+KEY|UNIQUE)\b(?:\s+(?:KEY|INDEX|(?:NON)?CLUSTERED|NULLS\s+(?:NOT\s+)?DISTINCT)\b)*(?:\s+(${IDENT}))?\s*(?=\()`,
  "i",
);
const KEY_COLUMN = new RegExp(String.raw`^(${IDENT})(?:\s+(?:ASC|DESC))?$`, "i");

/** The primary key and the unique constraints written after the columns. */
function applyTableKeys(table: ParsedTable, body: string): void {
  for (const part of splitTopLevel(body)) {
    const head = TABLE_KEY.exec(part);
    if (!head) continue;
    const parts = splitTopLevel(part.slice(head[0].length + 1, findClosingParen(part, head[0].length)));
    const names = parts.map((column) => KEY_COLUMN.exec(column)?.[1]);
    // MySQL's `name(10)`: unique on 10 characters is not unique on the column
    if (names.some((name) => !name)) continue;
    const columns = names.map((name) => unquote(name!));
    if (/^unique/i.test(head[2]!)) {
      const name = head[1] ?? head[3];
      addIndex(table, name && unquote(name), columns, true);
      continue;
    }
    for (const col of table.columns) {
      if (columns.some((name) => name.toLowerCase() === col.name.toLowerCase())) {
        col.primaryKey = true;
        col.nullable = false;
      }
    }
  }
}

function parseInlineFK(body: string, tableName: string): ParsedRelationship[] {
  const relationships: ParsedRelationship[] = [];
  const fkRegex = new RegExp(FOREIGN_KEY, "gi");

  let match;
  while ((match = fkRegex.exec(body)) !== null) {
    relationships.push(...foreignKeyPairs({
      sourceTable: tableName,
      sourceColumns: columnList(match[1]!),
      targetTable: qualified(splitQualifiedName(match[2]!)),
      targetColumns: columnList(match[3]!),
      ...sqlActions(body.slice(fkRegex.lastIndex)),
    }));
  }

  return relationships;
}
