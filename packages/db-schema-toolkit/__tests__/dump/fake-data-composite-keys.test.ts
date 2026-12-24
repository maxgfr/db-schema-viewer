import { describe, expect, it } from "vitest";
import type { Diagram } from "../../src/domain";
import { generateFakeData, type GenerateFakeDataOptions } from "../../src/dump/fake-data-generator";
import { parseSQLWithType } from "../../src/sql";
import { parseTypeORMSchema } from "../../src/typeorm/typeorm-parser";

type Data = ReturnType<typeof generateFakeData>;
const read = (sql: string) => parseSQLWithType(sql, "postgresql");
const generate = (diagram: Diagram, options?: GenerateFakeDataOptions) => generateFakeData(diagram.tables, diagram.relationships, options);
const rowsOf = (data: Data, table: string) => data.find((t) => t.name === table)!.rows;
const valuesOf = (data: Data, table: string, columns: string[]) => rowsOf(data, table).map((row) => columns.map((c) => row[c]));

/** As a database checks them: a key with a null refers to nothing. */
function expectReferences(data: Data, table: string, columns: string[], target: string, targetColumns: string[]) {
  const existing = new Set(valuesOf(data, target, targetColumns).map((v) => JSON.stringify(v)));
  const referred = valuesOf(data, table, columns).filter((v) => !v.includes(null));
  expect(referred.filter((v) => !existing.has(JSON.stringify(v)))).toEqual([]);
  return referred.length;
}

function expectUnique(data: Data, table: string, columns: string[]) {
  const values = valuesOf(data, table, columns).map((v) => JSON.stringify(v));
  expect(new Set(values).size).toBe(values.length);
}

describe("fake data for keys on several columns", () => {
  const tenants = `
    CREATE TABLE tenants (id integer PRIMARY KEY);
    CREATE TABLE users (tenant_id integer NOT NULL REFERENCES tenants (id), id integer NOT NULL, PRIMARY KEY (tenant_id, id));
    CREATE TABLE projects (tenant_id integer NOT NULL REFERENCES tenants (id), id integer NOT NULL, PRIMARY KEY (tenant_id, id));`;

  it("points to pairs that exist, also when two keys share a column", () => {
    const data = generate(read(`${tenants}
      CREATE TABLE tasks (
        id integer PRIMARY KEY,
        tenant_id integer NOT NULL REFERENCES tenants (id),
        user_id integer,
        project_id integer NOT NULL,
        FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
        FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id)
      );`));
    expect(rowsOf(data, "tasks")).toHaveLength(30);
    expectReferences(data, "tasks", ["tenant_id"], "tenants", ["id"]);
    expect(expectReferences(data, "tasks", ["tenant_id", "user_id"], "users", ["tenant_id", "id"])).toBeGreaterThan(10);
    expect(expectReferences(data, "tasks", ["tenant_id", "project_id"], "projects", ["tenant_id", "id"])).toBe(30);
  });

  it("finds the pairs among many rows", () => {
    const data = generate(read(`${tenants}
      CREATE TABLE tasks (tenant_id integer, user_id integer, project_id integer, PRIMARY KEY (tenant_id, user_id, project_id),
        FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id), FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id));`), { rowCount: 2000 });
    expect(rowsOf(data, "tasks").length).toBeGreaterThan(1500);
    expectUnique(data, "tasks", ["tenant_id", "user_id", "project_id"]);
    expectReferences(data, "tasks", ["tenant_id", "project_id"], "projects", ["tenant_id", "id"]);
  });

  it("does not repeat a primary key made of references", () => {
    const diagram = read(`
      CREATE TABLE a (id integer PRIMARY KEY); CREATE TABLE b (id uuid PRIMARY KEY);
      CREATE TABLE a_b (a_id integer REFERENCES a (id), b_id uuid REFERENCES b (id), PRIMARY KEY (a_id, b_id));
      CREATE TABLE extra (a_id integer, b_id uuid, note text, PRIMARY KEY (a_id, b_id), FOREIGN KEY (a_id, b_id) REFERENCES a_b (a_id, b_id));`);
    for (let seed = 0; seed < 20; seed++) {
      const data = generate(diagram, { rowCount: 12, seed });
      expect(data.map((t) => t.rows.length)).toEqual([12, 12, 12, 12]);
      expectUnique(data, "a_b", ["a_id", "b_id"]);
      expectReferences(data, "a_b", ["b_id"], "b", ["id"]);
      expectUnique(data, "extra", ["a_id", "b_id"]);
      expectReferences(data, "extra", ["a_id", "b_id"], "a_b", ["a_id", "b_id"]);
    }
  });

  it("stops when no other row can satisfy the keys", () => {
    // Both columns of `twins` are the same reference: there are as many rows as in `a`, and not their square
    const data = generate(read(`
      CREATE TABLE a (id integer PRIMARY KEY);
      CREATE TABLE pairs (x integer REFERENCES a (id), y integer REFERENCES a (id), PRIMARY KEY (x, y));
      CREATE TABLE twins (x integer, y integer, PRIMARY KEY (x), FOREIGN KEY (x, y) REFERENCES pairs (x, y));
      CREATE TABLE more (x integer PRIMARY KEY REFERENCES twins (x));`), { rowCount: 10 });
    const distinct = new Set(rowsOf(data, "pairs").map((row) => row.x)).size;
    expect(distinct).toBeLessThan(10);
    expect(rowsOf(data, "twins")).toHaveLength(distinct);
    expectUnique(data, "twins", ["x"]);
    expect(rowsOf(data, "more")).toHaveLength(distinct);
    expectUnique(data, "more", ["x"]);
  });

  it("refers to rows of the same table, with a parent in the same tree", () => {
    for (const parent of ["parent integer", "parent integer NOT NULL"]) {
      const data = generate(read(`${tenants}
        CREATE TABLE nodes (tenant_id integer REFERENCES tenants (id), id integer, ${parent}, PRIMARY KEY (tenant_id, id),
          FOREIGN KEY (tenant_id, parent) REFERENCES nodes (tenant_id, id));`), { rowCount: 60 });
      expect(rowsOf(data, "nodes")).toHaveLength(60);
      expectUnique(data, "nodes", ["tenant_id", "id"]);
      expect(new Set(rowsOf(data, "nodes").map((row) => row.tenant_id)).size).toBeGreaterThan(5);
      expect(expectReferences(data, "nodes", ["tenant_id", "parent"], "nodes", ["tenant_id", "id"])).toBeGreaterThan(5);
    }
  });

  it("works from ORM code", () => {
    const data = generate(parseTypeORMSchema(`
      @Entity("lines") export class Line { @PrimaryColumn("uuid") order: string; @PrimaryColumn() no: number; }
      @Entity("shipments") export class Shipment { @PrimaryGeneratedColumn() id: number; @ManyToOne(() => Line) line: Line; }`));
    expect(expectReferences(data, "shipments", ["lineOrder", "lineNo"], "lines", ["order", "no"])).toBeGreaterThan(20);
  });
});
