import type { Diagram, DBTable, DBField, DatabaseType } from "../domain";
import { enumOfType, withoutCast } from "../parsing/enum-types";
import { arrayDefault, arrayDimensions, baseType, elementType, enumValues, generatedSql, isGeneratedMarker, isIntegerType, isNumericOrBoolean, isUnsigned, SQL_VALUE, statedActions } from "../export/column-utils";
import { foreignKeysOf, type ForeignKeyPairs } from "../export/foreign-keys";
import { checkExpression } from "./checks";

const TYPE_MAP: Record<string, Partial<Record<DatabaseType, string>>> = {
  serial: { mysql: "INT AUTO_INCREMENT", sqlite: "INTEGER", bigquery: "INT64" },
  bigserial: { mysql: "BIGINT AUTO_INCREMENT", sqlite: "INTEGER", bigquery: "INT64" },
  smallserial: { mysql: "SMALLINT AUTO_INCREMENT", sqlite: "INTEGER", bigquery: "INT64" },
  boolean: { mysql: "TINYINT(1)", bigquery: "BOOL" },
  jsonb: { mysql: "JSON", sqlite: "TEXT", bigquery: "STRING" },
  json: { sqlite: "TEXT", bigquery: "STRING" },
  uuid: { mysql: "CHAR(36)", sqlite: "TEXT", bigquery: "STRING" },
  timestamptz: { mysql: "TIMESTAMP", sqlite: "TEXT", bigquery: "TIMESTAMP" },
  text: { bigquery: "STRING" },
  varchar: { bigquery: "STRING" },
  integer: { bigquery: "INT64" },
  bigint: { bigquery: "INT64" },
  smallint: { bigquery: "INT64" },
  real: { bigquery: "FLOAT64" },
  "double precision": { bigquery: "FLOAT64" },
  numeric: { bigquery: "NUMERIC" },
  bytea: { mysql: "BLOB", sqlite: "BLOB", bigquery: "BYTES" },
  "timestamp with time zone": { mysql: "TIMESTAMP", sqlite: "TEXT", bigquery: "TIMESTAMP" },
  "time with time zone": { mysql: "TIME", sqlite: "TEXT", bigquery: "TIME" },
};

/** MySQL types that PostgreSQL does not have. */
const POSTGRES_TYPES: Record<string, string> = {
  tinyint: "SMALLINT",
  mediumint: "INTEGER",
  double: "DOUBLE PRECISION",
  datetime: "TIMESTAMP",
  year: "SMALLINT",
  tinytext: "TEXT",
  mediumtext: "TEXT",
  longtext: "TEXT",
  tinyblob: "BYTEA",
  blob: "BYTEA",
  mediumblob: "BYTEA",
  longblob: "BYTEA",
  binary: "BYTEA",
  varbinary: "BYTEA",
};

/** The next larger type, for the numbers that only an unsigned column holds. */
const WIDER: Record<string, string> = { tinyint: "SMALLINT", smallint: "INTEGER", mediumint: "INTEGER", int: "BIGINT", integer: "BIGINT" };

function mapType(type: string, targetDb: DatabaseType): string {
  if (arrayDimensions(type) > 0) return mapArray(type, targetDb);
  const lower = baseType(type).toLowerCase();
  const mapped = TYPE_MAP[lower]?.[targetDb === "mariadb" ? "mysql" : targetDb];
  if (mapped) return mapped;
  if ((enumValues(type) || lower === "set") && !MYSQL_FAMILY.includes(targetDb)) return mapType("TEXT", targetDb);
  if (POSTGRES_FAMILY.includes(targetDb)) {
    if (isUnsigned(type) && WIDER[lower]) return WIDER[lower]!;
    if (POSTGRES_TYPES[lower]) return POSTGRES_TYPES[lower]!;
  }
  if (!MYSQL_FAMILY.includes(targetDb)) {
    // The width that MySQL writes, INT(11), is not a size
    const sized = isIntegerType(type) ? type.replace(/\s*\(.*\)/, "") : type;
    return sized.replace(/\s+(?:unsigned|zerofill)\b/gi, "");
  }
  return type;
}

