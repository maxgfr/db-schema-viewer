import type { Diagram, Cardinality } from "../domain";
import type { ParsedColumn, ParsedIndex } from "../parsing/types";
import { buildDiagram } from "../parsing/build-diagram";
import {
  type Entity,
  type EntityColumn,
  type EntityForeignKey,
  type EntityProperty,
  type JoinColumn,
  entityRelationships,
  entityTables,
  findColumn,
  findEntity,
  joinPairs,
  resolveEntityColumns,
} from "../parsing/entity-columns";
import { optionActions } from "../parsing/referential-actions";
import { extractBraceBlock } from "../parsing/extract-brace-block";
import { resolveClassInheritance } from "../parsing/inline-helpers";

/** Owner side of a @ManyToMany with @JoinTable: the join table TypeORM creates. */
interface JoinTableSpec {
  propertyName: string;
  targetClass: string;
  options: string;
}

interface TypeORMEntity extends Entity {
  indexes: ParsedIndex[];
  joinTables: JoinTableSpec[];
  /** The arguments of each `@ForeignKey` on the class. */
  declaredKeys: string[];
}

/**
 * Parse TypeORM entity definitions from TypeScript source into a Diagram.
 * Uses regex-based parsing since we can't run TypeScript in the browser.
 */
export function parseTypeORMSchema(content: string, name?: string): Diagram {
  const entities = extractEntities(content);

  resolveEntityColumns(entities, (property, referenced) => camelCase(`${property}_${referenced.property ?? referenced.name}`));
  for (const entity of entities) {
    entity.foreignKeys.push(...entity.declaredKeys.flatMap((args) => declaredForeignKey(args, entity, entities)));
  }
  entities.push(...buildJoinTables(entities));

  return buildDiagram(entityTables(entities), entityRelationships(entities), "postgresql", name ?? "TypeORM Schema");
}

// ── Entity extraction ──────────────────────────────────────────────

