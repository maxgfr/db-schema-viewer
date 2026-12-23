import { describe, it, expect } from "vitest";
import { exportDiagramToPrisma } from "../../src/export/prisma-export";
import { exportDiagramToDBML } from "../../src/export/dbml-export";
import { parseDBMLSchema } from "../../src/dbml/dbml-parser";
import { exportDiagramToDrizzle } from "../../src/export/drizzle-export";
import { parseDrizzleSchema } from "../../src/drizzle/drizzle-parser";
import { parsePrismaSchema } from "../../src/prisma/prisma-parser";
import { parseSQLWithType } from "../../src/sql/sql-import";
import type { DatabaseType, Diagram } from "../../src/domain";

const SHOP = `
CREATE TABLE customers (id UUID PRIMARY KEY, email VARCHAR(255) NOT NULL, joined TIMESTAMPTZ NOT NULL, born DATE, points SMALLINT, visits BIGINT, weight DOUBLE PRECISION);
CREATE TABLE coupons (id SERIAL PRIMARY KEY, code TEXT);
CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE ON UPDATE NO ACTION,
  coupon_id INTEGER REFERENCES coupons(id) ON DELETE SET NULL,
  total NUMERIC(10,2) NOT NULL DEFAULT 0
);
CREATE INDEX idx_orders_customer ON orders (customer_id, total);
CREATE UNIQUE INDEX uq_orders_pair ON orders (customer_id, coupon_id);
CREATE UNIQUE INDEX uq_coupons_code ON coupons (code);
CREATE INDEX idx_customers_email ON customers (lower(email));
`;

const parse = (sql: string, db: DatabaseType = "postgresql"): Diagram => parseSQLWithType(sql, db);

/** The indexes, whatever the case of the columns. */
const indexesOf = (diagram: Diagram) =>
  diagram.tables.flatMap((t) => t.indexes.map((i) => `${i.unique ? "unique " : ""}${i.columns.join(",").replace(/_/g, "").toLowerCase()}`)).sort();

describe("what a SQL schema states, in Prisma", () => {
  it("keeps an amount exact", () => {
    expect(exportDiagramToPrisma(parse(SHOP))).toContain("total Decimal @default(0) @db.Decimal(10, 2)");
    const sqlite = exportDiagramToPrisma(parse("CREATE TABLE a (id INTEGER PRIMARY KEY, price DECIMAL(10,2));", "sqlite"));
    expect(sqlite).toMatch(/price Decimal\?$/m);
  });

  it("keeps the native types", () => {
    const prisma = exportDiagramToPrisma(parse(SHOP));
    expect(prisma).toContain("id String @id @db.Uuid");
    expect(prisma).toContain('customerId String @map("customer_id") @db.Uuid');
    expect(prisma).toContain("email String @db.VarChar(255)");
    expect(prisma).toContain("joined DateTime @db.Timestamptz");
    expect(prisma).toContain("born DateTime? @db.Date");
    expect(prisma).toContain("points Int? @db.SmallInt");
  });

  it("keeps the actions of the foreign keys", () => {
    const prisma = exportDiagramToPrisma(parse(SHOP));
    expect(prisma).toContain("@relation(fields: [customerId], references: [id], onDelete: Cascade, onUpdate: NoAction)");
    expect(prisma).toContain("@relation(fields: [couponId], references: [id], onDelete: SetNull)");
  });

  it("keeps the native types and the arrays, read back", () => {
    const sql = "CREATE TABLE a (id BIGSERIAL PRIMARY KEY, name VARCHAR(255) NOT NULL, total NUMERIC(10,2), at TIMESTAMPTZ(3), n SMALLINT, tags TEXT[] DEFAULT '{}', marks INTEGER[]);";
    const fields = parsePrismaSchema(exportDiagramToPrisma(parse(sql))).tables[0]!.fields;
    expect(fields.map((f) => f.type)).toEqual(["BIGINT", "VARCHAR(255)", "DECIMAL(10,2)", "TIMESTAMPTZ(3)", "SMALLINT", "VARCHAR[]", "INTEGER[]"]);
    expect(fields.map((f) => f.nullable)).toEqual([false, false, true, true, true, true, true]);
    expect(fields.find((f) => f.name === "tags")!.default).toBe("{}");
  });

  it("reads the native types of MySQL, and the default of a list", () => {
    const read = (field: string) => {
      const { type, default: value } = parsePrismaSchema(`model A {\n  id Int @id\n  ${field}\n}`).tables[0]!.fields[1]!;
      return [type, value];
    };
    expect(read("a Int @db.UnsignedInt")).toEqual(["INT UNSIGNED", undefined]);
    expect(read("a Float @db.DoublePrecision")).toEqual(["DOUBLE PRECISION", undefined]);
    expect(read('a String[] @default(["x", "it\'s"])')).toEqual(["VARCHAR[]", `{"x", "it''s"}`]);
  });

  it("leaves out SET NULL on a required column, which Prisma refuses", () => {
    const sql = "CREATE TABLE a (id INTEGER PRIMARY KEY); CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER NOT NULL REFERENCES a(id) ON DELETE SET NULL);";
    expect(exportDiagramToPrisma(parse(sql))).toContain("@relation(fields: [aId], references: [id])");
  });

  it("keeps the indexes on columns, and reads them back", () => {
    const prisma = exportDiagramToPrisma(parse(SHOP));
    expect(prisma).toContain('@@index([customerId, total], map: "idx_orders_customer")');
    expect(prisma).toContain('@@unique([customerId, couponId], map: "uq_orders_pair")');
    expect(prisma).toContain("code String? @unique");
    expect(prisma).not.toContain("lower(");
    expect(indexesOf(parsePrismaSchema(prisma))).toContain("customerid,total");
  });
});

