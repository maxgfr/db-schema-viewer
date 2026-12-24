import { describe, it, expect } from "vitest";
import { INCOMPLETE_DUMP, parseSQLDump } from "../../src/dump/dump-parser";

describe("parseSQLDump edge cases", () => {
  it("handles Unicode characters in values (Japanese, emojis)", () => {
    const sql = `INSERT INTO messages (id, content, author) VALUES (1, '\u3053\u3093\u306b\u3061\u306f\u4e16\u754c', '\u592a\u90ce'), (2, 'Hello \ud83d\udc4b\ud83c\udf0d', 'Alice');`;
    const tables = parseSQLDump(sql);

    expect(tables).toHaveLength(1);
    expect(tables[0]!.rows).toHaveLength(2);
    expect(tables[0]!.rows[0]!.content).toBe("\u3053\u3093\u306b\u3061\u306f\u4e16\u754c");
    expect(tables[0]!.rows[0]!.author).toBe("\u592a\u90ce");
    expect(tables[0]!.rows[1]!.content).toBe("Hello \ud83d\udc4b\ud83c\udf0d");
  });

  it("handles NULL values mixed with other values", () => {
    const sql = `INSERT INTO users (id, name, email, phone) VALUES (1, 'Alice', 'alice@test.com', NULL), (2, NULL, NULL, '555-1234'), (3, 'Charlie', NULL, NULL);`;
    const tables = parseSQLDump(sql);

    expect(tables).toHaveLength(1);
    const rows = tables[0]!.rows;
    expect(rows).toHaveLength(3);

    expect(rows[0]!.name).toBe("Alice");
    expect(rows[0]!.phone).toBeNull();

    expect(rows[1]!.name).toBeNull();
    expect(rows[1]!.email).toBeNull();
    expect(rows[1]!.phone).toBe("555-1234");

    expect(rows[2]!.email).toBeNull();
    expect(rows[2]!.phone).toBeNull();
  });

  it("handles values with escaped quotes (SQL-style doubled single quotes)", () => {
    const sql = `INSERT INTO notes (id, text) VALUES (1, 'it\\'s a test'), (2, 'she said \\'hello\\'');`;
    const tables = parseSQLDump(sql);

    expect(tables).toHaveLength(1);
    expect(tables[0]!.rows).toHaveLength(2);
    expect(tables[0]!.rows[0]!.text).toBe("it's a test");
    expect(tables[0]!.rows[1]!.text).toBe("she said 'hello'");
  });

  it("handles multi-line INSERT statements", () => {
    const sql = `INSERT INTO products (id, name, price) VALUES
  (1, 'Widget', 9.99),
  (2, 'Gadget', 19.99),
  (3, 'Doohickey', 4.50);`;
    const tables = parseSQLDump(sql);

    expect(tables).toHaveLength(1);
    expect(tables[0]!.name).toBe("products");
    expect(tables[0]!.rows).toHaveLength(3);
    expect(tables[0]!.rows[0]!.name).toBe("Widget");
    expect(tables[0]!.rows[0]!.price).toBe(9.99);
    expect(tables[0]!.rows[2]!.name).toBe("Doohickey");
    expect(tables[0]!.rows[2]!.price).toBe(4.5);
  });

  it("does not crash on empty INSERT with no rows", () => {
    // Edge case: VALUES keyword present but no actual value tuples
    const sql = `INSERT INTO t (a) VALUES;`;
    // Should not throw
    expect(() => parseSQLDump(sql)).not.toThrow();
    const tables = parseSQLDump(sql);
    // Either returns empty array or a table with no rows
    if (tables.length > 0) {
      expect(tables[0]!.rows).toHaveLength(0);
    }
  });
});

