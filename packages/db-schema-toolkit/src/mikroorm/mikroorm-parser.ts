import type { Diagram, Cardinality } from "../domain";
import type { ParsedColumn, ParsedIndex } from "../parsing/types";
import { buildDiagram } from "../parsing/build-diagram";
import {
  type Entity,
  type EntityProperty,
  type JoinColumn,
  entityRelationships,
  entityTables,
  resolveEntityColumns,
} from "../parsing/entity-columns";
import { optionActions } from "../parsing/referential-actions";
import { extractBraceBlock } from "../parsing/extract-brace-block";
import { resolveClassInheritance } from "../parsing/inline-helpers";

interface MikroORMEntity extends Entity {
  indexes: ParsedIndex[];
}

/**
 * Parse MikroORM entity definitions from TypeScript source into a Diagram.
 * Uses regex-based parsing since we can't run TypeScript in the browser.
 */
export function parseMikroORMSchema(content: string, name?: string): Diagram {
  const entities = extractEntities(content);

  // A single join column is named as its property, so the ones of a key start with it
  resolveEntityColumns(entities, (property, referenced) => `${property}_${referenced.name}`);

  return buildDiagram(
    entityTables(entities),
    entityRelationships(entities),
    "postgresql",
    name ?? "MikroORM Schema",
  );
}

// -- Entity extraction --------------------------------------------------------

function extractEntities(content: string): MikroORMEntity[] {
  const entities: MikroORMEntity[] = [];

  // Extract all class bodies for inheritance resolution (AST-based when available)
  const classBodies = resolveClassInheritance(content);

  // Match @Entity() or @Entity({ tableName: '...' }), optional extra class
  // decorators, then `[export [default]] class Name`
  const entityRegex =
    /@Entity\s*\(\s*(\{[^}]*\})?\s*\)\s*(?:@\w+(?:\s*\([^()]*(?:\([^()]*\)[^()]*)*\))?\s*)*(?:export\s+)?(?:default\s+)?class\s+(\w+)(?:\s+extends\s+(\w+))?/g;

  let match;
  while ((match = entityRegex.exec(content)) !== null) {
    const entityOpts = match[1];
    const className = match[2]!;
    const parentClassName = match[3];

    let tableName = className;
    if (entityOpts) {
      const tableNameMatch = entityOpts.match(
        /tableName\s*:\s*["'`](\w+)["'`]/,
      );
      if (tableNameMatch) {
        tableName = tableNameMatch[1]!;
      }
    }

    // Find the opening brace of the class body
    let braceStart = -1;
    for (let i = match.index + match[0].length; i < content.length; i++) {
      if (content[i] === "{") {
        braceStart = i;
        break;
      }
    }
    if (braceStart === -1) continue;

    let body = extractBraceBlock(content, braceStart);
    if (!body) continue;

    // Merge parent class columns if this entity extends another class
    if (parentClassName) {
      const parentBody = classBodies.get(parentClassName);
      if (parentBody) {
        body = parentBody + "\n" + body;
      }
    }

    const properties = parseEntityColumns(body, (name) => classBodies.has(name));
    const indexes = parseEntityIndexes(body);

    entities.push({ className, tableName, properties, columns: [], foreignKeys: [], indexes });
  }

  return entities;
}


// -- Column parsing -----------------------------------------------------------