function extractEntities(content: string): TypeORMEntity[] {
  const entities: TypeORMEntity[] = [];

  // Extract all class bodies for inheritance resolution (AST-based when available)
  const classBodies = resolveClassInheritance(content);

  const entityRegex =
    /@Entity\s*\(\s*(?:["'`](\w+)["'`]|(\{[^}]*\}))?\s*\)\s*(?:@\w+(?:\s*\([^()]*(?:\([^()]*\)[^()]*)*\))?\s*)*(?:export\s+)?(?:default\s+)?class\s+(\w+)(?:\s+extends\s+(\w+))?/g;

  let match;
  while ((match = entityRegex.exec(content)) !== null) {
    const entityDecoTableName = match[1];
    const entityOpts = match[2];
    const className = match[3]!;
    const parentClassName = match[4];

    let tableName = className;
    if (entityDecoTableName) {
      tableName = entityDecoTableName;
    } else if (entityOpts) {
      const nameMatch = entityOpts.match(/name\s*:\s*["'`](\w+)["'`]/);
      if (nameMatch) {
        tableName = nameMatch[1]!;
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

    const { properties, joinTables } = parseEntityColumns(body);
    const indexes = parseEntityIndexes(
      content,
      match.index,
      match.index + match[0].length,
    );

    entities.push({
      className,
      tableName,
      properties,
      columns: [],
      foreignKeys: [],
      indexes,
      joinTables,
      declaredKeys: classForeignKeys(content, match.index, match.index + match[0].length),
    });
  }

  return entities;
}


// ── Column parsing ─────────────────────────────────────────────────

function parseEntityColumns(body: string): { properties: EntityProperty[]; joinTables: JoinTableSpec[] } {
  const properties: EntityProperty[] = [];
  const joinTables: JoinTableSpec[] = [];

  const propertyRegex =
    /((?:@\w+(?:\s*\([^()]*(?:\([^()]*\)[^()]*)*\))\s*)+)\s*(\w+)\s*(?:!|(?:\?))?\s*:\s*([^;\n]+);?/g;

  let match;
  while ((match = propertyRegex.exec(body)) !== null) {
    const decorators = match[1]!;
    const fieldName = match[2]!;
    const tsType = match[3]!.trim();

    const manyToMany = /@ManyToMany\s*\(\s*(?:\(\s*\)\s*=>\s*)?(\w+)/.exec(decorators);
    if (manyToMany && /@JoinTable\s*\(/.test(decorators)) {
      joinTables.push({
        propertyName: fieldName,
        targetClass: manyToMany[1]!,
        options: decoratorArgs(decorators, "JoinTable") ?? "",
      });
    }

    // Skip relation fields that don't create columns
    const isRelation = /@(?:OneToMany|ManyToMany)\s*\(/.test(decorators);
    if (isRelation) continue;

    const isManyToOne = /@ManyToOne\s*\(/.test(decorators);
    const isOneToOne = /@OneToOne\s*\(/.test(decorators);
    const hasJoinColumn = /@JoinColumn\s*\(/.test(decorators);

    if (isOneToOne && !hasJoinColumn) continue;

    const isPrimaryGenerated = /@PrimaryGeneratedColumn\s*\(/.test(decorators);
    const isPrimaryColumn = /@PrimaryColumn\s*\(/.test(decorators);
    const isPK = isPrimaryGenerated || isPrimaryColumn || /\bprimary\s*:\s*true/.test(decorators);

    const isCreateDate = /@CreateDateColumn\s*\(/.test(decorators);
    const isUpdateDate = /@UpdateDateColumn\s*\(/.test(decorators);
    const isDeleteDate = /@DeleteDateColumn\s*\(/.test(decorators);
    const isDateColumn = isCreateDate || isUpdateDate || isDeleteDate;

    const isColumn = /@Column\s*\(/.test(decorators);

    if (!isPK && !isColumn && !isDateColumn && !isManyToOne && !isOneToOne)
      continue;

    // Resolve column type and options
    let colType = mapTSTypeToSQL(tsType);
    let nullable = false;
    let unique = false;
    let defaultValue: string | undefined;
    let columnName = fieldName;

    if (isPrimaryGenerated) {
      const pgMatch = decorators.match(
        /@PrimaryGeneratedColumn\s*\(\s*["'`](\w+)["'`]?\s*\)/,
      );
      colType = pgMatch && pgMatch[1] === "uuid" ? "UUID" : "INTEGER";
    }

    if (isPrimaryColumn) {
      const pcMatch = decorators.match(
        /@PrimaryColumn\s*\(\s*(?:\{([^}]*)\}|["'`](\w+)["'`])?\s*\)/,
      );
      if (pcMatch) {
        if (pcMatch[2]) {
          colType = pcMatch[2].toUpperCase();
        } else if (pcMatch[1]) {
          const typeMatch = pcMatch[1].match(/type\s*:\s*["'`](\w+)["'`]/);
          if (typeMatch) colType = typeMatch[1]!.toUpperCase();
        }
      }
    }

    if (isDateColumn) {
      colType = "TIMESTAMP";
      if (isDeleteDate) nullable = true;
    }

    // name option of the primary key and date decorators (@Column is handled below)
    for (const decorator of ["PrimaryGeneratedColumn", "PrimaryColumn", "CreateDateColumn", "UpdateDateColumn", "DeleteDateColumn"]) {
      const optionName = /\bname\s*:\s*["'`](\w+)["'`]/.exec(decoratorArgs(decorators, decorator) ?? "")?.[1];
      if (optionName) columnName = optionName;
    }

    if (isColumn) {
      const colOptMatch = decorators.match(
        /@Column\s*\(\s*(?:\{([^}]*)\}|["'`](\w+)["'`])?\s*\)/,
      );
      if (colOptMatch) {
        if (colOptMatch[2]) {
          colType = colOptMatch[2].toUpperCase();
        } else if (colOptMatch[1]) {
          const opts = colOptMatch[1];

          const typeMatch = opts.match(/type\s*:\s*["'`](\w+)["'`]/);
          if (typeMatch) colType = typeMatch[1]!.toUpperCase();

          const lengthMatch = opts.match(/length\s*:\s*(\d+)/);
          if (lengthMatch) {
            colType =
              colType === "VARCHAR"
                ? `VARCHAR(${lengthMatch[1]})`
                : `${colType}(${lengthMatch[1]})`;
          }

          if (/nullable\s*:\s*true/.test(opts)) nullable = true;
          if (/unique\s*:\s*true/.test(opts)) unique = true;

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

          const nameMatch = opts.match(/name\s*:\s*["'`](\w+)["'`]/);
          if (nameMatch) columnName = nameMatch[1]!;
        }
      }
    }

    // Handle ManyToOne / OneToOne FK columns
    let references: ParsedColumn["references"] | undefined;
    let cardinality: Cardinality | undefined;
    let relation: EntityProperty["relation"];

    if (isManyToOne || (isOneToOne && hasJoinColumn)) {
      cardinality = isManyToOne ? "one-to-many" : "one-to-one";

      const relMatch = decorators.match(
        /@(?:ManyToOne|OneToOne)\s*\(\s*\(\)\s*=>\s*(\w+)/,
      );
      const joins = joinColumns(decoratorArgs(decorators, "JoinColumn"));
      if (relMatch) {
        const options = decoratorArgs(decorators, isManyToOne ? "ManyToOne" : "OneToOne");
        const actions = optionActions(options);
        // Convention: FK references 'id' by default
        references = { table: relMatch[1]!, column: "id", ...actions };
        relation = { targetClass: relMatch[1]!, joins, nullable: !/\bnullable\s*:\s*false/.test(options ?? ""), ...actions };
      }
      columnName = joins[0]?.name ?? columnName;

      if (!isColumn) {
        colType = "INTEGER";
      }
    }

    properties.push({
      column: {
        property: fieldName,
        name: columnName,
        type: colType,
        primaryKey: isPK,
        unique,
        nullable: isPK ? false : nullable,
        default: defaultValue,
        references,
        cardinality,
      },
      explicit: isColumn || isPrimaryGenerated || isPrimaryColumn || isDateColumn,
      relation,
    });
  }

  return { properties, joinTables };
}

/** What `@JoinColumn` is given: the options of one column, or a list of them. */
function joinColumns(options: string | undefined): JoinColumn[] {
  const stated = (block: string, option: string) => new RegExp(`\\b${option}\\s*:\\s*["'\`](\\w+)["'\`]`).exec(block)?.[1];
  return [...(options ?? "").matchAll(/\{([^}]*)\}/g)].map(([block]) =>
    ({ name: stated(block, "name"), referenced: stated(block, "referencedColumnName") }));
}

/** Raw arguments of the first `@Name(...)` in a decorator list. */
function decoratorArgs(decorators: string, name: string): string | undefined {
  const start = new RegExp(`@${name}\\s*\\(`).exec(decorators);
  if (!start) return undefined;
  let depth = 1;
  const from = start.index + start[0].length;
  for (let i = from; i < decorators.length; i++) {
    const ch = decorators[i];
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return decorators.slice(from, i);
  }
  return undefined;
}

// ── Join tables ────────────────────────────────────────────────────

/** TypeORM's DefaultNamingStrategy camelCase: `questions_id` → `questionsId`. */
function camelCase(value: string): string {
  return value.replace(/_([a-z0-9])/gi, (_, c: string) => c.toUpperCase());
}

/** `joinColumn: { ... }` or `joinColumns: [{ ... }, { ... }]`, and the same for the inverse side. */
const JOIN_TABLE_COLUMNS = String.raw`s?\s*:\s*(\{[^}]*\}|\[[^\]]*\])`;

function buildJoinTables(entities: TypeORMEntity[]): TypeORMEntity[] {
  const joins: TypeORMEntity[] = [];

  for (const owner of entities) {
    for (const spec of owner.joinTables) {
      const target = findEntity(entities, spec.targetClass);
      const targetTable = target?.tableName ?? spec.targetClass;
      const tableName = /\bname\s*:\s*["'`](\w+)["'`]/.exec(
        spec.options.replace(new RegExp(String.raw`\b(?:joinColumn|inverseJoinColumn)${JOIN_TABLE_COLUMNS}`, "g"), ""),
      )?.[1] ?? `${owner.tableName}_${spec.propertyName}_${targetTable}`;

      const columns: EntityColumn[] = [];
      const foreignKeys: EntityForeignKey[] = [];
      const addSide = (entity: TypeORMEntity | undefined, table: string, key: "joinColumn" | "inverseJoinColumn") => {
        const stated = joinColumns(new RegExp(`\\b${key}${JOIN_TABLE_COLUMNS}`).exec(spec.options)?.[1]);
        const pairs = joinPairs(stated, entity?.columns).map(({ name, referenced, referencedName }) => {
          const column = referenced?.name ?? referencedName ?? "id";
          return { name: name ?? camelCase(`${table}_${column}`), type: referenced?.type ?? "INTEGER", column };
        });
        if (pairs.length === 0) pairs.push({ name: camelCase(`${table}_id`), type: "INTEGER", column: "id" });
        for (const { name, type, column } of pairs) {
          columns.push({
            name,
            type,
            primaryKey: true,
            unique: false,
            nullable: false,
            references: pairs.length === 1 ? { table, column } : undefined,
            cardinality: "one-to-many",
          });
        }
        if (pairs.length > 1) {
          foreignKeys.push({
            sourceColumns: pairs.map((pair) => pair.name),
            targetClass: table,
            targetColumns: pairs.map((pair) => pair.column),
            cardinality: "one-to-many",
          });
        }
      };
      addSide(owner, owner.tableName, "joinColumn");
      addSide(target, targetTable, "inverseJoinColumn");

      joins.push({ className: tableName, tableName, properties: [], columns, foreignKeys, indexes: [], joinTables: [], declaredKeys: [] });
    }
  }
  return joins;
}

// ── Foreign keys without a relation ────────────────────────────────

const DECORATORS = String.raw`(?:@\w+\s*\([^()]*(?:\([^()]*\)[^()]*)*\)\s*)+`;

/** The arguments of each `@ForeignKey` before `@Entity`, or between it and `class`. */
function classForeignKeys(content: string, entityStart: number, entityHeaderEnd: number): string[] {
  const before = new RegExp(`${DECORATORS}$`).exec(content.slice(Math.max(0, entityStart - 2000), entityStart))?.[0] ?? "";
  const decorators = before + content.slice(entityStart, entityHeaderEnd);
  return [...decorators.matchAll(/@ForeignKey\s*\(/g)].map((m) => decoratorArgs(decorators.slice(m.index), "ForeignKey") ?? "");
}

/** `() => City, ["cityId", "countryCode"], ["id", "countryCode"], { onDelete: "CASCADE" }` */
function declaredForeignKey(args: string, entity: TypeORMEntity, entities: TypeORMEntity[]): EntityForeignKey[] {
  const match = /^\s*(?:\(\s*\)\s*=>\s*(\w+)|["'`](\w+)["'`])\s*,\s*\[([^\]]*)\]\s*,\s*\[([^\]]*)\]/.exec(args);
  if (!match) return [];
  const targetClass = match[1] ?? match[2]!;
  // They are the names of properties
  const names = (list: string, columns: EntityColumn[] = []) =>
    [...list.matchAll(/["'`](\w+)["'`]/g)].map(([, name]) => findColumn(columns, name!)?.name ?? name!);
  return [{
    sourceColumns: names(match[3]!, entity.columns),
    targetClass,
    targetColumns: names(match[4]!, findEntity(entities, targetClass)?.columns),
    ...optionActions(args.slice(match[0].length)),
  }];
}

// ── Index parsing ──────────────────────────────────────────────────

function parseEntityIndexes(
  content: string,
  entityStart: number,
  entityHeaderEnd: number,
): { name: string; columns: string[]; unique: boolean }[] {
  const indexes: { name: string; columns: string[]; unique: boolean }[] = [];

  // Class-level @Index decorators may sit before @Entity or between it and `class`
  const before = content.substring(
    Math.max(0, entityStart - 500),
    entityHeaderEnd,
  );

  const indexRegex =
    /@Index\s*\(\s*(?:["'`](\w+)["'`]\s*,\s*)?\[([^\]]*)\](?:\s*,\s*\{([^}]*)\})?\s*\)/g;
  let idxMatch;
  while ((idxMatch = indexRegex.exec(before)) !== null) {
    const idxName = idxMatch[1] || `idx_${indexes.length}`;
    const cols = idxMatch[2]!
      .split(",")
      .map((s) => s.trim().replace(/["'`]/g, ""))
      .filter(Boolean);
    const opts = idxMatch[3] || "";
    const isUnique = /unique\s*:\s*true/.test(opts);

    indexes.push({ name: idxName, columns: cols, unique: isUnique });
  }

  return indexes;
}

// ── Type mapping ──────────────────────────────────────────────────

function mapTSTypeToSQL(tsType: string): string {
  const cleanType = tsType.replace(/\[\]$/, "").replace(/<.*>/, "").trim();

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