describe("what a SQL schema states, in Drizzle", () => {
  it("keeps an amount exact, with a text as its default", () => {
    expect(exportDiagramToDrizzle(parse(SHOP))).toContain('decimal("total", { precision: 10, scale: 2 }).notNull().default("0")');
    const mysql = parse("CREATE TABLE a (id INT PRIMARY KEY, price DECIMAL(8,3));", "mysql");
    expect(exportDiagramToDrizzle(mysql)).toContain('decimal("price", { precision: 8, scale: 3 })');
  });

  it("keeps the time zone and the size of a number", () => {
    const drizzle = exportDiagramToDrizzle(parse(SHOP));
    expect(drizzle).toContain('timestamp("joined", { withTimezone: true }).notNull()');
    expect(drizzle).toContain('smallint("points")');
    expect(drizzle).toContain('doublePrecision("weight")');
    // Its mode is required
    expect(drizzle).toContain('bigint("visits", { mode: "number" })');
  });

  it("keeps the actions of the foreign keys, and reads them back", () => {
    const drizzle = exportDiagramToDrizzle(parse(SHOP));
    expect(drizzle).toContain('.references(() => customers.id, { onDelete: "cascade", onUpdate: "no action" })');
    expect(drizzle).toContain('.references(() => coupons.id, { onDelete: "set null" })');
    const orders = parseDrizzleSchema(drizzle).tables.find((t) => t.name === "orders");
    expect(orders?.fields.flatMap((f) => (f.references?.onDelete ? [f.references.onDelete] : []))).toEqual(["CASCADE", "SET NULL"]);
  });

  it("keeps the indexes on columns, and reads them back", () => {
    const source = parse(SHOP);
    const drizzle = exportDiagramToDrizzle(source);
    expect(drizzle).toContain('index("idx_orders_customer").on(table.customerId, table.total)');
    expect(drizzle).toContain('uniqueIndex("uq_orders_pair").on(table.customerId, table.couponId)');
    expect(drizzle).toMatch(/import \{[^}]*\bindex\b[^}]*\buniqueIndex\b[^}]*\} from "drizzle-orm\/pg-core"/);
    // One unique column is unique once
    expect(drizzle).toContain('code: text("code"),');
    expect(indexesOf(parseDrizzleSchema(drizzle))).toEqual(["customerid,total", "unique code", "unique customerid,couponid"]);
  });
});

describe("a schema exported to DBML", () => {
  it("keeps the actions of the foreign keys, and reads them back", () => {
    const dbml = exportDiagramToDBML(parse(SHOP));
    expect(dbml).toContain("Ref: orders.customer_id > customers.id [delete: cascade, update: no action]");
    expect(dbml).toContain("Ref: orders.coupon_id > coupons.id [delete: set null]");
    const references = parseDBMLSchema(dbml).tables.flatMap((t) => t.fields.flatMap((f) => f.references ?? []));
    expect(references.map(({ onDelete, onUpdate }) => [onDelete, onUpdate])).toEqual([["CASCADE", "NO ACTION"], ["SET NULL", undefined]]);
  });
});
