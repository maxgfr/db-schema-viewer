import type { Diagram, DBTable, DBField } from "../domain";
import { toCamelCase } from "./case-utils";
import { foreignKeysOf } from "./foreign-keys";
import { arrayDefault, arrayDimensions, baseType, columnIndexes, enumValues, isAutoIncrement, isEmptyArray, isGeneratedMarker, isUnsigned, readDefault, statedActions, typeArguments } from "./column-utils";

type DrizzleDialect = "pg" | "mysql" | "sqlite";

interface ColumnBuilderInfo {
  builder: string;
  args: string;
  chains: string[];
}

/**
 * Determine the Drizzle dialect from a databaseType.
 */
function getDialect(dbType: string): DrizzleDialect {
  switch (dbType) {
    case "mysql":
    case "mariadb":
      return "mysql";
    case "sqlite":
      return "sqlite";
    default:
      return "pg";
  }
}

/**
 * Get the import module path for the dialect.
 */
function getDialectModule(dialect: DrizzleDialect): string {
  switch (dialect) {
    case "pg":
      return "drizzle-orm/pg-core";
    case "mysql":
      return "drizzle-orm/mysql-core";
    case "sqlite":
      return "drizzle-orm/sqlite-core";
  }
}

/**
 * Get the table function name for the dialect.
 */
function getTableFunction(dialect: DrizzleDialect): string {
  switch (dialect) {
    case "pg":
      return "pgTable";
    case "mysql":
      return "mysqlTable";
    case "sqlite":
      return "sqliteTable";
  }
}

/**
 * Map a SQL type to a Drizzle column builder for a given dialect.
 */