/** Only the PostgreSQL family writes `text[]`. */
function mapArray(type: string, targetDb: DatabaseType): string {
  const element = () => mapType(elementType(type), targetDb);
  switch (targetDb) {
    case "mysql":
    case "mariadb":
      return "JSON";
    case "sqlite":
      return "TEXT";
    case "snowflake":
      return "ARRAY";
    case "bigquery":
      return `ARRAY<${element()}>`;
    case "clickhouse":
      return `Array(${element()})`;
    default:
      return type;
  }
}

const RESERVED = new Set(
  ("all and any array as asc between by case cast check column connect constraint create cross current date default define delete desc distinct drop else end enum exists extract false fetch following for from full grant group grouping groups having hash if ignore in increment inner insert intersect interval into is issue join lateral left like limit lookup merge minus natural new no not null nulls of on or order organization outer over partition preceding proto qualify range recursive regexp respect revoke right rlike rollup row rows sample schema select set some start struct table then to trigger true try_cast unbounded union unique unnest update using values view when whenever where window with within").split(" "),
);

function isPlainName(name: string): boolean {
  return /^[A-Za-z_]\w*$/.test(name) && !RESERVED.has(name.toLowerCase());
}

function quoteIdentifier(name: string, dbType: DatabaseType): string {
  switch (dbType) {
    case "mysql":
    case "mariadb":
    case "clickhouse":
      return `\`${name.replace(/`/g, "``")}\``;
    case "postgresql":
    case "supabase":
    case "cockroachdb":
      return `"${name.replace(/"/g, '""')}"`;
    case "sqlite":
      return `"${name.replace(/"/g, '""')}"`;
    // Kept bare when they can be: quotes would make a Snowflake name case-sensitive
    case "bigquery":
      return isPlainName(name) ? name : `\`${name.replace(/[\\`]/g, "\\$&")}\``;
    case "snowflake":
      return isPlainName(name) ? name : `"${name.replace(/"/g, '""')}"`;
    default:
      return `"${name.replace(/"/g, '""')}"`;
  }
}

/** No CREATE INDEX there, or not on ordinary tables. */
const WITHOUT_INDEXES: readonly DatabaseType[] = ["bigquery", "snowflake", "clickhouse"];

const POSTGRES_FAMILY: readonly DatabaseType[] = ["postgresql", "supabase", "cockroachdb"];
const MYSQL_FAMILY: readonly DatabaseType[] = ["mysql", "mariadb"];

/** An `ENUM('a','b')` is a text there, with a check on its values. */
const CHECKED_ENUMS: readonly DatabaseType[] = [...POSTGRES_FAMILY, "sqlite"];

/** Placeholder enum type emitted by Prisma/Drizzle parsers when values are unknown, e.g. `ENUM(Status)`. */
const VALUELESS_ENUM = /^ENUM\((\w+)\)$/i;

