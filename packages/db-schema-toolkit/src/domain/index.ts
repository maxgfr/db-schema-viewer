import { z } from "zod";

export const DatabaseType = z.enum([
  "postgresql",
  "mysql",
  "mariadb",
  "sqlite",
  "supabase",
  "cockroachdb",
  "clickhouse",
  "bigquery",
  "snowflake",
  "generic",
]);
export type DatabaseType = z.infer<typeof DatabaseType>;

export const DATABASE_TYPE_LABELS: Record<DatabaseType, string> = {
  postgresql: "PostgreSQL",
  mysql: "MySQL",
  mariadb: "MariaDB",
  sqlite: "SQLite",
  supabase: "Supabase",
  cockroachdb: "CockroachDB",
  clickhouse: "ClickHouse",
  bigquery: "BigQuery",
  snowflake: "Snowflake",
  generic: "Generic SQL",
};

export const Cardinality = z.enum([
  "one-to-one",
  "one-to-many",
  "many-to-many",
]);
export type Cardinality = z.infer<typeof Cardinality>;

/** What a foreign key does when the row it points to is deleted, or its key changes. */
export const ReferentialAction = z.enum(["CASCADE", "SET NULL", "SET DEFAULT", "RESTRICT", "NO ACTION"]);
export type ReferentialAction = z.infer<typeof ReferentialAction>;

export const DBField = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  primaryKey: z.boolean().default(false),
  unique: z.boolean().default(false),
  nullable: z.boolean().default(true),
  default: z.preprocess(
    (val) => (typeof val === "object" && val !== null ? JSON.stringify(val) : val),
    z.string().optional(),
  ),
  comment: z.string().optional(),
  isForeignKey: z.boolean().default(false),
  references: z
    .object({
      table: z.string(),
      field: z.string(),
      /** Absent when the schema states none. */
      onDelete: ReferentialAction.optional(),
      onUpdate: ReferentialAction.optional(),
    })
    .optional(),
});
export type DBField = z.infer<typeof DBField>;

export const DBIndex = z.object({
  id: z.string(),
  name: z.string(),
  columns: z.array(z.string()),
  unique: z.boolean().default(false),
});
export type DBIndex = z.infer<typeof DBIndex>;

/** What each row must satisfy, as the source wrote it, without the parentheses around it. */
export const DBCheck = z.object({
  name: z.string().optional(),
  expression: z.string(),
});
export type DBCheck = z.infer<typeof DBCheck>;

export const DBTable = z.object({
  id: z.string(),
  name: z.string(),
  schema: z.string().optional(),
  fields: z.array(DBField),
  indexes: z.array(DBIndex).default([]),
  /** Those of the columns too. Absent when there is none, and in what was saved before they were kept. */
  checks: z.array(DBCheck).optional(),
  x: z.number().default(0),
  y: z.number().default(0),
  color: z.string().optional(),
  isView: z.boolean().default(false),
  comment: z.string().optional(),
});
export type DBTable = z.infer<typeof DBTable>;

export const DBRelationship = z.object({
  id: z.string(),
  sourceTableId: z.string(),
  sourceFieldId: z.string(),
  targetTableId: z.string(),
  targetFieldId: z.string(),
  cardinality: Cardinality,
  /**
   * The same id on each pair of columns of a foreign key on several, with the actions of that key:
   * a column can be in two keys. Absent for a key on one column, and in what was saved before.
   */
  foreignKey: z
    .object({
      id: z.string(),
      onDelete: ReferentialAction.optional(),
      onUpdate: ReferentialAction.optional(),
    })
    .optional(),
});
export type DBRelationship = z.infer<typeof DBRelationship>;

/** A type that is a list of values, as PostgreSQL makes with CREATE TYPE ... AS ENUM. A column refers to it by its name. */
export const DBEnum = z.object({
  name: z.string(),
  schema: z.string().optional(),
  values: z.array(z.string()),
});
export type DBEnum = z.infer<typeof DBEnum>;

export const Diagram = z.object({
  id: z.string(),
  name: z.string(),
  databaseType: DatabaseType,
  tables: z.array(DBTable),
  relationships: z.array(DBRelationship),
  /** Absent when there is none, and in what was saved before they were kept. */
  enums: z.array(DBEnum).optional(),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
  /** Original schema source code (SQL, Drizzle, Prisma, etc.) — preserved for "View Source". */
  sourceContent: z.string().optional(),
});
export type Diagram = z.infer<typeof Diagram>;
