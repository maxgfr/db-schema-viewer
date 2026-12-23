import { describe, expect, it } from "vitest";
import { Diagram } from "../../src/domain";
import { parseDBMLSchema } from "../../src/dbml/dbml-parser";
import { parseDrizzleSchema } from "../../src/drizzle/drizzle-parser";
import { exportDiagramToDBML } from "../../src/export/dbml-export";
import { parsePrismaSchema } from "../../src/prisma/prisma-parser";
import { parseSQLWithType } from "../../src/sql";
import { exportDiagramToSQL } from "../../src/sql-export";

const sql = `
  CREATE TYPE order_status AS ENUM ('new', 'it''s paid', 'a, (b)');
  CREATE TYPE public."UserRole" AS ENUM ('admin', 'user');
  CREATE TABLE orders (
    id integer PRIMARY KEY,
    status order_status NOT NULL DEFAULT 'new',
    history ORDER_STATUS[],
    role public."UserRole" DEFAULT 'user'::public."UserRole"
  );
`;
const read = (source: string) => parseSQLWithType(source, "postgresql");
const typesOf = (diagram: Diagram) => diagram.tables[0]!.fields.map((f) => f.type);
/** Without the header, whose date changes. */
const exported = (diagram: Diagram, db: Parameters<typeof exportDiagramToSQL>[1]) => exportDiagramToSQL(diagram, db).split("\n").slice(4).join("\n");

describe("enum types", () => {
  it("keeps their values, and the name that each column gives", () => {
    const diagram = read(sql);
    expect(diagram.enums).toEqual([
      { name: "order_status", values: ["new", "it's paid", "a, (b)"] },
      { schema: "public", name: "UserRole", values: ["admin", "user"] },
    ]);
    expect(typesOf(diagram).slice(1)).toEqual(["order_status", "ORDER_STATUS[]", `public."UserRole"`]);
    expect(diagram.tables[0]!.fields[3]!.default).toBe(`'user'::public."UserRole"`);
  });

  it("creates them before the tables in PostgreSQL", () => {
    const out = exported(read(sql), "postgresql");
    expect(out.startsWith(`CREATE TYPE "order_status" AS ENUM ('new', 'it''s paid', 'a, (b)');\nCREATE TYPE "public"."UserRole" AS ENUM ('admin', 'user');\n\nCREATE TABLE "orders" (`)).toBe(true);
    expect(out).toContain(`"status" "order_status" NOT NULL DEFAULT 'new'`);
    expect(out).toContain(`"history" "order_status"[]`);
    expect(out).toContain(`"role" "public"."UserRole" DEFAULT 'user'::public."UserRole"`);
    // Read back, it is the same schema
    expect(read(out).enums).toEqual(read(sql).enums);
  });

  it("writes their values in the databases that have no such type", () => {
    const diagram = read(sql);
    expect(exported(diagram, "mysql")).toContain("`status` ENUM('new','it''s paid','a, (b)') NOT NULL DEFAULT 'new'");
    expect(exported(diagram, "mysql")).toContain("`role` ENUM('admin','user') DEFAULT 'user'");
    expect(exported(diagram, "sqlite")).toContain(`"status" TEXT NOT NULL DEFAULT 'new' CHECK ("status" IN ('new', 'it''s paid', 'a, (b)'))`);
    expect(exported(diagram, "snowflake")).toContain("role TEXT DEFAULT 'user'");
    for (const db of ["mysql", "sqlite", "snowflake"] as const) expect(exported(diagram, db)).not.toMatch(/CREATE TYPE|order_status/i);
  });

  it("follows the changes of a migration", () => {
    const { enums } = read(`
      DO $$ BEGIN CREATE TYPE "public"."status" AS ENUM('b', 'd'); EXCEPTION WHEN duplicate_object THEN null; END $$;
      ALTER TYPE status ADD VALUE 'a' BEFORE 'b';
      ALTER TYPE status ADD VALUE IF NOT EXISTS 'c' AFTER 'b';
      ALTER TYPE status ADD VALUE IF NOT EXISTS 'c';
      ALTER TYPE status RENAME VALUE 'd' TO 'e';
      CREATE TYPE "Role_new" AS ENUM ('X');
      CREATE TYPE "Role" AS ENUM ('X', 'Y');
      ALTER TYPE "Role" RENAME TO "Role_old";
      ALTER TYPE "Role_new" RENAME TO "Role";
      DROP TYPE "Role_old";
    `);
    expect(enums).toEqual([{ schema: "public", name: "status", values: ["a", "b", "c", "e"] }, { name: "Role", values: ["X"] }]);
  });

  it("reads those of Prisma, with their names in the database", () => {
    const diagram = parsePrismaSchema(`
enum Role {
  USER // the default
  ADMIN @map("admin")

  @@map("role_type")
}
model User {
  id    Int    @id
  role  Role   @default(ADMIN)
  roles Role[]
}`);
    expect(exported(diagram, "postgresql")).toContain(`CREATE TYPE "role_type" AS ENUM ('USER', 'admin');`);
    expect(exported(diagram, "postgresql")).toContain(`"role" "role_type" NOT NULL DEFAULT 'admin',\n  "roles" "role_type"[]`);
    expect(exported(diagram, "mysql")).toContain("`role` ENUM('USER','admin') NOT NULL DEFAULT 'admin'");
  });

  it("reads those of Drizzle", () => {
    const diagram = parseDrizzleSchema(`
import { pgTable, pgEnum, integer } from "drizzle-orm/pg-core";
export const orderStatus = pgEnum("order_status", ["new", 'paid']);
export const orders = pgTable("orders", {
  id: integer("id").primaryKey(),
  status: orderStatus("status").notNull().default("new"),
  history: orderStatus("history").array(),
});`);
    expect(exported(diagram, "postgresql")).toContain(`CREATE TYPE "order_status" AS ENUM ('new', 'paid');`);
    expect(exported(diagram, "postgresql")).toContain(`"status" "order_status" NOT NULL DEFAULT 'new',\n  "history" "order_status"[]`);
  });

  it("writes them in DBML, and reads them back", () => {
    const dbml = exportDiagramToDBML(read(sql));
    expect(dbml).toContain(`Enum order_status {\n  new\n  "it's paid"\n  "a, (b)"\n}`);
    expect(dbml).toContain("Enum public.UserRole {");
    expect(dbml).toContain("  role public.UserRole [default: 'user']");
    const back = parseDBMLSchema(dbml);
    expect(back.enums).toEqual(read(sql).enums);
    expect(exported(back, "postgresql")).toContain(`"role" "public"."UserRole" DEFAULT 'user'`);
  });

  it("opens a schema saved before they were kept as it was", () => {
    const { enums, ...saved } = read(sql);
    expect(enums).toHaveLength(2);
    const opened = Diagram.parse(JSON.parse(JSON.stringify(saved)));
    expect(opened).toEqual(JSON.parse(JSON.stringify(saved)));
    expect(exported(opened, "postgresql")).toContain(`"status" order_status NOT NULL DEFAULT 'new'`);
    expect(exportDiagramToDBML(opened)).toContain("  status order_status [not null, default: 'new']");
  });
});
