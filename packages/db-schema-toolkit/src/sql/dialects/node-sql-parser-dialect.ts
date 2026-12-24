import { stripSQLComments } from "../../parsing/strip-sql-comments";
import sqlParser from "node-sql-parser";

const { Parser } = sqlParser;
const exprParser = new Parser();
import type { DatabaseType, DBCheck, DBEnum } from "../../domain";
import type { ParseResult, ParsedTable, ParsedColumn, ParsedIndex, ParsedRelationship, ReferentialActions } from "../../parsing/types";
import { readEnumTypes } from "../../parsing/enum-types";
import { foreignKeyPairs } from "../../parsing/foreign-key";
import { referentialActions } from "../../parsing/referential-actions";
import { addIndex } from "../add-index";
import { droppedTables, numberedColumn, parseWithRegex, qualified, takeChecks } from "./regex-dialect";


/** Statements node-sql-parser can't handle and that carry no table structure. */
const SKIPPED_STATEMENT =
  /^(?:SET|PRAGMA|CREATE\s+EXTENSION|CREATE\s+TYPE|CREATE\s+SEQUENCE|COMMENT\s+ON)\b/i;

/** Supabase dumps also carry function calls and privileges. */
const SKIPPED_SUPABASE_STATEMENT = /^(?:SELECT|GRANT|REVOKE)\b/i;

const CREATE_TABLE = /^CREATE\s+(?:\w+\s+){0,3}TABLE\b/i;

/** Statements about rows, sessions, privileges or code: a diagram shows none of it. */
const NO_STRUCTURE = new RegExp([
  String.raw`^(?:SET|USE|PRAGMA|SELECT|WITH|VALUES|INSERT|REPLACE|UPDATE|DELETE|MERGE|TRUNCATE|DROP|COPY|CALL|DO|EXEC|EXECUTE)\b`,
  String.raw`^(?:BEGIN|START|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|END|IF|DECLARE|RETURN|DELIMITER|PRINT|GO|LOCK|UNLOCK|GRANT|REVOKE)\b`,
  String.raw`^(?:COMMENT|ANALYZE|VACUUM|OPTIMIZE|REINDEX|CLUSTER|REFRESH|EXPLAIN|SHOW|RESET|DISCARD|LISTEN|NOTIFY|SECURITY|ATTACH|DETACH)\b`,
  String.raw`^CREATE\s+(?!(?:\w+\s+){0,4}(?:TABLE|VIEW|INDEX)\b)`,
  String.raw`^ALTER\s+(?!TABLE\b)`,
].join("|"), "i");

/** Changes that a diagram shows, unlike OWNER TO, ENABLE ROW LEVEL SECURITY, SET DEFAULT... The checks are read apart. */
const ALTERS_STRUCTURE = new RegExp([
  String.raw`\bADD\s+(?!(?:CONSTRAINT\s+(?:"[^"]*"|\`[^\`]*\`|\S+)\s+)?CHECK\b|GENERATED\b|PARTITION\b)`,
  String.raw`\bDROP\s+(?!DEFAULT\b|IDENTITY\b|EXPRESSION\b|CHECK\b|PARTITION\b)`,
  String.raw`\b(?:RENAME|CHANGE|MODIFY|TYPE|SET\s+NOT\s+NULL)\b`,
].join("|"), "i");

/** Options of a MySQL table, in the same ALTER TABLE as its columns. */
const TABLE_OPTIONS = new Set(["auto_increment", "engine"]);

/** A table after the first line: the `;` before it is missing, or it is hidden in something else. */
const TABLE_INSIDE = /\n\s*(?:CREATE|ALTER)\s+(?:\w+\s+){0,3}TABLE\b/i;

/** Whether the diagram lacks something when this statement is left out. */
export function describesStructure(stmt: string): boolean {
  if (!/^CREATE\b/i.test(stmt) && TABLE_INSIDE.test(stmt)) return true;
  if (/^ALTER\s+TABLE\b/i.test(stmt)) return ALTERS_STRUCTURE.test(stmt);
  return !NO_STRUCTURE.test(stmt);
}

/** Rows and `\` commands that pg_dump writes between the statements: a quote in them would hide what follows. */
const PSQL_LINES = /^COPY\s[^;]*\bFROM\s+stdin\b[^;]*;[\s\S]*?^\\\.$|^\\.*$/gim;

