import type { Diagram, DBTable, DBField } from "../domain";
import { toCamelCase } from "./case-utils";
import { arrayDefault, arrayDimensions, baseType, castText, columnIndexes, isAutoIncrement, isEmptyArray, isGeneratedMarker, isUnsigned, statedActions, typeArguments } from "./column-utils";

/**
 * Naively singularize a word (handles common English plural suffixes).
 */
function singularize(word: string): string {
  const lower = word.toLowerCase();
  if (lower.endsWith("ies") && word.length > 3) {
    return word.slice(0, -3) + "y";
  }
  // classes -> class, boxes -> box, matches -> match, wishes -> wish
  if (/(ss|x|ch|sh)es$/.test(lower)) {
    return word.slice(0, -2);
  }
  // statuses -> status, buses -> bus (but houses -> house, causes -> cause)
  if (lower.endsWith("uses") && !/[ao]uses$/.test(lower)) {
    return word.slice(0, -2);
  }
  // courses -> course, cases -> case, sizes -> size
  if (lower.endsWith("s") && !lower.endsWith("ss") && !lower.endsWith("us") && !lower.endsWith("is")) {
    return word.slice(0, -1);
  }
  return word;
}

/**
 * Convert a snake_case or lowercase table name to PascalCase model name.
 * Singularizes the last segment (e.g., "user_roles" -> "UserRole").
 */
function toPascalCase(name: string): string {
  const parts = name.split(/[_\-\s]+/);
  if (parts.length > 0) {
    parts[parts.length - 1] = singularize(parts[parts.length - 1]!);
  }
  return parts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join("");
}

/**
 * Map a databaseType to a Prisma datasource provider string.
 */
function mapDatabaseTypeToProvider(dbType: string): string {
  switch (dbType) {
    case "postgresql":
    case "supabase":
      return "postgresql";
    case "mysql":
    case "mariadb":
      return "mysql";
    case "sqlite":
      return "sqlite";
    case "cockroachdb":
      return "cockroachdb";
    default:
      return "postgresql";
  }
}

/**
 * Map a SQL type string to a Prisma scalar type.
 */
function mapSqlTypeToPrisma(sqlType: string): string {
  switch (baseType(sqlType)) {
    case "INT":
    case "INTEGER":
    case "SMALLINT":
    case "TINYINT":
    case "MEDIUMINT":
    case "SERIAL":
    case "SMALLSERIAL":
      return "Int";
    case "BIGINT":
    case "BIGSERIAL":
      return "BigInt";
    case "FLOAT":
    case "REAL":
    case "DOUBLE":
    case "DOUBLE PRECISION":
      return "Float";
    // Exact numbers: an amount of money must not become a floating point one
    case "DECIMAL":
    case "NUMERIC":
      return "Decimal";
    case "BOOLEAN":
    case "BOOL":
      return "Boolean";
    case "VARCHAR":
    case "CHAR":
    case "CHARACTER VARYING":
    case "TEXT":
    case "NVARCHAR":
    case "NTEXT":
    case "CLOB":
    case "UUID":
      return "String";
    case "TIMESTAMP":
    case "TIMESTAMPTZ":
    case "TIMESTAMP WITH TIME ZONE":
    case "TIMESTAMP WITHOUT TIME ZONE":
    case "DATETIME":
    case "DATE":
      return "DateTime";
    case "JSON":
    case "JSONB":
      return "Json";
    case "BYTEA":
    case "BLOB":
    case "BINARY":
    case "VARBINARY":
      return "Bytes";
    default:
      return "String";
  }
}

const UNSIGNED_TYPES: Record<string, string> = {
  TINYINT: "UnsignedTinyInt",
  SMALLINT: "UnsignedSmallInt",
  MEDIUMINT: "UnsignedMediumInt",
  INT: "UnsignedInt",
  INTEGER: "UnsignedInt",
  BIGINT: "UnsignedBigInt",
};

