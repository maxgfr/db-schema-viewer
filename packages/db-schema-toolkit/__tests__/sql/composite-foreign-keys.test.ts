import { describe, expect, it } from "vitest";
import { parseDBMLSchema } from "../../src/dbml/dbml-parser";
import { Diagram } from "../../src/domain";
import { parseDrizzleSchema } from "../../src/drizzle/drizzle-parser";
import { exportDiagramToDBML } from "../../src/export/dbml-export";
import { exportDiagramToDrizzle } from "../../src/export/drizzle-export";
import { exportDiagramToPrisma } from "../../src/export/prisma-export";
import { parsePrismaSchema } from "../../src/prisma/prisma-parser";
import { decodeState, encodeState } from "../../src/sharing/encode-state";
import { parseSQLWithType } from "../../src/sql";
import { exportDiagramToSQL } from "../../src/sql-export";

// `tenant_id` is in three foreign keys: one of its own, and two on several columns with other actions
const sql = `
  CREATE TABLE tenants (id integer PRIMARY KEY);
  CREATE TABLE users (tenant_id integer NOT NULL, id integer NOT NULL, PRIMARY KEY (tenant_id, id));
  CREATE TABLE projects (tenant_id integer NOT NULL, id integer NOT NULL, PRIMARY KEY (tenant_id, id));
  CREATE TABLE tasks (
    id integer PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
    user_id integer,
    project_id integer NOT NULL,
    FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE ON UPDATE CASCADE
  );
  ALTER TABLE tasks ADD CONSTRAINT tasks_user FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id);
`;
const read = (source: string) => parseSQLWithType(source, "postgresql");
type Database = Parameters<typeof exportDiagramToSQL>[1];
const keysIn = (diagram: Diagram, db: Database) => exportDiagramToSQL(diagram, db).split("\n").filter((line) => line.includes("FOREIGN KEY"));

const KEYS = [
  `ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_tenant_id" FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id") ON DELETE RESTRICT;`,
  `ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_tenant_id_project_id" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects" ("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;`,
  `ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_tenant_id_user_id" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users" ("tenant_id", "id");`,
];