/** How mysqldump says that a check is not applied. */
const NOT_ENFORCED_COMMENT = /\/\*!\d+\s+(NOT\s+ENFORCED)\s*\*\//gi;

/** The parser does not take the end of it in an ALTER TABLE. */
const DROP_IF_EXISTS = /\b(DROP\s+CONSTRAINT\s+)IF\s+EXISTS\s+/gi;

const DOLLAR_QUOTE = /^(?:\$\$|\$[A-Za-z_]\w*\$)/;

export function splitSQLStatements(sql: string): string[] {
  return splitSQLSpans(sql).map(([start, end]) => sql.slice(start, end).trim()).filter((s) => s.length > 0);
}

/**
 * Where each statement starts and ends (its `;` left out): split on `;` while ignoring
 * semicolons inside quoted strings, quoted identifiers and PostgreSQL dollar-quoted bodies.
 */
export function splitSQLSpans(sql: string): [start: number, end: number][] {
  const statements: [number, number][] = [];
  let start = 0;
  let i = 0;
  while (i < sql.length) {
    const char = sql[i];
    if (char === "'" || char === '"' || char === "`") {
      i++;
      while (i < sql.length) {
        if (sql[i] === "\\" && char === "'") { i += 2; continue; }
        if (sql[i] === char) {
          if (sql[i + 1] === char) { i += 2; continue; }
          i++; break;
        }
        i++;
      }
    } else if (char === "$" && !/\w/.test(sql[i - 1] ?? "") && DOLLAR_QUOTE.test(sql.slice(i))) {
      const delimiter = sql.slice(i).match(DOLLAR_QUOTE)![0];
      const end = sql.indexOf(delimiter, i + delimiter.length);
      i = end === -1 ? sql.length : end + delimiter.length;
    } else if (char === ";") {
      statements.push([start, i]);
      i++;
      start = i;
    } else i++;
  }
  statements.push([start, sql.length]);
  return statements;
}

function preprocessStatement(stmt: string, dbType: DatabaseType): string | null {
  if (SKIPPED_STATEMENT.test(stmt)) return null;
  if (dbType === "supabase" && SKIPPED_SUPABASE_STATEMENT.test(stmt)) return null;

  let processed = stmt;

  // How an index is built says nothing about it, and the parser does not take all the combinations
  processed = processed
    .replace(/^(CREATE\s+(?:UNIQUE\s+)?INDEX\s+)(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?/i, "$1")
    .replace(/^(DROP\s+INDEX\s+)CONCURRENTLY\s+/i, "$1");

  // ClickHouse preprocessing
  if (dbType === "clickhouse") {
    // Convert ClickHouse ENGINE = ... to be more MySQL-compatible
    processed = processed.replace(/\bENGINE\s*=\s*\w+\([^)]*\)/gi, "");
    processed = processed.replace(/\bENGINE\s*=\s*\w+/gi, "");
    processed = processed.replace(/\bORDER\s+BY\s+\([^)]+\)/gi, "");
    processed = processed.replace(/\bORDER\s+BY\s+\w+/gi, "");
    processed = processed.replace(/\bPARTITION\s+BY\s+[^;]+?(?=\)|$)/gim, "");
    processed = processed.replace(/\bSETTINGS\s+[^;]+/gi, "");
    // Convert ClickHouse types to MySQL-compatible types
    processed = processed.replace(/\bUInt(?:8|16|32|64|128|256)\b/g, "INT");
    processed = processed.replace(/\bInt(?:8|16|32|64|128|256)\b/g, "INT");
    processed = processed.replace(/\bFloat(32|64)\b/g, "FLOAT");
    processed = processed.replace(/\bFixedString\(\d+\)/g, "VARCHAR(255)");
    processed = processed.replace(/\bLowCardinality\((\w+)\)/g, "$1");
    processed = processed.replace(/\bNullable\((\w+)\)/g, "$1");
  }

  // CockroachDB - remove INTERLEAVE
  if (dbType === "cockroachdb") {
    processed = processed.replace(/\bINTERLEAVE\s+IN\s+PARENT\s+\w+\s*\([^)]*\)/gi, "");
  }

  processed = processed.trim();
  return processed.length > 0 ? processed : null;
}