function mapSqlTypeToDrizzle(sqlType: string, dialect: DrizzleDialect): { builder: string; lengthArg?: number; config?: string } {
  const upper = baseType(sqlType);
  const [length, scale] = typeArguments(sqlType);
  const precision = length === undefined ? undefined : `{ precision: ${length}${scale === undefined ? "" : `, scale: ${scale}`} }`;
  // Drizzle asks how to read them: a number is exact up to 2^53
  const bigNumber = `{ mode: "number" }`;

  if (dialect === "pg") {
    switch (upper) {
      case "SERIAL":
        return { builder: "serial" };
      case "SMALLSERIAL":
        return { builder: "smallserial" };
      case "BIGSERIAL":
        return { builder: "bigserial", config: bigNumber };
      case "INT":
      case "INTEGER":
      case "MEDIUMINT":
        return { builder: "integer" };
      case "SMALLINT":
      case "TINYINT":
        return { builder: "smallint" };
      case "BIGINT":
        return { builder: "bigint", config: bigNumber };
      case "VARCHAR":
      case "CHARACTER VARYING":
      case "NVARCHAR":
        return { builder: "varchar", lengthArg: length };
      case "CHAR":
        return { builder: "char", lengthArg: length };
      case "TEXT":
      case "NTEXT":
      case "CLOB":
        return { builder: "text" };
      case "BOOLEAN":
      case "BOOL":
        return { builder: "boolean" };
      case "TIMESTAMPTZ":
      case "TIMESTAMP WITH TIME ZONE":
        return { builder: "timestamp", config: "{ withTimezone: true }" };
      case "TIMESTAMP":
      case "TIMESTAMP WITHOUT TIME ZONE":
        return { builder: "timestamp" };
      case "DATE":
        return { builder: "date" };
      case "DATETIME":
        return { builder: "timestamp" };
      case "FLOAT":
      case "REAL":
        return { builder: "real" };
      case "DOUBLE":
      case "DOUBLE PRECISION":
        return { builder: "doublePrecision" };
      case "DECIMAL":
      case "NUMERIC":
        return { builder: "decimal", config: precision };
      case "JSON":
        return { builder: "json" };
      case "JSONB":
        return { builder: "jsonb" };
      case "UUID":
        return { builder: "uuid" };
      case "BYTEA":
      case "BLOB":
      case "BINARY":
      case "VARBINARY":
        return { builder: "text" }; // Drizzle PG doesn't have a bytea builder out of the box; use text as fallback
      default:
        return { builder: "text" };
    }
  } else if (dialect === "mysql") {
    switch (upper) {
      case "SERIAL":
        return { builder: "serial" };
      case "INT":
      case "INTEGER":
        return { builder: "int" };
      case "SMALLINT":
      case "TINYINT":
      case "MEDIUMINT":
        return { builder: upper.toLowerCase() };
      case "BIGINT":
      case "BIGSERIAL":
        return { builder: "bigint", config: bigNumber };
      case "VARCHAR":
      case "CHARACTER VARYING":
      case "NVARCHAR":
        return { builder: "varchar", lengthArg: length };
      case "CHAR":
        return { builder: "char", lengthArg: length };
      case "TEXT":
      case "NTEXT":
      case "CLOB":
        return { builder: "text" };
      case "BOOLEAN":
      case "BOOL":
        return { builder: "boolean" };
      case "TIMESTAMP":
      case "TIMESTAMPTZ":
      case "TIMESTAMP WITH TIME ZONE":
      case "TIMESTAMP WITHOUT TIME ZONE":
        return { builder: "timestamp" };
      case "DATE":
        return { builder: "date" };
      case "DATETIME":
        return { builder: "datetime" };
      case "FLOAT":
        return { builder: "float" };
      case "REAL":
        return { builder: "real" };
      case "DOUBLE":
      case "DOUBLE PRECISION":
        return { builder: "double" };
      case "DECIMAL":
      case "NUMERIC":
        return { builder: "decimal", config: precision };
      case "JSON":
      case "JSONB":
        return { builder: "json" };
      case "UUID":
        return { builder: "varchar", lengthArg: 36 };
      case "BYTEA":
      case "BLOB":
      case "BINARY":
      case "VARBINARY":
        return { builder: "text" };
      default:
        return { builder: "text" };
    }
  } else {
    // sqlite
    switch (upper) {
      case "INT":
      case "INTEGER":
      case "SMALLINT":
      case "TINYINT":
      case "MEDIUMINT":
      case "SERIAL":
      case "SMALLSERIAL":
      case "BIGSERIAL":
      case "BIGINT":
        return { builder: "integer" };
      case "VARCHAR":
      case "CHARACTER VARYING":
      case "NVARCHAR":
      case "CHAR":
      case "TEXT":
      case "NTEXT":
      case "CLOB":
      case "UUID":
        return { builder: "text" };
      case "BOOLEAN":
      case "BOOL":
        return { builder: "integer" }; // SQLite has no boolean type
      case "TIMESTAMP":
      case "TIMESTAMPTZ":
      case "TIMESTAMP WITH TIME ZONE":
      case "TIMESTAMP WITHOUT TIME ZONE":
      case "DATETIME":
      case "DATE":
        return { builder: "text" }; // SQLite stores dates as text
      case "FLOAT":
      case "REAL":
      case "DOUBLE":
      case "DOUBLE PRECISION":
      case "DECIMAL":
      case "NUMERIC":
        return { builder: "real" };
      case "JSON":
      case "JSONB":
        return { builder: "text" };
      case "BYTEA":
      case "BLOB":
      case "BINARY":
      case "VARBINARY":
        return { builder: "blob" };
      default:
        return { builder: "text" };
    }
  }
}

const SERIAL_BUILDERS: Record<string, string> = { smallint: "smallserial", integer: "serial", bigint: "bigserial" };

/** The builder of a column, from its type and from who gives its value. */
function columnBuilder(field: DBField, dialect: DrizzleDialect): ReturnType<typeof mapSqlTypeToDrizzle> {
  const mapped = mapSqlTypeToDrizzle(field.type, dialect);
  if (dialect === "pg" && isAutoIncrement(field)) return { ...mapped, builder: SERIAL_BUILDERS[mapped.builder] ?? mapped.builder };
  if (dialect === "mysql") {
    const values = enumValues(field.type);
    if (values) return { builder: "mysqlEnum", config: JSON.stringify(values) };
    if (isUnsigned(field.type) && /int$/.test(mapped.builder)) {
      return { ...mapped, config: mapped.config ? mapped.config.replace(" }", ", unsigned: true }") : "{ unsigned: true }" };
    }
  }
  return mapped;
}

/**
 * Build a column builder call for a single field.
 */