/** Only these have lists of scalars, of one dimension. */
function isList(sqlType: string, provider: string): boolean {
  return arrayDimensions(sqlType) === 1 && (provider === "postgresql" || provider === "cockroachdb");
}

/**
 * The `@db` attribute that keeps what the Prisma scalar alone would lose: a length, a precision,
 * a time zone. Nothing where the scalar already gives the type, nor in SQLite, which has none.
 */
function nativeType(sqlType: string, provider: string): string | undefined {
  const args = typeArguments(sqlType);
  const withArgs = (name: string) => (args.length > 0 ? `@db.${name}(${args.join(", ")})` : undefined);
  const base = baseType(sqlType);
  if (provider === "sqlite") return undefined;

  if (base === "DECIMAL" || base === "NUMERIC") return withArgs("Decimal");
  if (base === "DATE") return "@db.Date";
  if (provider === "mysql" && isUnsigned(sqlType)) {
    const name = UNSIGNED_TYPES[base];
    if (name) return `@db.${name}`;
  }
  if (provider !== "mysql") {
    if (base === "UUID") return "@db.Uuid";
    if (base === "TIMESTAMPTZ" || base === "TIMESTAMP WITH TIME ZONE") return withArgs("Timestamptz") ?? "@db.Timestamptz";
  }
  // CockroachDB has other names for these
  if (provider === "cockroachdb") return undefined;
  if (base === "SMALLINT" || base === "SMALLSERIAL") return "@db.SmallInt";
  if (base === "VARCHAR" || base === "CHARACTER VARYING") return withArgs("VarChar");
  if (base === "CHAR") return withArgs("Char");
  // Without it, a String is a VARCHAR(191) in MySQL
  if (base === "TEXT" && provider === "mysql") return "@db.Text";
  return undefined;
}

const PRISMA_ACTIONS: Record<string, string> = {
  CASCADE: "Cascade",
  "SET NULL": "SetNull",
  "SET DEFAULT": "SetDefault",
  RESTRICT: "Restrict",
  "NO ACTION": "NoAction",
};

/**
 * Build Prisma attribute annotations for a field.
 */
function buildFieldAttributes(field: DBField, compositePrimaryKey: boolean, unique: boolean, provider: string): string {
  const attrs: string[] = [];

  if (field.primaryKey && !compositePrimaryKey) {
    attrs.push("@id");
  }

  if (isAutoIncrement(field)) {
    attrs.push("@default(autoincrement())");
  } else if (isGeneratedMarker(field.default)) {
    if (mapSqlTypeToPrisma(field.type) === "DateTime") attrs.push("@default(now())");
  } else if (isList(field.type, provider)) {
    const value = arrayDefault(field);
    if (value) attrs.push(isEmptyArray(value) ? "@default([])" : `@default(dbgenerated(${JSON.stringify(value)}))`);
  } else if (field.default !== undefined && field.default !== "") {
    const defVal = String(field.default);
    if (defVal.toLowerCase() === "uuid()" || defVal.toLowerCase() === "gen_random_uuid()") {
      attrs.push("@default(uuid())");
    } else if (defVal.toLowerCase() === "now()" || defVal.toLowerCase() === "current_timestamp") {
      attrs.push("@default(now())");
    } else if (defVal === "true" || defVal === "false") {
      attrs.push(`@default(${defVal})`);
    } else if (!isNaN(Number(defVal))) {
      attrs.push(`@default(${defVal})`);
    } else {
      const text = castText(defVal);
      attrs.push(`@default(${text === undefined ? `"${defVal}"` : JSON.stringify(text)})`);
    }
  }

  if (unique && !field.primaryKey) {
    attrs.push("@unique");
  }

  // Map column name if camelCase differs from original
  const camelName = toCamelCase(field.name);
  if (camelName !== field.name) {
    attrs.push(`@map("${field.name}")`);
  }

  const native = nativeType(field.type, provider);
  if (native) attrs.push(native);

  return attrs.length > 0 ? " " + attrs.join(" ") : "";
}