function preprocessSQL(sql: string, dbType: DatabaseType): { statements: string[]; unread: string[]; enums: DBEnum[] } {
  const statements: string[] = [];
  const unread: string[] = [];
  const written = splitSQLStatements(stripSQLComments(sql.replace(PSQL_LINES, "").replace(NOT_ENFORCED_COMMENT, "$1")));
  for (const stmt of written) {
    const processed = preprocessStatement(stmt, dbType);
    if (processed !== null) statements.push(processed);
    else if (describesStructure(stmt)) unread.push(stmt);
  }
  return { statements, unread, enums: readEnumTypes(written) };
}

function extractTableName(tableObj: any): string {
  if (typeof tableObj === "string") return tableObj;
  if (tableObj?.table) return tableObj.table;
  return String(tableObj);
}

function extractSchema(tableObj: any): string | undefined {
  if (tableObj?.schema || tableObj?.db) {
    return tableObj.schema ?? tableObj.db;
  }
  return undefined;
}

/** `schema.table` when the reference names a schema, so the FK can target it explicitly. */
function extractReferencedTable(tableObj: any): string {
  return qualified({ name: extractTableName(tableObj), schema: extractSchema(tableObj) });
}

function extractColumnName(colDef: any): string {
  // Handle nested column ref: column.column.expr.value or column.column
  const col = colDef?.column;
  if (typeof col === "string") return col;
  if (col?.column?.expr?.value) return col.column.expr.value;
  if (col?.column) return typeof col.column === "string" ? col.column : String(col.column);
  if (col?.expr?.value) return col.expr.value;
  return "unknown";
}

function extractType(colDef: any): string {
  if (!colDef?.definition?.dataType) return "unknown";
  let type = colDef.definition.dataType;
  // node-sql-parser stores DECIMAL(p,s) as { length: p, scale: s }
  const size = colDef.definition.length ?? colDef.definition.precision;
  if (size) {
    const scale = colDef.definition.scale;
    type += typeof scale === "number" ? `(${size},${scale})` : `(${size})`;
  }
  // ENUM('a','b'): the values are as written, with '' for a quote
  const values = colDef.definition.expr?.value;
  if (Array.isArray(values) && values.length > 0 && values.every((v: any) => v?.type === "single_quote_string")) {
    type += `(${values.map((v: any) => `'${v.value}'`).join(",")})`;
  }
  // UNSIGNED, WITH TIME ZONE. A type is without time zone when it does not say
  const suffix = [colDef.definition.suffix ?? []].flat().join(" ");
  if (suffix && !/^without\b/i.test(suffix)) type += ` ${suffix}`;
  const array = colDef.definition.array;
  if (array) type += "[]".repeat(array.dimension ?? 1);
  return type;
}

function isNullable(colDef: any): boolean {
  if (!colDef?.nullable) return true;
  return colDef.nullable.value !== "not null";
}

function isPrimaryKey(colDef: any): boolean {
  return (
    colDef?.primary_key === true ||
    colDef?.primary_key === "primary key" ||
    (typeof colDef?.definition?.suffix === "string" &&
      colDef.definition.suffix.toLowerCase().includes("primary key")) ||
    false
  );
}

function isUnique(colDef: any): boolean {
  // The parser writes the keyword it read: "unique", or "unique key" in MySQL
  return colDef?.unique === true || /^unique/i.test(colDef?.unique ?? colDef?.unique_or_primary ?? "");
}

/** AUTO_INCREMENT, IDENTITY(1,1), GENERATED ... AS IDENTITY: the marker that the other formats give for it. */
function isNumberedByDatabase(colDef: any): boolean {
  return !!colDef?.auto_increment || /\bidentity\b/i.test(colDef?.generated_by_default?.value ?? "");
}

function getDefault(colDef: any, dialect: string): string | undefined {
  if (!colDef?.default_val) return undefined;
  const val = colDef.default_val;
  if (typeof val.value === "string") return val.value;
  const literal = val.value?.value;
  if (literal !== undefined && (literal === null || typeof literal !== "object")) {
    return String(literal);
  }
  // Expressions such as now(), CURRENT_TIMESTAMP or casts: render them back to SQL
  if (val.value && typeof val.value === "object") {
    return exprParser.exprToSQL(val.value, { database: dialect });
  }
  return undefined;
}