function buildColumnBuilder(
  field: DBField,
  table: DBTable,
  dialect: DrizzleDialect,
  fkMap: Map<string, { targetTableName: string; targetFieldName: string }>,
  compositePrimaryKey: boolean,
  hasUniqueIndex: boolean,
): ColumnBuilderInfo {
  const { builder, lengthArg, config } = columnBuilder(field, dialect);

  // Build the argument string
  let args: string;
  if (lengthArg !== undefined) {
    args = `"${field.name}", { length: ${lengthArg} }`;
  } else if (config) {
    args = `"${field.name}", ${config}`;
  } else {
    args = `"${field.name}"`;
  }

  const chains: string[] = [];
  const numbered = isAutoIncrement(field);
  const dimensions = dialect === "pg" ? arrayDimensions(field.type) : 0;
  chains.push(...Array<string>(dimensions).fill(".array()"));

  // Drizzle takes `.primaryKey()` on one column only: the key of several is declared after them
  const alonePrimaryKey = field.primaryKey && !compositePrimaryKey;
  if (alonePrimaryKey) {
    chains.push(numbered && dialect === "sqlite" ? ".primaryKey({ autoIncrement: true })" : ".primaryKey()");
  }
  // A MySQL serial says it already
  if (numbered && dialect === "mysql" && builder !== "serial") {
    chains.push(".autoincrement()");
  }

  if ((!field.nullable || field.primaryKey) && !alonePrimaryKey && !numbered) {
    chains.push(".notNull()");
  }

  // Its unique index says it, with its name
  if (field.unique && !field.primaryKey && !hasUniqueIndex) {
    chains.push(".unique()");
  }

  // Handle defaults
  const value = readDefault(field);
  if (numbered || isGeneratedMarker(field.default)) {
    if (builder === "timestamp") chains.push(".defaultNow()");
  } else if (dimensions > 0) {
    const value = arrayDefault(field);
    if (value) chains.push(isEmptyArray(value) ? ".default([])" : `.default(sql\`${value}\`)`);
  } else if (value) {
    const defVal = "sql" in value ? value.sql : value.text;
    if (defVal.toLowerCase() === "now()" || defVal.toLowerCase() === "current_timestamp") {
      // MySQL's datetime has no defaultNow()
      chains.push(builder === "datetime" ? ".default(sql`CURRENT_TIMESTAMP`)" : ".defaultNow()");
    } else if (defVal === "true" || defVal === "false") {
      chains.push(`.default(${defVal})`);
    } else if (!isNaN(Number(defVal))) {
      // Drizzle reads and writes an exact number as a text
      chains.push(/^(?:decimal|text|varchar|char)$/.test(builder) ? `.default("${defVal}")` : `.default(${defVal})`);
    } else if (defVal.toLowerCase() === "uuid()" || defVal.toLowerCase() === "gen_random_uuid()") {
      chains.push(`.default(sql\`gen_random_uuid()\`)`);
    } else if ("text" in value) {
      chains.push(`.default(${JSON.stringify(defVal)})`);
    } else if (!/^(?:cuid|ulid|nanoid)\(\d*\)$/i.test(defVal)) {
      // Prisma makes those itself: no database has the function
      chains.push(`.default(sql\`${defVal.replace(/[\\`]|\$\{/g, "\\$&")}\`)`);
    }
  }

  // Handle FK references
  const fkKey = `${table.id}:${field.id}`;
  const fkInfo = fkMap.get(fkKey);
  if (fkInfo) {
    const targetVarName = toCamelCase(fkInfo.targetTableName);
    const targetFieldCamel = toCamelCase(fkInfo.targetFieldName);
    const actions = statedActions(field).map(({ event, action }) => `${event}: "${action.toLowerCase()}"`);
    const options = actions.length > 0 ? `, { ${actions.join(", ")} }` : "";
    chains.push(`.references(() => ${targetVarName}.${targetFieldCamel}${options})`);
  }

  return { builder, args, chains };
}

