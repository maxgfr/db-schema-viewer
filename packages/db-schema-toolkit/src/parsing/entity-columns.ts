import type { Cardinality } from "../domain";
import type { ParsedColumn, ParsedIndex, ParsedRelationship, ParsedTable, ReferentialActions } from "./types";
import { foreignKeyPairs } from "./foreign-key";

/** `property` is the name in the class, by which decorators refer to a column. */
export type EntityColumn = ParsedColumn & { property?: string; cardinality?: Cardinality };

/** A column that a relation states: its name, and what it refers to in the target. */
export interface JoinColumn {
  name?: string;
  referenced?: string;
}

/** What a property of a class makes, as its decorators state it. */
export interface EntityProperty {
  /** Its column. For a relation, the one it has when it refers to a single column. */
  column: EntityColumn;
  /** A column decorator states its type and nullability; a relation alone does not. */
  explicit: boolean;
  relation?: ReferentialActions & { targetClass: string; joins: JoinColumn[]; nullable: boolean };
}

export interface EntityForeignKey extends ReferentialActions {
  sourceColumns: string[];
  targetClass: string;
  targetColumns: string[];
  cardinality?: Cardinality;
}

export interface Entity {
  className: string;
  tableName: string;
  properties: EntityProperty[];
  /** Those of the table, set by `resolveEntityColumns`. */
  columns: EntityColumn[];
  /** Those on several columns, by the names in the database: `resolveEntityColumns` adds the ones of the relations. */
  foreignKeys: EntityForeignKey[];
}

/** By the name in the class, as decorators do, or else by the one in the database. */
export function findColumn(columns: EntityColumn[], name: string): EntityColumn | undefined {
  return columns.find((c) => c.property === name) ?? columns.find((c) => c.name === name);
}

/**
 * The columns of each table. A relation has one column for each that it refers to, so its
 * columns are only known with the primary key of the target. Those of the same name are one.
 */
export function resolveEntityColumns(
  entities: Entity[],
  joinColumnName: (property: string, referenced: EntityColumn) => string,
): void {
  const started = new Set<Entity>();
  const resolved = new Set<Entity>();

  const resolve = (entity: Entity) => {
    if (started.has(entity)) return;
    started.add(entity);
    const byName = new Map<string, { column: EntityColumn; explicit: boolean }>();

    for (const { column, explicit, relation } of entity.properties) {
      const target = relation && findEntity(entities, relation.targetClass);
      if (target) resolve(target);
      // Itself, or one that refers back to it: its key as the properties state it
      const targetColumns = target && (resolved.has(target) ? target.columns : target.properties.map((p) => p.column));
      const pairs = relation ? joinPairs(relation.joins, targetColumns) : [];

      if (!relation || pairs.length < 2) {
        const referenced = pairs[0]?.referenced;
        const references = column.references && referenced ? { ...column.references, column: referenced.name } : column.references;
        addColumn(entity.columns, byName, { ...column, references }, explicit);
        continue;
      }

      const names = pairs.map(({ name, referenced }) => name ?? joinColumnName(column.property ?? column.name, referenced!));
      names.forEach((name, i) => addColumn(entity.columns, byName, {
        name,
        type: pairs[i]!.referenced?.type ?? column.type,
        primaryKey: column.primaryKey,
        unique: false,
        nullable: relation.nullable && !column.primaryKey,
      }, false));
      const { targetClass, onDelete, onUpdate } = relation;
      entity.foreignKeys.push({
        sourceColumns: names,
        targetClass,
        targetColumns: pairs.map((pair, i) => pair.referenced?.name ?? pair.referencedName ?? names[i]!),
        cardinality: column.cardinality,
        onDelete,
        onUpdate,
      });
    }

    // Of a key on several columns, none is unique alone
    const primary = entity.columns.filter((c) => c.primaryKey);
    if (primary.length === 1) primary[0]!.unique = true;
    resolved.add(entity);
  };

  entities.forEach(resolve);
}

interface JoinPair {
  name?: string;
  referenced?: EntityColumn;
  referencedName?: string;
}

/** The columns a relation refers to: those it states, or else the primary key of the target. */
export function joinPairs(joins: JoinColumn[], targetColumns: EntityColumn[] | undefined): JoinPair[] {
  const key = targetColumns?.filter((c) => c.primaryKey) ?? [];
  if (key.length > 0 && !joins.some((join) => join.referenced)) {
    return key.map((referenced, i) => ({ name: joins[i]?.name, referenced }));
  }
  return joins.map(({ name, referenced: referencedName }, i) => {
    const referenced = (referencedName && targetColumns && findColumn(targetColumns, referencedName))
      || (joins.length === key.length ? key[i] : undefined);
    return { name: name ?? (referenced ? undefined : referencedName), referenced, referencedName };
  }).filter((pair) => pair.name || pair.referenced);
}

function addColumn(
  columns: EntityColumn[],
  byName: Map<string, { column: EntityColumn; explicit: boolean }>,
  column: EntityColumn,
  explicit: boolean,
): void {
  const existing = byName.get(column.name);
  if (!existing) {
    byName.set(column.name, { column, explicit });
    columns.push(column);
    return;
  }
  // The explicit column carries type and nullability; the relation carries the FK.
  const primary = existing.explicit || !explicit ? existing.column : column;
  const secondary = primary === column ? existing.column : column;
  Object.assign(existing.column, {
    ...primary,
    primaryKey: primary.primaryKey || secondary.primaryKey,
    unique: primary.unique || secondary.unique,
    references: primary.references ?? secondary.references,
    cardinality: primary.cardinality ?? secondary.cardinality,
  });
  existing.explicit = existing.explicit || explicit;
}

/** The relationships of the resolved entities, by the names of their tables. */
export function entityRelationships(entities: Entity[]): ParsedRelationship[] {
  return entities.flatMap((entity) => [
    ...entity.columns.flatMap((col) => col.references ? [{
      sourceTable: entity.tableName,
      sourceColumn: col.name,
      targetTable: tableNameOf(entities, col.references.table),
      targetColumn: col.references.column,
      cardinality: col.cardinality,
    }] : []),
    ...entity.foreignKeys.flatMap(({ targetClass, ...key }) =>
      foreignKeyPairs({ ...key, sourceTable: entity.tableName, targetTable: tableNameOf(entities, targetClass) })),
  ]);
}

/** The entities as tables: a reference names a table, and not a class. */
export function entityTables(entities: (Entity & { indexes: ParsedIndex[] })[]): ParsedTable[] {
  return entities.map((entity) => ({
    name: entity.tableName,
    columns: entity.columns.map(({ property: _property, cardinality: _cardinality, references, ...col }) => ({
      ...col,
      references: references && { ...references, table: tableNameOf(entities, references.table) },
    })),
    indexes: entity.indexes,
    isView: false,
  }));
}

export function findEntity<T extends Entity>(entities: T[], name: string): T | undefined {
  return entities.find((e) => e.className === name) ?? entities.find((e) => e.tableName === name);
}

function tableNameOf(entities: Entity[], name: string): string {
  return findEntity(entities, name)?.tableName ?? name;
}