function extractRefColumnName(refCol: any): string | undefined {
  if (typeof refCol === "string") return refCol;
  if (refCol?.column?.expr?.value) return refCol.column.expr.value;
  if (refCol?.column && typeof refCol.column === "string") return refCol.column;
  if (refCol?.expr?.value) return refCol.expr.value;
  return undefined;
}

/** `on_action: [{ type: "on delete", value: { value: "set null" } }]` */
function extractActions(ref: any): ReferentialActions {
  const stated = (type: string) => ref?.on_action?.find((action: any) => action?.type === type)?.value?.value;
  return referentialActions(stated("on delete"), stated("on update"));
}

function extractInlineFK(colDef: any): ParsedColumn["references"] {
  if (colDef?.reference_definition) {
    const ref = colDef.reference_definition;
    const table = extractReferencedTable(ref.table?.[0]);
    const column = extractRefColumnName(ref.definition?.[0]) ?? extractRefColumnName(ref.columns?.[0]);
    if (table && column) {
      return { table, column, ...extractActions(ref) };
    }
  }
  return undefined;
}

function inlineRelationships(table: ParsedTable): ParsedRelationship[] {
  return table.columns.flatMap((col) => col.references ? [{
    sourceTable: qualified(table),
    sourceColumn: col.name,
    targetTable: col.references.table,
    targetColumn: col.references.column,
    onDelete: col.references.onDelete,
    onUpdate: col.references.onUpdate,
  }] : []);
}

export function parseWithNodeSqlParser(
  sql: string,
  dialect: string,
  dbType: DatabaseType
): ParseResult {
  const { statements, unread, enums } = preprocessSQL(sql, dbType);
  const parser = new Parser();

  const tables: ParsedTable[] = [];
  const relationships: ParsedRelationship[] = [];

  // Statements are parsed individually for resilience
  for (const stmt of statements) {
    const dropped = droppedTables(stmt);
    if (dropped) {
      for (const { name, schema } of dropped) dropTable(findTable(tables, name, schema), tables, relationships);
      continue;
    }
    const numbered = numberedColumn(stmt);
    const column = numbered && findColumn(findTable(tables, numbered.name, numbered.schema)?.columns ?? [], numbered.column);
    if (column) {
      column.default = numbered.default;
      continue;
    }
    const { sql: rest, checks, table: checked } = takeChecks(stmt);
    try {
      const ast = rest && parser.astify(`${rest.replace(DROP_IF_EXISTS, "$1")};`, {
        database: dialect,
      });

      const astArr = Array.isArray(ast) ? ast : [ast];

      for (const node of astArr) {
        if (!node) continue;

        if (node.type === "create" && node.keyword === "table") {
          const table = parseCreateTable(node, dialect, relationships);
          if (table) {
            tables.push(table);
            // Extract inline FK relationships
            relationships.push(...inlineRelationships(table));
          }
        }

        if (node.type === "create" && node.keyword === "view") {
          const viewTable = Array.isArray(node.table) ? node.table[0] : node.table;
          tables.push({
            name: extractTableName(viewTable),
            schema: extractSchema(viewTable),
            columns: [],
            indexes: [],
            isView: true,
          });
        }

        if (node.type === "create" && node.keyword === "index" && !applyCreateIndex(node, tables)) unread.push(stmt);

        if (node.type === "drop" && node.keyword === "index") applyDropIndex(node, tables);

        if (node.type === "alter") {
          if (!applyAlterTable(node, dialect, tables, relationships) && describesStructure(stmt)) unread.push(stmt);
        }
      }
    } catch {
      // Statement couldn't be parsed - try regex fallback for this statement
      const fallbackTable = tryRegexFallback(rest);
      // It only knows plain names: "Order Details", [Unit Price] or "détails" would be lost, or cut to "Order"
      const quoted = CREATE_TABLE.test(rest) ? parseWithRegex(rest, dbType) : undefined;
      if (quoted?.tables[0] && (quoted.tables.length > 1 || quoted.tables[0].columns.length >= (fallbackTable?.columns.length ?? 0))) {
        tables.push(...quoted.tables);
        relationships.push(...quoted.relationships, ...quoted.tables.flatMap(inlineRelationships));
      } else if (fallbackTable) {
        tables.push(fallbackTable);
      } else if (describesStructure(stmt) || (tables.length > 0 && /^DROP\s+INDEX\b/i.test(stmt))) {
        unread.push(stmt);
      }
    }
    if (checks.length > 0 && !addChecks(findTable(tables, checked!.name, checked!.schema), checks) && unread.at(-1) !== stmt) unread.push(stmt);
  }

  return { tables, relationships, unread, enums };
}

