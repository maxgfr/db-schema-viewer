import { describe, expect, it } from "vitest";
import { exportDiagramToDrizzle } from "../../src/export/drizzle-export";
import { exportDiagramToPrisma } from "../../src/export/prisma-export";
import { exportDiagramToSQL } from "../../src/sql-export";
import { parsePrismaSchema } from "../../src/prisma/prisma-parser";
import { parseSQLWithType } from "../../src/sql";

it("writes the text of a default that has a cast in Prisma and Drizzle", () => {
  const diagram = parseSQLWithType(`CREATE TABLE t (a varchar(9) DEFAULT 'x "y"'::character varying, b text DEFAULT 'it''s'::text);`, "postgresql");
  expect(exportDiagramToPrisma(diagram)).toContain(String.raw`@default("x \"y\"")`);
  expect(exportDiagramToPrisma(diagram)).toContain(`@default("it's")`);
  expect(exportDiagramToDrizzle(diagram)).toContain(`.default("it's")`);
});

describe("defaults that are not a text", () => {
  const mysql = parseSQLWithType(`CREATE TABLE t (
    id INT NOT NULL AUTO_INCREMENT, name VARCHAR(20) DEFAULT NULL, size INT DEFAULT NULL, code VARCHAR(9) DEFAULT '0',
    note VARCHAR(9) DEFAULT 'it''s', token VARCHAR(36) DEFAULT (uuid()),
    updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY (id));`, "mysql");
  const postgres = parseSQLWithType(`CREATE TABLE t (
    id int4 NOT NULL DEFAULT nextval('t_id_seq'::regclass), born date DEFAULT CURRENT_DATE,
    ends timestamp DEFAULT (now() + interval '1 day'), quote text DEFAULT 'a "b"', PRIMARY KEY (id));`, "postgresql");
  const prisma = parsePrismaSchema(`model User {
    id String @id @default(cuid())
    role String @default("USER")
    key String @default(dbgenerated("gen_random_bytes(8)"))
  }`);
  const line = (code: string, name: string) => code.split("\n").find((l) => l.trim().startsWith(name))!.trim();

  it("writes them in Prisma as what they are", () => {
    const [m, p, s] = [mysql, postgres, prisma].map(exportDiagramToPrisma) as [string, string, string];
    expect(line(m, "name ")).toBe("name String? @db.VarChar(20)");
    expect(line(m, "size ")).toBe("size Int?");
    expect(line(m, "code ")).toBe('code String? @default("0") @db.VarChar(9)');
    expect(line(m, "note ")).toBe(`note String? @default("it's") @db.VarChar(9)`);
    expect(line(m, "token ")).toBe('token String? @default(dbgenerated("(uuid())")) @db.VarChar(36)');
    expect(line(m, "updated ")).toBe("updated DateTime? @default(now())");
    expect(line(p, "id ")).toBe("id Int @id @default(autoincrement())");
    expect(line(p, "born ")).toBe('born DateTime? @default(dbgenerated("CURRENT_DATE")) @db.Date');
    expect(line(p, "ends ")).toBe(`ends DateTime? @default(dbgenerated("(now() + INTERVAL '1 day')"))`);
    expect(line(p, "quote ")).toBe(String.raw`quote String? @default("a \"b\"")`);
    expect(line(s, "id ")).toBe("id String @id @default(cuid())");
    expect(line(s, "role ")).toBe('role String @default("USER")');
    expect(line(s, "key ")).toBe('key String @default(dbgenerated("gen_random_bytes(8)"))');
  });

  it("writes them in Drizzle as what they are", () => {
    const [m, p, s] = [mysql, postgres, prisma].map(exportDiagramToDrizzle) as [string, string, string];
    expect(line(m, "name:")).toBe('name: varchar("name", { length: 20 }),');
    expect(line(m, "size:")).toBe('size: int("size"),');
    expect(line(m, "code:")).toBe('code: varchar("code", { length: 9 }).default("0"),');
    expect(line(m, "note:")).toBe(`note: varchar("note", { length: 9 }).default("it's"),`);
    expect(line(m, "updated:")).toBe('updated: timestamp("updated").default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),');
    expect(line(p, "id:")).toBe('id: serial("id").primaryKey(),');
    expect(line(p, "born:")).toBe('born: date("born").default(sql`CURRENT_DATE`),');
    expect(line(p, "quote:")).toBe(String.raw`quote: text("quote").default("a \"b\""),`);
    expect(line(s, "id:")).toBe('id: varchar("id").primaryKey(),');
    expect(line(s, "role:")).toBe('role: varchar("role").notNull().default("USER"),');
    expect(line(s, "key:")).toBe('key: varchar("key").notNull().default(sql`gen_random_bytes(8)`),');
  });
});

it("writes the SQL that a Prisma schema gives as a default", () => {
  const diagram = parsePrismaSchema(`datasource db {
  provider = "postgresql"
}
model User {
  id String @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  code String @default(dbgenerated("encode(x, 'hex')"))
}`);
  const sql = exportDiagramToSQL(diagram, "postgresql");
  expect(sql).toContain('"id" UUID NOT NULL DEFAULT gen_random_uuid()');
  expect(sql).toContain("DEFAULT encode(x, 'hex')");
});