interface RelationInfo {
  sourceTable: DBTable;
  sourceField: DBField;
  targetTable: DBTable;
  targetField: DBField;
  cardinality: string;
  relationshipId: string;
}

/**
 * Gather all relationship info for a diagram.
 */
function gatherRelations(diagram: Diagram): RelationInfo[] {
  const result: RelationInfo[] = [];
  const tablesById = new Map(diagram.tables.map((t) => [t.id, t]));
  for (const rel of diagram.relationships) {
    const sourceTable = tablesById.get(rel.sourceTableId);
    const targetTable = tablesById.get(rel.targetTableId);
    if (!sourceTable || !targetTable) continue;
    const sourceField = sourceTable.fields.find((f) => f.id === rel.sourceFieldId);
    const targetField = targetTable.fields.find((f) => f.id === rel.targetFieldId);
    if (!sourceField || !targetField) continue;
    result.push({
      sourceTable,
      sourceField,
      targetTable,
      targetField,
      cardinality: rel.cardinality,
      relationshipId: rel.id,
    });
  }
  return result;
}

/**
 * Count how many relations exist between the same pair of tables (for disambiguation).
 */
function countRelationsBetween(relations: RelationInfo[], tableA: string, tableB: string): number {
  return relations.filter(
    (r) =>
      (r.sourceTable.id === tableA && r.targetTable.id === tableB) ||
      (r.sourceTable.id === tableB && r.targetTable.id === tableA),
  ).length;
}

/** Return `base`, or `base2`, `base3`, ... — the first name not yet taken in the model. */
function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  let n = 2;
  while (taken.has(name)) {
    name = `${base}${n}`;
    n++;
  }
  taken.add(name);
  return name;
}

/** Relation field name derived from the FK column: `author_id` -> `author`, `created_by` -> `createdByUser`. */
function relationFieldBase(rel: RelationInfo): string {
  const fkFieldCamel = toCamelCase(rel.sourceField.name);
  const stripped = fkFieldCamel.replace(/Id$/, "");
  if (stripped && stripped !== fkFieldCamel) return stripped;
  return `${fkFieldCamel}${toPascalCase(rel.targetTable.name)}`;
}