/** The table that a statement names. Names are compared as written first, then without their case. */
function findTable(tables: ParsedTable[], name: string, schema?: string): ParsedTable | undefined {
  const inSchema = tables.filter((t) => !schema || !t.schema || t.schema.toLowerCase() === schema.toLowerCase());
  return inSchema.find((t) => t.name === name) ?? inSchema.find((t) => t.name.toLowerCase() === name.toLowerCase());
}

/** The column that a key or an ALTER TABLE names, compared as the names of the tables are. */
function findColumn(columns: ParsedColumn[], name: string): ParsedColumn | undefined {
  return columns.find((c) => c.name === name) ?? columns.find((c) => c.name.toLowerCase() === String(name).toLowerCase());
}

/** Takes a table away, with the foreign keys from it and to it. */
function dropTable(table: ParsedTable | undefined, tables: ParsedTable[], relationships: ParsedRelationship[]): void {
  // A dump starts by dropping the tables that it is about to create
  if (!table) return;
  tables.splice(tables.indexOf(table), 1);
  const names = [qualified(table)];
  if (!tables.some((t) => t.name === table.name)) names.push(table.name);
  const kept = relationships.filter((rel) => !names.includes(rel.sourceTable) && !names.includes(rel.targetTable));
  relationships.splice(0, relationships.length, ...kept);
  for (const col of tables.flatMap((t) => t.columns)) {
    if (col.references && names.includes(col.references.table)) col.references = undefined;
  }
}

/** False when there is no such table. */
function addChecks(table: ParsedTable | undefined, checks: DBCheck[]): boolean {
  if (!table) return false;
  const known = table.checks ??= [];
  for (const check of checks) {
    // Two checks cannot have the same name: the first one was dropped, in a way that was not read
    const same = known.findIndex((other) => (check.name ? other.name === check.name : !other.name && other.expression === check.expression));
    if (same === -1) known.push(check);
    else known[same] = check;
  }
  return true;
}

/** False when the table has no check of that name: the constraint is of another kind. */
function dropCheck(table: ParsedTable | undefined, name: string | undefined): boolean {
  const index = table?.checks?.findIndex((check) => check.name !== undefined && check.name.toLowerCase() === name?.toLowerCase()) ?? -1;
  if (index !== -1) table!.checks!.splice(index, 1);
  return index !== -1;
}

/** False when the table has no such index. */
function dropIndex(table: ParsedTable, name: string | undefined): boolean {
  const index = table.indexes.find((other) => other.name.toLowerCase() === name?.toLowerCase());
  if (!index) return false;
  table.indexes.splice(table.indexes.indexOf(index), 1);
  const only = index.unique && index.columns.length === 1 && table.columns.find((c) => c.name === index.columns[0]);
  if (only && !table.indexes.some((other) => other.unique && other.columns.length === 1 && other.columns[0] === only.name)) only.unique = false;
  return true;
}

/** Applies a DROP INDEX; only MySQL names the table. */
function applyDropIndex(node: any, tables: ParsedTable[]): void {
  const name = extractRefColumnName(node.name);
  const on = node.table && findTable(tables, extractTableName(node.table), extractSchema(node.table));
  for (const table of on ? [on] : tables) dropIndex(table, name);
}

/** Applies a CREATE INDEX; false for what a list of columns cannot say: an expression, a condition, a full text. */
function applyCreateIndex(node: any, tables: ParsedTable[]): boolean {
  const unique = node.index_type === "unique";
  if ((node.index_type && !unique) || node.where) return false;
  const names = (node.index_columns ?? []).map((part: any): string | undefined => {
    if (part.type === "double_quote_string") return part.value;
    if (part.type !== "function") return extractRefColumnName(part);
    // MySQL reads the prefix `name(10)` as a call. Unique on 10 characters is not unique on the column.
    const args = part.args?.value;
    return !unique && args?.length === 1 && args[0].type === "number" ? part.name?.name?.[0]?.value : undefined;
  });
  if (names.some((name: string | undefined) => !name)) return false;
  const name = typeof node.index === "string" ? node.index : node.index?.name;
  return addIndex(findTable(tables, extractTableName(node.table), extractSchema(node.table)), name, names, unique);
}