export function exportDiagramToDrizzle(diagram: Diagram): string {
  const dialect = getDialect(diagram.databaseType);
  const dialectModule = getDialectModule(dialect);
  const tableFunction = getTableFunction(dialect);

  // Build FK map: "sourceTableId:sourceFieldId" -> { targetTableName, targetFieldName }
  const fkMap = new Map<string, { targetTableName: string; targetFieldName: string }>();
  const tablesById = new Map(diagram.tables.map((t) => [t.id, t]));
  // Those on several columns are declared after the columns
  const compositeKeys = foreignKeysOf(diagram).filter((key) => key.composite);
  const compositeIds = new Set(compositeKeys.map((key) => key.relationship.foreignKey!.id));
  for (const rel of diagram.relationships) {
    if (rel.foreignKey && compositeIds.has(rel.foreignKey.id)) continue;
    const targetTable = tablesById.get(rel.targetTableId);
    const targetField = targetTable?.fields.find((f) => f.id === rel.targetFieldId);
    if (targetTable && targetField) {
      fkMap.set(`${rel.sourceTableId}:${rel.sourceFieldId}`, {
        targetTableName: targetTable.name,
        targetFieldName: targetField.name,
      });
    }
  }

  // Also check fields with references property (for cases where relationships array might be empty)
  for (const table of diagram.tables) {
    for (const field of table.fields) {
      if (field.isForeignKey && field.references) {
        const key = `${table.id}:${field.id}`;
        if (!fkMap.has(key) && !compositeKeys.some((composite) => composite.sourceFields.includes(field))) {
          fkMap.set(key, {
            targetTableName: field.references.table,
            targetFieldName: field.references.field,
          });
        }
      }
    }
  }

  // Collect all column builders used across all tables
  const usedBuilders = new Set<string>();
  usedBuilders.add(tableFunction);

  for (const table of diagram.tables) {
    for (const field of table.fields) {
      const { builder } = columnBuilder(field, dialect);
      usedBuilders.add(builder);
    }
  }

  // Generate each table body first, so imports reflect what is actually used
  const body: string[] = [];
  let usesSql = false;
  for (let i = 0; i < diagram.tables.length; i++) {
    const table = diagram.tables[i]!;
    const varName = toCamelCase(table.name);
    const pkFields = table.fields.filter((f) => f.primaryKey);
    const compositePrimaryKey = pkFields.length > 1;
    const indexes = columnIndexes(table);
    const uniqueColumns = new Set(indexes.filter((idx) => idx.unique && idx.columns.length === 1).map((idx) => idx.columns[0]));

    body.push(`export const ${varName} = ${tableFunction}("${table.name}", {`);

    for (const field of table.fields) {
      const colInfo = buildColumnBuilder(field, table, dialect, fkMap, compositePrimaryKey, uniqueColumns.has(field.name));
      const camelFieldName = toCamelCase(field.name);
      const chainStr = colInfo.chains.join("");
      if (chainStr.includes("sql`")) usesSql = true;
      body.push(`  ${camelFieldName}: ${colInfo.builder}(${colInfo.args})${chainStr},`);
    }

    const columnList = (names: string[]) => names.map((name) => `table.${toCamelCase(name)}`).join(", ");
    const extras: string[] = [];
    if (compositePrimaryKey) {
      usedBuilders.add("primaryKey");
      extras.push(`primaryKey({ columns: [${columnList(pkFields.map((f) => f.name))}] })`);
    }
    for (const key of compositeKeys) {
      if (key.sourceTable !== table) continue;
      usedBuilders.add("foreignKey");
      const target = key.targetTable === table ? "table" : toCamelCase(key.targetTable.name);
      const foreignColumns = key.targetFields.map((f) => `${target}.${toCamelCase(f.name)}`).join(", ");
      const actions = key.actions.map(({ event, action }) => `.${event}("${action.toLowerCase()}")`).join("");
      extras.push(`foreignKey({ columns: [${columnList(key.sourceFields.map((f) => f.name))}], foreignColumns: [${foreignColumns}] })${actions}`);
    }
    for (const idx of indexes) {
      const builder = idx.unique ? "uniqueIndex" : "index";
      usedBuilders.add(builder);
      extras.push(`${builder}("${idx.name || `idx_${table.name}_${idx.columns.join("_")}`}").on(${columnList(idx.columns)})`);
    }

    if (extras.length > 0) {
      body.push("}, (table) => [");
      body.push(...extras.map((extra) => `  ${extra},`));
      body.push("]);");
    } else {
      body.push("});");
    }

    if (i < diagram.tables.length - 1) {
      body.push("");
    }
  }

  // Build import statements
  const builderNames = Array.from(usedBuilders).sort();
  const lines: string[] = [];
  if (usesSql) {
    lines.push('import { sql } from "drizzle-orm";');
  }
  lines.push(`import { ${builderNames.join(", ")} } from "${dialectModule}";`);
  lines.push("");
  lines.push(...body);

  return lines.join("\n") + "\n";
}