describe("foreign keys on several columns", () => {
  it("are one constraint in SQL, declared with the table or after it", () => {
    const diagram = read(sql);
    expect(diagram.relationships).toHaveLength(5);
    expect(keysIn(diagram, "postgresql")).toEqual(KEYS);
    // Read back, it is the same schema
    expect(keysIn(read(exportDiagramToSQL(diagram, "postgresql")), "postgresql")).toEqual(KEYS);
    expect(keysIn(diagram, "mysql")).toEqual(KEYS.map((key) => key.replace(/"/g, "`")));
    expect(keysIn(diagram, "sqlite").map((line) => line.trim().replace(/,$/, ""))).toEqual(KEYS.map((key) => key.replace(/.*(?=FOREIGN KEY)|;/g, "")));
  });

  it("are read by the other SQL reader", () => {
    const diagram = parseSQLWithType(sql.replace(/integer/g, "INT64"), "bigquery");
    expect(keysIn(diagram, "postgresql")).toEqual(KEYS);
  });

  it("are one Ref in DBML", () => {
    const dbml = exportDiagramToDBML(read(sql));
    expect(dbml.match(/^Ref.*/gm)).toEqual([
      "Ref: tasks.tenant_id > tenants.id [delete: restrict]",
      "Ref: tasks.(tenant_id, project_id) > projects.(tenant_id, id) [delete: cascade, update: cascade]",
      "Ref: tasks.(tenant_id, user_id) > users.(tenant_id, id)",
    ]);
    expect(keysIn(parseDBMLSchema(dbml), "postgresql")).toEqual(KEYS);
  });

  it("are one relation in Prisma", () => {
    const prisma = exportDiagramToPrisma(read(sql));
    expect(prisma.match(/^.*@relation.*fields.*$/gm)).toEqual([
      "  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)",
      "  project Project @relation(fields: [tenantId, projectId], references: [tenantId, id], onDelete: Cascade, onUpdate: Cascade)",
      // Optional as soon as one of its columns is
      "  user User? @relation(fields: [tenantId, userId], references: [tenantId, id])",
    ]);
    expect(prisma.match(/^ {2}tasks Task\[\]$/gm)).toHaveLength(3);
    // The Prisma reader also takes the other `tenantId` for keys, by their name
    expect(keysIn(parsePrismaSchema(prisma), "postgresql").filter((key) => key.includes(`TABLE "tasks"`))).toEqual(KEYS);
  });

  it("are declared after the columns in Drizzle", () => {
    const drizzle = exportDiagramToDrizzle(read(sql));
    expect(drizzle).toContain(`import { foreignKey, integer, pgTable, primaryKey } from "drizzle-orm/pg-core";`);
    expect(drizzle).toContain(`  tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "restrict" }),`);
    expect(drizzle).toContain(`  userId: integer("user_id"),`);
    expect(drizzle).toContain([
      `  foreignKey({ columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete("cascade").onUpdate("cascade"),`,
      `  foreignKey({ columns: [table.tenantId, table.userId], foreignColumns: [users.tenantId, users.id] }),`,
    ].join("\n"));
    expect(keysIn(parseDrizzleSchema(drizzle), "postgresql")).toEqual(KEYS);
  });

  it("can refer to the table that has them", () => {
    const diagram = read(`CREATE TABLE nodes (tree integer, id integer, parent integer, PRIMARY KEY (tree, id),
      FOREIGN KEY (tree, parent) REFERENCES nodes (tree, id) ON DELETE CASCADE);`);
    const key = `ALTER TABLE "nodes" ADD CONSTRAINT "fk_nodes_tree_parent" FOREIGN KEY ("tree", "parent") REFERENCES "nodes" ("tree", "id") ON DELETE CASCADE;`;
    expect(keysIn(diagram, "postgresql")).toEqual([key]);
    const drizzle = exportDiagramToDrizzle(diagram);
    expect(drizzle).toContain("foreignColumns: [table.tree, table.id]");
    expect(keysIn(parseDrizzleSchema(drizzle), "postgresql")).toEqual([key]);
  });

  it("have a name each, that is not too long", () => {
    const long = "a_column_with_quite_a_long_name";
    const diagram = read(`
      CREATE TABLE a (x integer, y integer, UNIQUE (x, y)); CREATE TABLE b (x integer, y integer, UNIQUE (x, y));
      CREATE TABLE c (${long}_1 integer, ${long}_2 integer,
        FOREIGN KEY (${long}_1, ${long}_2) REFERENCES a (x, y), FOREIGN KEY (${long}_1, ${long}_2) REFERENCES b (x, y));`);
    const names = keysIn(diagram, "mysql").map((line) => /CONSTRAINT `(\w+)`/.exec(line)![1]!);
    expect(new Set(names).size).toBe(2);
    for (const name of names) expect(name.length).toBeLessThan(64);
  });

  it("are still there in a shared link", () => {
    expect(keysIn(decodeState(encodeState(read(sql)))!, "postgresql")).toEqual(KEYS);
  });

  it("leave what was saved before as it was", () => {
    const diagram = read(sql.replace(/^.*REFERENCES tenants.*$/m, "tenant_id integer NOT NULL,"));
    // As it was saved: a relationship for each pair, and nothing that ties them
    const saved = JSON.parse(JSON.stringify({ ...diagram, relationships: diagram.relationships.map(({ foreignKey: _, ...rel }) => rel) }));
    const opened = Diagram.parse(saved);
    expect(opened).toEqual(saved);
    expect(keysIn(opened, "postgresql")).toEqual([
      `ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_tenant_id" FOREIGN KEY ("tenant_id") REFERENCES "projects" ("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;`,
      `ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_user_id" FOREIGN KEY ("user_id") REFERENCES "users" ("id");`,
      `ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_project_id" FOREIGN KEY ("project_id") REFERENCES "projects" ("id") ON DELETE CASCADE ON UPDATE CASCADE;`,
    ]);
    expect(exportDiagramToDBML(opened)).toContain("Ref: tasks.project_id > projects.id [delete: cascade, update: cascade]");
  });
});