function parseColumn(def: any, dialect: string): ParsedColumn {
  const primaryKey = isPrimaryKey(def);
  return {
    name: extractColumnName(def),
    type: extractType(def),
    primaryKey,
    unique: isUnique(def),
    // A key says NOT NULL by itself, on the column as in a clause of the table.
    nullable: !primaryKey && isNullable(def),
    default: getDefault(def, dialect) ?? (isNumberedByDatabase(def) ? "autoincrement()" : undefined),
  };
}

function parseCreateTable(node: any, dialect: string, relationships: ParsedRelationship[]): ParsedTable | null {
  const tableName = extractTableName(node.table?.[0]);
  const schema = extractSchema(node.table?.[0]);
  if (!tableName) return null;

  const columns: ParsedColumn[] = [];
  const declaredIndexes: (Omit<ParsedIndex, "name"> & { name?: string })[] = [];
  const primaryKeyColumns: string[] = [];

  const definitions = node.create_definitions ?? [];

  for (const def of definitions) {
    if (def.resource === "column") {
      const col = parseColumn(def, dialect);

      const inlineRef = extractInlineFK(def);
      if (inlineRef) {
        col.references = inlineRef;
      }

      columns.push(col);
    }

    // Constraint: PRIMARY KEY
    if (def.resource === "constraint" && def.constraint_type === "primary key") {
      const pkCols = def.definition?.map((d: any) => extractRefColumnName(d) ?? d) ?? [];
      primaryKeyColumns.push(...pkCols);
    }

    // Constraint: UNIQUE, and the indexes that MySQL declares with the columns
    const unique = def.resource === "constraint" && /^unique\b/i.test(def.constraint_type);
    if (unique || (def.resource === "index" && /^(?:key|index)$/i.test(def.keyword))) {
      declaredIndexes.push({ name: def.constraint ?? def.index, columns: def.definition?.map((d: any) => extractRefColumnName(d) ?? d) ?? [], unique });
    }

    // Constraint: FOREIGN KEY
    if (def.resource === "constraint" && def.constraint_type === "FOREIGN KEY") {
      const fkCols = def.definition?.map((d: any) => extractRefColumnName(d) ?? d) ?? [];
      const refTable = extractReferencedTable(def.reference_definition?.table?.[0]);
      const refCols = def.reference_definition?.definition?.map(
        (d: any) => extractRefColumnName(d) ?? d
      ) ?? [];

      if (fkCols.length > 1 && refTable) {
        relationships.push(...foreignKeyPairs({
          sourceTable: qualified({ name: tableName, schema }), sourceColumns: fkCols, targetTable: refTable, targetColumns: refCols, ...extractActions(def.reference_definition),
        }));
      } else if (fkCols.length > 0 && refTable && refCols.length > 0) {
        const col = findColumn(columns, fkCols[0]);
        if (col) col.references = { table: refTable, column: refCols[0], ...extractActions(def.reference_definition) };
      }
    }
  }

  // Apply primary key from constraint
  for (const name of primaryKeyColumns) {
    const col = findColumn(columns, name);
    if (col) { col.primaryKey = true; col.nullable = false; }
  }

  const table: ParsedTable = { name: tableName, schema, columns, indexes: [], isView: false };
  for (const index of declaredIndexes) addIndex(table, index.name, index.columns, index.unique);
  return table;
}