function parseEntityColumns(
  body: string,
  isClass: (name: string) => boolean,
): EntityProperty[] {
  const properties: EntityProperty[] = [];

  // Match one or more decorators followed by a field declaration
  // Decorator: @Word(...) possibly with nested parens. The type ends at `;` or
  // at the end of the line, so semicolon-free code is accepted.
  const propertyRegex =
    /((?:@\w+(?:\s*\([^()]*(?:\([^()]*\)[^()]*)*\))\s*)+)\s*(\w+)\s*(?:[!?])?\s*:\s*([^;\n]+);?/g;

  let match;
  while ((match = propertyRegex.exec(body)) !== null) {
    const decorators = match[1]!;
    const fieldName = match[2]!;
    const tsType = match[3]!.trim();

    // Skip relation fields that don't create columns
    const isOneToMany = /@OneToMany\s*\(/.test(decorators);
    const isManyToMany = /@ManyToMany\s*\(/.test(decorators);
    if (isOneToMany || isManyToMany) continue;

    const hasPrimaryKey = /@PrimaryKey\s*\(/.test(decorators);
    const isPrimaryKey = hasPrimaryKey || /\bprimary\s*:\s*true/.test(decorators);
    const isProperty = /@Property\s*\(/.test(decorators);
    const isManyToOne = /@ManyToOne\s*\(/.test(decorators);
    const isOneToOne = /@OneToOne\s*\(/.test(decorators);
    const isEnum = /@Enum\s*\(/.test(decorators);
    const isUnique = /@Unique\s*\(/.test(decorators);

    // Only process recognized MikroORM decorators
    if (!isPrimaryKey && !isProperty && !isManyToOne && !isOneToOne && !isEnum)
      continue;

    // Resolve column type
    let colType = mapTSTypeToSQL(tsType);
    let nullable = false;
    let unique = isUnique;
    let defaultValue: string | undefined;
    let columnName = fieldName;

    // Handle @Property() options
    if (isProperty) {
      const propOptMatch = decorators.match(
        /@Property\s*\(\s*(?:\{([^}]*)\})?\s*\)/,
      );
      if (propOptMatch?.[1]) {
        const opts = propOptMatch[1];

        // type option: @Property({ type: 'string' })
        const typeMatch = opts.match(/type\s*:\s*["'`](\w+)["'`]/);
        if (typeMatch) {
          colType = mapMikroORMTypeToSQL(typeMatch[1]!);
        }

        // columnType option: @Property({ columnType: 'uuid' })
        const colTypeMatch = opts.match(/columnType\s*:\s*["'`](\w+)["'`]/);
        if (colTypeMatch) {
          colType = colTypeMatch[1]!.toUpperCase();
        }

        // nullable
        if (/nullable\s*:\s*true/.test(opts)) nullable = true;

        // unique
        if (/unique\s*:\s*true/.test(opts)) unique = true;

        // default
        const defaultMatch = opts.match(
          /default\s*:\s*("[^"]*"|'[^']*'|[^,}]+)/,
        );
        if (defaultMatch) {
          let val = defaultMatch[1]!.trim();
          if (
            (val.startsWith('"') && val.endsWith('"')) ||
            (val.startsWith("'") && val.endsWith("'"))
          ) {
            val = val.slice(1, -1);
          }
          defaultValue = val;
        }

        // fieldName / name override
        const nameMatch = opts.match(/(?:fieldName|name)\s*:\s*["'`](\w+)["'`]/);
        if (nameMatch) columnName = nameMatch[1]!;

        // length for varchar
        const lengthMatch = opts.match(/length\s*:\s*(\d+)/);
        if (lengthMatch) {
          colType =
            colType === "VARCHAR"
              ? `VARCHAR(${lengthMatch[1]})`
              : `${colType}(${lengthMatch[1]})`;
        }
      }
    }

    // Handle @PrimaryKey() options
    if (hasPrimaryKey) {
      const pkOptMatch = decorators.match(
        /@PrimaryKey\s*\(\s*(?:\{([^}]*)\})?\s*\)/,
      );
      if (pkOptMatch?.[1]) {
        const opts = pkOptMatch[1];
        const colTypeMatch = opts.match(/columnType\s*:\s*["'`](\w+)["'`]/);
        if (colTypeMatch) {
          colType = colTypeMatch[1]!.toUpperCase();
        }
        const typeMatch = opts.match(/type\s*:\s*["'`](\w+)["'`]/);
        if (typeMatch) {
          colType = mapMikroORMTypeToSQL(typeMatch[1]!);
        }
      }
    }

    // Handle @Enum() — resolve to VARCHAR by default
    if (isEnum) {
      colType = "VARCHAR";
    }

    // Handle @ManyToOne / @OneToOne FK columns
    let references: ParsedColumn["references"] | undefined;
    let cardinality: Cardinality | undefined;
    let relation: EntityProperty["relation"];

    if (isManyToOne || isOneToOne) {
      cardinality = isManyToOne ? "one-to-many" : "one-to-one";

      const targetClass = relationTarget(decorators, tsType, isClass);
      if (targetClass) {
        // Version 6 names them deleteRule and updateRule
        const actions = optionActions(decorators, "onDelete|deleteRule", "onUpdateIntegrity|updateRule");
        // Convention: FK references 'id' by default
        references = { table: targetClass, column: "id", ...actions };
        // The side of a one-to-one that has no column of its own says which property has it
        if (!/\bmappedBy\s*:/.test(decorators)) {
          relation = { targetClass, joins: joinColumns(decorators), nullable: /\bnullable\s*:\s*true/.test(decorators), ...actions };
        }
      }

      // For ManyToOne/OneToOne, the column name is typically fieldName + "Id" or just fieldName
      // Use fieldName as the column name (MikroORM creates `field_id` or similar)
      if (!isProperty) {
        colType = "INTEGER";
      }
    }

    properties.push({
      column: {
        property: fieldName,
        name: columnName,
        type: colType,
        primaryKey: isPrimaryKey,
        unique,
        nullable: isPrimaryKey ? false : nullable,
        default: defaultValue,
        references,
        cardinality,
      },
      explicit: hasPrimaryKey || isProperty || isEnum,
      relation,
    });
  }

  return properties;
}

/**
 * `() => Entity` or `"Entity"`, alone or as the option `entity`. Without either, MikroORM takes the
 * type of the property, which is how a key made of relations is often written: `@ManyToOne({ primary: true })`.
 */
function relationTarget(decorators: string, tsType: string, isClass: (name: string) => boolean): string | undefined {
  const stated = /@(?:ManyToOne|OneToOne)\s*\(\s*(\{[^}]*?\bentity\s*:\s*)?(?:\(\)\s*=>\s*(\w+)|["'`](\w+)["'`])/.exec(decorators);
  if (stated && !stated[1]) return stated[2] ?? stated[3];
  // The side that has no column of its own
  if (/\bmappedBy\s*:/.test(decorators)) return undefined;
  if (stated) return stated[2] ?? stated[3];
  const type = /^(?:\w+\s*<\s*)?(\w+)/.exec(tsType)?.[1];
  return type && isClass(type) ? type : undefined;
}

/** `joinColumns: ["order_id", "line_no"]`, also named fieldNames, with the columns they refer to. */
function joinColumns(options: string): JoinColumn[] {
  const listed = (key: string) =>
    [...(new RegExp(String.raw`\b(?:${key})\s*:\s*\[([^\]]*)\]`).exec(options)?.[1] ?? "").matchAll(/["'`](\w+)["'`]/g)].map((m) => m[1]!);
  const names = listed("joinColumns|fieldNames");
  const referenced = listed("referencedColumnNames");
  return (names.length > 0 ? names : referenced).map((_, i) => ({ name: names[i], referenced: referenced[i] }));
}

// -- Index parsing ------------------------------------------------------------

function parseEntityIndexes(
  body: string,
): { name: string; columns: string[]; unique: boolean }[] {
  const indexes: { name: string; columns: string[]; unique: boolean }[] = [];

  // Match @Index() on individual fields — extract column name from the field
  // We look for @Index() followed by other decorators and a field name
  const fieldIndexRegex =
    /@Index\s*\(\s*(?:\{([^}]*)\})?\s*\)\s*(?:@\w+(?:\s*\([^)]*(?:\([^)]*\)[^)]*)*\))\s*)*(\w+)\s*[!?]?\s*:/g;

  let match;
  while ((match = fieldIndexRegex.exec(body)) !== null) {
    const opts = match[1] || "";
    const fieldName = match[2]!;
    const isUnique = /unique\s*:\s*true/.test(opts);
    indexes.push({
      name: `idx_${fieldName}`,
      columns: [fieldName],
      unique: isUnique,
    });
  }

  return indexes;
}

// -- Type mapping -------------------------------------------------------------

function mapTSTypeToSQL(tsType: string): string {
  const cleanType = tsType
    .replace(/\[\]$/, "")
    .replace(/<.*>/, "")
    .replace(/\s*\|.*/, "") // Remove union types (e.g., "string | null")
    .trim();

  const map: Record<string, string> = {
    string: "VARCHAR",
    number: "INTEGER",
    boolean: "BOOLEAN",
    Date: "TIMESTAMP",
    bigint: "BIGINT",
    Buffer: "BYTEA",
  };

  return map[cleanType] || "VARCHAR";
}

function mapMikroORMTypeToSQL(mikroType: string): string {
  const map: Record<string, string> = {
    string: "VARCHAR",
    number: "INTEGER",
    boolean: "BOOLEAN",
    date: "TIMESTAMP",
    Date: "TIMESTAMP",
    bigint: "BIGINT",
    text: "TEXT",
    integer: "INTEGER",
    smallint: "SMALLINT",
    float: "FLOAT",
    double: "DOUBLE",
    decimal: "DECIMAL",
    uuid: "UUID",
    json: "JSON",
    jsonb: "JSONB",
    blob: "BYTEA",
  };

  return map[mikroType] || mikroType.toUpperCase();
}