/** What PostgreSQL alone reads in a default, casts and functions, as SQLite and MySQL write it, or left out. */
function portableDefault(value: string | undefined, targetDb: DatabaseType): string | undefined {
  // Prisma makes these itself: no database has the function
  if (/^(?:cuid|ulid|nanoid)\(\d*\)$/i.test(value ?? "")) return undefined;
  if (/^uuid\(\d*\)$/i.test(value ?? "") && POSTGRES_FAMILY.includes(targetDb)) return "gen_random_uuid()";
  const sqlite = targetDb === "sqlite";
  if (value === undefined || !(sqlite || MYSQL_FAMILY.includes(targetDb))) return value;
  const uncast = value.replace(/^('(?:[^']|'')*'|-?[\d.]+)\s*::.*$/s, "$1");
  if (/^now\(\)$/i.test(uncast)) return sqlite ? "CURRENT_TIMESTAMP" : uncast;
  if (/^(?:gen_random_uuid|uuid_generate_v4|uuid)\(\)$/i.test(uncast)) return sqlite ? undefined : "(UUID())";
  // A function that the other database may not have stops the whole CREATE TABLE
  if (/^nextval\(/i.test(uncast) || (sqlite && /^[\w.]+\(/.test(uncast))) return undefined;
  return uncast;
}

/** The parsers drop the quotes of a text default. An empty one is a default too. */
function defaultValue(field: DBField, targetDb: DatabaseType): string | undefined {
  if (arrayDimensions(field.type) > 0) {
    // Written as another type elsewhere: the text '{a,b}' means nothing there
    return POSTGRES_FAMILY.includes(targetDb) || targetDb === "generic" ? arrayDefault(field) : undefined;
  }
  const value = generatedSql(field.default?.trim() ?? "") ?? field.default;
  if (value === undefined || SQL_VALUE.test(value.trim())) return portableDefault(value?.trim(), targetDb);
  // Not a text for a number or a boolean column
  if (isNumericOrBoolean(field.type)) return value.trim() || undefined;
  // Prisma keeps its own quotes; SQL sources keep '' for a quote
  const text = value.replace(/^"([\s\S]*)"$/, "$1").replace(/''?/g, "''");
  return `'${text}'`;
}

function isTemporalType(type: string): boolean {
  return /^(timestamp|timestamptz|datetime|date|time)\b/i.test(type.trim());
}

function qualifiedName(table: Pick<DBTable, "name" | "schema">, targetDb: DatabaseType): string {
  return table.schema
    ? `${quoteIdentifier(table.schema, targetDb)}.${quoteIdentifier(table.name, targetDb)}`
    : quoteIdentifier(table.name, targetDb);
}

interface ResolvedFK {
  fieldNames: string[];
  targetTable: DBTable | undefined;
  targetTableName: string;
  targetFieldNames: string[];
  actions: ReturnType<typeof statedActions>;
}

/**
 * Resolve each FK column of a table to its referenced table, preferring the
 * diagram relationship (exact table identity) over the field's `references`
 * name, then a same-schema table, then any table with that name. The foreign
 * keys on several columns come after them.
 */
interface DiagramIndex {
  tablesById: Map<string, DBTable>;
  relationshipBySourceField: Map<string, Diagram["relationships"][number]>;
  /** By the id of the table that has them. */
  compositeKeys: Map<string, ForeignKeyPairs[]>;
}

const diagramIndexes = new WeakMap<Diagram, DiagramIndex>();

/** Lookup tables built once per diagram, so FK resolution stays linear on large schemas. */
function indexDiagram(diagram: Diagram): DiagramIndex {
  let index = diagramIndexes.get(diagram);
  if (!index) {
    const relationshipBySourceField = new Map<string, Diagram["relationships"][number]>();
    const compositeKeys = new Map<string, ForeignKeyPairs[]>();
    const composite = foreignKeysOf(diagram).filter((key) => key.composite);
    for (const key of composite) compositeKeys.set(key.sourceTable.id, [...(compositeKeys.get(key.sourceTable.id) ?? []), key]);
    const ids = new Set(composite.map((key) => key.relationship.foreignKey!.id));
    for (const rel of diagram.relationships) {
      if (rel.foreignKey && ids.has(rel.foreignKey.id)) continue;
      const key = `${rel.sourceTableId}\u0000${rel.sourceFieldId}`;
      if (!relationshipBySourceField.has(key)) relationshipBySourceField.set(key, rel);
    }
    index = { tablesById: new Map(diagram.tables.map((t) => [t.id, t])), relationshipBySourceField, compositeKeys };
    diagramIndexes.set(diagram, index);
  }
  return index;
}

function resolveForeignKeys(table: DBTable, diagram: Diagram): ResolvedFK[] {
  const result: ResolvedFK[] = [];
  const { tablesById, relationshipBySourceField, compositeKeys } = indexDiagram(diagram);
  const composite = compositeKeys.get(table.id) ?? [];
  for (const field of table.fields) {
    if (!field.references) continue;
    const rel = relationshipBySourceField.get(`${table.id}\u0000${field.id}`);
    if (!rel && composite.some((key) => key.sourceFields.includes(field))) continue;
    let targetTable = rel ? tablesById.get(rel.targetTableId) : undefined;
    let targetFieldName = field.references.field;
    if (targetTable && rel) {
      targetFieldName = targetTable.fields.find((f) => f.id === rel.targetFieldId)?.name ?? targetFieldName;
    } else {
      const refName = field.references.table;
      const candidates = diagram.tables.filter(
        (t) => t.name === refName || (t.schema !== undefined && `${t.schema}.${t.name}` === refName),
      );
      targetTable = candidates.find((t) => t.schema === table.schema) ?? candidates[0];
    }
    result.push({
      fieldNames: [field.name],
      targetTable,
      targetTableName: field.references.table,
      targetFieldNames: [targetFieldName],
      actions: statedActions(field),
    });
  }
  for (const { sourceFields, targetTable, targetFields, actions } of composite) {
    result.push({
      fieldNames: sourceFields.map((f) => f.name),
      targetTable,
      targetTableName: targetTable.name,
      targetFieldNames: targetFields.map((f) => f.name),
      actions,
    });
  }
  return result;
}

/** `FOREIGN KEY (a, b) REFERENCES t (a, b)`, with its actions. */
function foreignKeyClause(fk: ResolvedFK, targetDb: DatabaseType): string {
  const columns = (names: string[]) => names.map((name) => quoteIdentifier(name, targetDb)).join(", ");
  const refTable = fk.targetTable
    ? qualifiedName(fk.targetTable, targetDb)
    : quoteIdentifier(fk.targetTableName, targetDb);
  // BigQuery doesn't support ON DELETE/UPDATE actions
  const actions = targetDb === "bigquery" ? ""
    : fk.actions.map(({ event, action }) => ` ON ${event === "onDelete" ? "DELETE" : "UPDATE"} ${action}`).join("");
  return `FOREIGN KEY (${columns(fk.fieldNames)}) REFERENCES ${refTable} (${columns(fk.targetFieldNames)})${actions}`;
}

function columnType(field: DBField, targetDb: DatabaseType): string {
  if (VALUELESS_ENUM.test(field.type.trim())) return mapType("TEXT", targetDb);
  return mapType(field.type, targetDb);
}

/** The checks that the target takes, and the others as a comment: they are not lost without a word. */
function generateChecks(table: DBTable, diagram: Diagram, targetDb: DatabaseType, taken: Set<string>): { clauses: string[]; comments: string[] } {
  const clauses: string[] = [];
  const comments: string[] = [];
  for (const [i, check] of (table.checks ?? []).entries()) {
    const expression = checkExpression(check.expression, table, diagram.databaseType, targetDb, (name) => quoteIdentifier(name, targetDb));
    if (expression === undefined) {
      comments.push(`-- Not exported from ${diagram.databaseType}: ${check.name ? `CONSTRAINT ${check.name} ` : ""}CHECK (${check.expression})`.replace(/\s+/g, " "));
      continue;
    }
    // ClickHouse wants a name
    let name = check.name ?? (targetDb === "clickhouse" ? `${table.name}_check_${i + 1}` : undefined);
    // MySQL names a check within the schema, the others within its table
    if (name && targetDb === "mysql") {
      if (taken.has(name.toLowerCase())) name = `${table.name}_${name}`;
      taken.add(name.toLowerCase());
    }
    clauses.push(`  ${name ? `CONSTRAINT ${quoteIdentifier(name, targetDb)} ` : ""}CHECK (${expression})`);
  }
  return { clauses, comments };
}

function generateCreateTable(table: DBTable, diagram: Diagram, targetDb: DatabaseType, checkNames: Set<string>): string {
  const lines: string[] = [];
  lines.push(`CREATE TABLE ${qualifiedName(table, targetDb)} (`);

  const fieldDefs: string[] = [];
  const pkFields = table.fields.filter((f) => f.primaryKey);
  // Exported as an index of its own, with its name
  const uniqueByIndex = new Set(WITHOUT_INDEXES.includes(targetDb) ? [] : table.indexes.filter((idx) => idx.unique && idx.columns.length === 1).map((idx) => idx.columns[0]));
  let inlinePrimaryKey = false;

  for (const field of table.fields) {
    const parts: string[] = [];
    parts.push(`  ${quoteIdentifier(field.name, targetDb)}`);

    const generated = isGeneratedMarker(field.default);
    const sequence = /^nextval\(/i.test(field.default?.trim() ?? "");
    const autoIncrement = (generated || sequence) && isIntegerType(field.type);
    let type = columnType(field, targetDb);
    const suffixes: string[] = [];
    const value = generated || autoIncrement ? undefined : defaultValue(field, targetDb);
    let defaultClause = value === undefined ? "" : `DEFAULT ${value}`;

    if (autoIncrement) {
      const base = mapType(field.type, targetDb).toUpperCase();
      if (POSTGRES_FAMILY.includes(targetDb)) {
        type = base === "BIGINT" || base === "INT8" ? "BIGSERIAL" : base === "SMALLINT" || base === "INT2" ? "SMALLSERIAL" : "SERIAL";
      } else if (targetDb === "mysql" || targetDb === "mariadb") {
        // Refused on a column that is no key, which PostgreSQL allows
        if (generated || pkFields[0] === field) suffixes.push("AUTO_INCREMENT");
      } else if (targetDb === "sqlite") {
        if (field.primaryKey && pkFields.length === 1) {
          type = "INTEGER PRIMARY KEY AUTOINCREMENT";
          inlinePrimaryKey = true;
        }
      } else if (targetDb === "snowflake") {
        suffixes.push("AUTOINCREMENT");
      } else if (targetDb === "generic") {
        suffixes.push("GENERATED BY DEFAULT AS IDENTITY");
      }
      // ClickHouse and BigQuery have no auto-increment columns.
    } else if (generated && isTemporalType(field.type)) {
      defaultClause = "DEFAULT CURRENT_TIMESTAMP";
    }

    // MySQL refuses the table when such a type has a default that is not an expression
    if (targetDb === "mysql" && value && !/^(?:\(|null$)/i.test(value) && /^(?:json|(?:tiny|medium|long)?(?:text|blob))\b/i.test(type)) {
      defaultClause = `DEFAULT (${value})`;
    }

    parts.push(type);
    if (!field.nullable && !(inlinePrimaryKey && field.primaryKey)) parts.push("NOT NULL");
    if (field.unique && !field.primaryKey && !uniqueByIndex.has(field.name)) parts.push("UNIQUE");
    if (defaultClause) parts.push(defaultClause);
    const values = CHECKED_ENUMS.includes(targetDb) ? enumValues(field.type) : undefined;
    if (values) parts.push(`CHECK (${quoteIdentifier(field.name, targetDb)} IN (${values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ")}))`);
    parts.push(...suffixes);

    fieldDefs.push(parts.join(" "));
  }

  if (pkFields.length > 0 && !inlinePrimaryKey) {
    fieldDefs.push(
      `  PRIMARY KEY (${pkFields.map((pk) => quoteIdentifier(pk.name, targetDb)).join(", ")})`
    );
  }

  const checks = generateChecks(table, diagram, targetDb, checkNames);
  fieldDefs.push(...checks.clauses);

  // SQLite cannot add constraints with ALTER TABLE: declare FKs inline.
  if (targetDb === "sqlite") {
    for (const fk of resolveForeignKeys(table, diagram)) {
      fieldDefs.push(`  ${foreignKeyClause(fk, targetDb)}`);
    }
  }

  lines.push(fieldDefs.join(",\n"));
  lines.push(");", ...checks.comments);

  return lines.join("\n");
}

function generateFKs(table: DBTable, diagram: Diagram, targetDb: DatabaseType): string[] {
  if (targetDb === "sqlite") return [];
  const taken = new Set<string>();
  return resolveForeignKeys(table, diagram).map((fk) => {
    const base = `fk_${table.name}_${fk.fieldNames.join("_")}`;
    let name = base;
    if (fk.fieldNames.length > 1) {
      // Several names make a long one: MySQL refuses more than 64 characters, PostgreSQL cuts at 63
      name = base.slice(0, 60);
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base.slice(0, 60)}_${n}`;
    }
    taken.add(name.toLowerCase());
    return `ALTER TABLE ${qualifiedName(table, targetDb)} ADD CONSTRAINT ${quoteIdentifier(name, targetDb)} ${foreignKeyClause(fk, targetDb)};`;
  });
}

function generateIndexes(table: DBTable, targetDb: DatabaseType, taken: Set<string>): string[] {
  const statements: string[] = [];
  const prefix = WITHOUT_INDEXES.includes(targetDb) ? "-- " : "";
  const tableName = qualifiedName(table, targetDb);
  for (const idx of table.indexes) {
    const cols = idx.columns.map((c) => quoteIdentifier(c, targetDb)).join(", ");
    const unique = idx.unique ? "UNIQUE " : "";
    let idxName = idx.name || `idx_${table.name}_${idx.columns.join("_")}`;
    // MySQL names an index within its table, the others within the schema
    if (targetDb !== "mysql" && targetDb !== "mariadb") {
      if (taken.has(idxName)) idxName = `${table.name}_${idxName}`;
      taken.add(idxName);
    }
    statements.push(`${prefix}CREATE ${unique}INDEX ${quoteIdentifier(idxName, targetDb)} ON ${tableName} (${cols});`);
  }
  return statements;
}

function generateComments(table: DBTable, targetDb: DatabaseType): string[] {
  // COMMENT ON is only supported by PostgreSQL-family and Snowflake
  if (![...POSTGRES_FAMILY, "snowflake"].includes(targetDb)) return [];

  const statements: string[] = [];
  const tableName = qualifiedName(table, targetDb);

  if (table.comment) {
    statements.push(`COMMENT ON TABLE ${tableName} IS '${table.comment.replace(/'/g, "''")}';`);
  }

  for (const field of table.fields) {
    if (field.comment) {
      statements.push(`COMMENT ON COLUMN ${tableName}.${quoteIdentifier(field.name, targetDb)} IS '${field.comment.replace(/'/g, "''")}';`);
    }
  }

  return statements;
}

/** Enum type names referenced as `ENUM(Name)` whose values the diagram does not carry. */
function collectValuelessEnums(diagram: Diagram): string[] {
  const names = new Set<string>();
  for (const table of diagram.tables) {
    for (const field of table.fields) {
      const enumName = field.type.trim().match(VALUELESS_ENUM)?.[1];
      if (enumName) names.add(enumName);
    }
  }
  return [...names];
}

function generateViews(diagram: Diagram, targetDb: DatabaseType): string[] {
  const statements: string[] = [];
  for (const table of diagram.tables) {
    if (!table.isView) continue;
    const qName = qualifiedName(table, targetDb);
    const cols = table.fields.map((f) => quoteIdentifier(f.name, targetDb)).join(", ");
    statements.push(`-- View: ${table.name} (columns: ${table.fields.map((f) => f.name).join(", ")})`);
    statements.push(`CREATE OR REPLACE VIEW ${qName} AS`);
    statements.push(`  SELECT ${cols || "*"}`);
    statements.push(`  FROM /* source table */;`);
  }
  return statements;
}

/** The columns of an enum type as the target writes them: with the name of the type, or with its values. */
function resolveEnums(diagram: Diagram, targetDb: DatabaseType): Diagram {
  if (!diagram.enums?.length) return diagram;
  const native = POSTGRES_FAMILY.includes(targetDb);
  const resolve = (field: DBField): DBField => {
    const found = enumOfType(field.type, diagram);
    if (!found) return field;
    const type = native ? qualifiedName(found.type, targetDb) : `ENUM(${found.type.values.map((v) => `'${v.replace(/'/g, "''")}'`).join(",")})`;
    return { ...field, type: type + found.array, default: native ? field.default : withoutCast(field.default) };
  };
  return { ...diagram, tables: diagram.tables.map((table) => ({ ...table, fields: table.fields.map(resolve) })) };
}

/** SQLite reads `public.users` as a table of another database: the schema stays only to tell two tables apart. */
function withoutSchemas(diagram: Diagram): Diagram {
  const uses = new Map<string, number>();
  for (const { name } of diagram.tables) uses.set(name.toLowerCase(), (uses.get(name.toLowerCase()) ?? 0) + 1);
  const tables = diagram.tables.map(({ schema, name, ...table }) =>
    ({ ...table, name: schema && uses.get(name.toLowerCase())! > 1 ? `${schema}_${name}` : name }));
  return { ...diagram, tables };
}

/** Those that a table uses or not: the schema has them. */
function generateEnumTypes(diagram: Diagram, targetDb: DatabaseType): string[] {
  if (!POSTGRES_FAMILY.includes(targetDb)) return [];
  return (diagram.enums ?? []).map((type) =>
    `CREATE TYPE ${qualifiedName(type, targetDb)} AS ENUM (${type.values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ")});`);
}

export function exportDiagramToSQL(source: Diagram, targetDb?: DatabaseType): string {
  const db = targetDb ?? source.databaseType;
  const resolved = resolveEnums(source, db);
  const diagram = db === "sqlite" ? withoutSchemas(resolved) : resolved;
  const parts: string[] = [];

  parts.push(`-- Generated by db-schema-viewer`);
  parts.push(`-- Database: ${db}`);
  parts.push(`-- Date: ${new Date().toISOString()}`);
  parts.push("");

  // Enum types referenced without their values cannot be declared: export them as text.
  const valuelessEnums = collectValuelessEnums(diagram);
  if (valuelessEnums.length > 0) {
    parts.push(`-- Enum types: values unknown, columns exported as ${mapType("TEXT", db)}`);
    if (POSTGRES_FAMILY.includes(db)) {
      // Template only: an enum without values cannot hold any data.
      for (const name of valuelessEnums) {
        parts.push(`-- CREATE TYPE ${quoteIdentifier(name, db)} AS ENUM (/* values */);`);
      }
    } else {
      parts.push(`-- ${valuelessEnums.join(", ")}`);
    }
    parts.push("");
  }

  const enumTypes = generateEnumTypes(diagram, db);
  if (enumTypes.length > 0) parts.push(...enumTypes, "");

  // Create tables
  const checkNames = new Set<string>();
  for (const table of diagram.tables) {
    if (table.isView) continue;
    parts.push(generateCreateTable(table, diagram, db, checkNames));
    parts.push("");
  }

  // Indexes, before the foreign keys: a key can refer to a unique one
  const indexStatements: string[] = [];
  const indexNames = new Set<string>();
  for (const table of diagram.tables) {
    if (table.isView) continue;
    indexStatements.push(...generateIndexes(table, db, indexNames));
  }
  if (indexStatements.length > 0) {
    parts.push("-- Indexes");
    parts.push(...indexStatements);
    parts.push("");
  }

  // Foreign keys
  const fkStatements: string[] = [];
  for (const table of diagram.tables) {
    if (table.isView) continue;
    fkStatements.push(...generateFKs(table, diagram, db));
  }
  if (fkStatements.length > 0) {
    parts.push(...fkStatements);
    parts.push("");
  }

  // Comments (PostgreSQL-family only)
  const commentStatements: string[] = [];
  for (const table of diagram.tables) {
    commentStatements.push(...generateComments(table, db));
  }
  if (commentStatements.length > 0) {
    parts.push("-- Comments");
    parts.push(...commentStatements);
    parts.push("");
  }

  // Views
  const viewStatements = generateViews(diagram, db);
  if (viewStatements.length > 0) {
    parts.push("-- Views");
    parts.push(...viewStatements);
    parts.push("");
  }

  return parts.join("\n");
}