/** Applies an ALTER TABLE to the tables read so far; false when a part of it was not applied. */
function applyAlterTable(
  node: any,
  dialect: string,
  tables: ParsedTable[],
  relationships: ParsedRelationship[],
): boolean {
  const tableName = extractTableName(node.table?.[0]);
  const schema = extractSchema(node.table?.[0]);
  const table = findTable(tables, tableName, schema);
  let complete = true;

  for (const expr of node.expr ?? []) {
    if (expr.resource === "column" && (expr.action === "add" || expr.action === "modify") && table && expr.definition) {
      const col = parseColumn(expr, dialect);
      const inlineRef = extractInlineFK(expr);
      if (inlineRef) {
        col.references = inlineRef;
        relationships.push(...inlineRelationships({ ...table, columns: [col] }));
      }
      const existing = expr.action === "modify" ? findColumn(table.columns, col.name) : table.columns.find((c) => c.name === col.name);
      if (existing) Object.assign(existing, { type: col.type, nullable: col.nullable && !existing.primaryKey, default: col.default });
      else table.columns.push(col);
    } else if (expr.resource === "column" && expr.action === "alter" && expr.nullable) {
      const name = extractColumnName(expr);
      const col = table && findColumn(table.columns, name);
      if (col) col.nullable = expr.nullable.action === "drop";
      else complete = false;
    } else if (expr.resource === "constraint" && expr.action === "add") {
      // create_definitions can be an object (single) or an array
      for (const def of [expr.create_definitions ?? []].flat()) {
        const kind = String(def.constraint_type).toLowerCase();
        const names: string[] = def.definition?.map((d: any) => extractRefColumnName(d) ?? d) ?? [];
        if (kind === "foreign key") {
          const refTable = extractReferencedTable(def.reference_definition?.table?.[0]);
          const refCols: string[] = def.reference_definition?.definition?.map(
            (d: any) => extractRefColumnName(d) ?? d
          ) ?? [];
          if (refTable) {
            relationships.push(...foreignKeyPairs({
              sourceTable: qualified({ name: tableName, schema }), sourceColumns: names, targetTable: refTable, targetColumns: refCols, ...extractActions(def.reference_definition),
            }));
          }
          if (names.length > 0 && (!refTable || refCols.length < names.length)) complete = false;
        } else if (kind.startsWith("primary key")) {
          const columns = names.flatMap((name) => (table && findColumn(table.columns, name)) ?? []);
          if (!names.length || columns.length < names.length) complete = false;
          for (const col of columns) { col.primaryKey = true; col.nullable = false; }
        } else if (kind.startsWith("unique") && !addIndex(table, def.constraint ?? def.index, names, true)) {
          complete = false;
        }
      }
    } else if (expr.resource === "index" && expr.action === "add" && /^(?:key|index)$/i.test(expr.keyword)) {
      const names: string[] = expr.definition?.map((d: any) => extractRefColumnName(d) ?? d) ?? [];
      if (!addIndex(table, expr.index, names, false)) complete = false;
    } else if (expr.resource === "index" && expr.action === "drop") {
      if (!table || !dropIndex(table, expr.index)) complete = false;
    } else if (expr.resource === "constraint" && expr.action === "drop") {
      if (!dropCheck(table, expr.constraint)) complete = false;
    } else if (!TABLE_OPTIONS.has(expr.resource)) {
      complete = false;
    }
  }

  return complete;
}

function tryRegexFallback(stmt: string): ParsedTable | null {
  const createMatch = stmt.match(
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:["'`]?(\w+)["'`]?\.)?["'`]?(\w+)["'`]?\s*\(([\s\S]+)\)/i
  );
  if (!createMatch) return null;

  const schema = createMatch[1];
  const tableName = createMatch[2]!;
  const body = createMatch[3]!;

  const columns: ParsedColumn[] = [];
  const lines = body.split(",").map((l) => l.trim());

  for (const line of lines) {
    // Skip constraints
    if (/^\s*(PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK|CONSTRAINT|INDEX|KEY)\b/i.test(line)) {
      continue;
    }

    const colMatch = line.match(
      /^["'`]?(\w+)["'`]?\s+(\w+(?:\([^)]*\))?(?:\s+\w+)*)/i
    );
    if (colMatch) {
      const colName = colMatch[1]!;
      const colType = colMatch[2]!;

      columns.push({
        name: colName,
        type: colType.split(/\s+(NOT|NULL|DEFAULT|PRIMARY|UNIQUE|REFERENCES|CHECK)/i)[0]!.trim(),
        primaryKey: /PRIMARY\s+KEY/i.test(line),
        unique: /\bUNIQUE\b/i.test(line),
        nullable: !/NOT\s+NULL|PRIMARY\s+KEY/i.test(line),
      });
    }
  }

  return {
    name: tableName,
    schema,
    columns,
    indexes: [],
    isView: false,
  };
}