export function exportDiagramToPrisma(diagram: Diagram): string {
  const lines: string[] = [];
  const provider = mapDatabaseTypeToProvider(diagram.databaseType);

  // Generator block
  lines.push("generator client {");
  lines.push('  provider = "prisma-client-js"');
  lines.push("}");
  lines.push("");

  // Datasource block
  lines.push("datasource db {");
  lines.push(`  provider = "${provider}"`);
  lines.push('  url      = env("DATABASE_URL")');
  lines.push("}");

  const allRelations = gatherRelations(diagram);

  // Name each relation's forward field once, so the reverse side can refer to it.
  const forwardNames = new Map<RelationInfo, string>();
  const takenByTable = new Map<string, Set<string>>();
  for (const table of diagram.tables) {
    takenByTable.set(table.id, new Set(table.fields.map((f) => toCamelCase(f.name))));
  }
  for (const rel of allRelations) {
    const taken = takenByTable.get(rel.sourceTable.id)!;
    forwardNames.set(rel, uniqueName(relationFieldBase(rel), taken));
  }

  // Generate each model
  for (const table of diagram.tables) {
    lines.push("");
    const modelName = toPascalCase(table.name);
    lines.push(`model ${modelName} {`);

    const pkFields = table.fields.filter((f) => f.primaryKey);
    const compositePrimaryKey = pkFields.length > 1;
    const taken = takenByTable.get(table.id)!;

    // One unique column is written next to it, as `@unique`
    const indexes = columnIndexes(table);
    const uniqueColumns = new Set(indexes.filter((idx) => idx.unique && idx.columns.length === 1).map((idx) => idx.columns[0]));

    // Regular scalar fields
    for (const field of table.fields) {
      const prismaType = mapSqlTypeToPrisma(field.type);
      const camelName = toCamelCase(field.name);
      // A list is empty, never null
      const list = isList(field.type, provider);
      const suffix = list ? "[]" : field.nullable && !field.primaryKey ? "?" : "";
      const attrs = buildFieldAttributes(field, compositePrimaryKey, field.unique || uniqueColumns.has(field.name), provider);
      lines.push(`  ${camelName} ${prismaType}${suffix}${attrs}`);
    }

    // Relation fields where this table is the SOURCE (has the FK)
    const outgoingRelations = allRelations.filter((r) => r.sourceTable.id === table.id);
    for (const rel of outgoingRelations) {
      const targetModelName = toPascalCase(rel.targetTable.name);
      const fkFieldCamel = toCamelCase(rel.sourceField.name);
      const targetFieldCamel = toCamelCase(rel.targetField.name);
      const relationFieldName = forwardNames.get(rel)!;

      const needsName = countRelationsBetween(allRelations, rel.sourceTable.id, rel.targetTable.id) > 1;
      const relationAttrParts = [`fields: [${fkFieldCamel}]`, `references: [${targetFieldCamel}]`];
      if (needsName) {
        relationAttrParts.unshift(`"${rel.relationshipId}"`);
      }
      for (const { event, action } of statedActions(rel.sourceField)) {
        // Prisma refuses a schema with an action that its field or its database cannot take
        if (action === "SET NULL" && !rel.sourceField.nullable) continue;
        if (action === "SET DEFAULT" && provider === "mysql") continue;
        relationAttrParts.push(`${event}: ${PRISMA_ACTIONS[action]}`);
      }

      const nullable = rel.sourceField.nullable ? "?" : "";
      lines.push(`  ${relationFieldName} ${targetModelName}${nullable} @relation(${relationAttrParts.join(", ")})`);
    }

    // Reverse relation fields where this table is the TARGET (other table has FK pointing here)
    const incomingRelations = allRelations.filter((r) => r.targetTable.id === table.id);
    for (const rel of incomingRelations) {
      const sourceModelName = toPascalCase(rel.sourceTable.name);
      const needsName = countRelationsBetween(allRelations, rel.sourceTable.id, rel.targetTable.id) > 1;
      const nameAttr = needsName ? `("${rel.relationshipId}")` : "";
      // With several relations to the same table, qualify by the forward field: messagesAsSender.
      const qualifier = needsName
        ? `As${forwardNames.get(rel)!.charAt(0).toUpperCase()}${forwardNames.get(rel)!.slice(1)}`
        : "";

      if (rel.cardinality === "one-to-one") {
        // Singular: use the singularized model name in camelCase
        const base = sourceModelName.charAt(0).toLowerCase() + sourceModelName.slice(1) + qualifier;
        const reverseFieldName = uniqueName(base, taken);
        lines.push(`  ${reverseFieldName} ${sourceModelName}?${nameAttr ? ` @relation${nameAttr}` : ""}`);
      } else {
        // one-to-many or many-to-many: array - use table name directly (usually already plural)
        const reverseFieldName = uniqueName(toCamelCase(rel.sourceTable.name) + qualifier, taken);
        lines.push(`  ${reverseFieldName} ${sourceModelName}[]${nameAttr ? ` @relation${nameAttr}` : ""}`);
      }
    }

    if (compositePrimaryKey) {
      lines.push(`  @@id([${pkFields.map((f) => toCamelCase(f.name)).join(", ")}])`);
    }

    for (const idx of indexes) {
      if (idx.unique && idx.columns.length === 1) continue;
      const map = idx.name ? `, map: "${idx.name}"` : "";
      lines.push(`  ${idx.unique ? "@@unique" : "@@index"}([${idx.columns.map(toCamelCase).join(", ")}]${map})`);
    }

    // @@map if the model name differs from the table name
    if (modelName !== table.name) {
      lines.push(`  @@map("${table.name}")`);
    }

    lines.push("}");
  }

  return lines.join("\n") + "\n";
}