describe("a dump that was cut", () => {
  const whole = `CREATE TABLE t (id INT, name TEXT);\nINSERT INTO t (id, name) VALUES (1, 'a;('), (2, 'it''s');`;
  const cut = (end: string) => whole.slice(0, whole.indexOf(end) + end.length);

  it.each([
    "INSERT INTO t(id) VALUES(1),(2",
    "INSERT INTO t(id) VALUES(1),(2;",
    ...["CREATE TABLE t (id", "INSERT", "INTO", "INTO t", "(id, name", "(id, name)", ") VAL", "VALUES", "VALUES (", "(1, 'a", "'a;('),", "'it''s"].map(cut),
    "INSERT INTO t VALUES (1); /* the en",
    "INSERT INTO t VALUES (1); CREATE FUNCTION f() AS $$ BEGIN",
    "INSERT INTO t VALUES (1);\nCOPY u (id) FROM stdin;\n1\n2",
  ])("is refused as a whole: %s", (sql) => {
    expect(() => parseSQLDump(sql)).toThrow(INCOMPLETE_DUMP);
  });

  it("is not one whose last semicolon is missing", () => {
    expect(parseSQLDump(whole.slice(0, -1))[0]!.rows).toHaveLength(2);
    expect(parseSQLDump(`${whole}\n-- done`)[0]!.rows).toHaveLength(2);
  });

  it("is not one with other kinds of INSERT, or an apostrophe in a comment of MySQL", () => {
    const sql = "# It's a dump\nINSERT INTO a SELECT * FROM b; INSERT INTO a DEFAULT VALUES; INSERT INTO t VALUES (1);\n# don't stop";
    expect(parseSQLDump(sql).map((table) => [table.name, table.rows.length])).toEqual([["t", 1]]);
  });

  it("is not one of pg_dump with a backslash at the end of a text", () => {
    const sql = `SET standard_conforming_strings = on;\nINSERT INTO t VALUES ('C:\\');\nINSERT INTO t VALUES ('it''s');`;
    expect(parseSQLDump(sql)[0]!.rows).toEqual([{ col_1: "C:\\" }, { col_1: "it's" }]);
  });
});

describe("parseSQLDump keeps all that a dump has", () => {
  it("keeps apart the tables of the same name in two schemas", () => {
    const tables = parseSQLDump(`
      CREATE TABLE auth.users (id uuid, email text);
      CREATE TABLE public.users (id int, name text);
      CREATE TABLE public.posts (id int);
      INSERT INTO auth.users VALUES ('a', 'a@b.c');
      INSERT INTO public.users VALUES (1, 'Ann');
      INSERT INTO public.posts VALUES (7);
      INSERT INTO "v1.log" VALUES (8);
    `);
    expect(tables).toEqual([
      { name: "auth.users", columns: ["id", "email"], rows: [{ id: "a", email: "a@b.c" }] },
      { name: "public.users", columns: ["id", "name"], rows: [{ id: 1, name: "Ann" }] },
      { name: "posts", columns: ["id"], rows: [{ id: 7 }] },
      { name: "v1.log", columns: ["col_1"], rows: [{ col_1: 8 }] },
    ]);
  });
  it("shows a column that only a later INSERT names", () => {
    const [table] = parseSQLDump("INSERT INTO t (a) VALUES (1); INSERT INTO t (a, b) VALUES (2, 'x');");
    expect(table).toEqual({ name: "t", columns: ["a", "b"], rows: [{ a: 1, b: null }, { a: 2, b: "x" }] });
  });
  it("keeps binary values written in hexadecimal as they are", () => {
    const [table] = parseSQLDump("INSERT INTO t (id, data) VALUES (1, 0x1A2B3C4D5E6F708192A3B4C5D6E7F809);");
    expect(table!.rows[0]!.data).toBe("0x1A2B3C4D5E6F708192A3B4C5D6E7F809");
  });
  it("reads the row after an empty # comment", () => {
    const [table] = parseSQLDump("#\n# Dump of table t\n#\nINSERT INTO t (id) VALUES (1);\nINSERT INTO t (id) VALUES (2);");
    expect(table!.rows).toEqual([{ id: 1 }, { id: 2 }]);
  });
});
