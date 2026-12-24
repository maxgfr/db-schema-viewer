import { describe, it, expect } from "vitest";
import { diffSchemas } from "../../src/analysis/schema-diff";
import type { DatabaseType } from "../../src/domain";
import { decodeState, encodeState } from "../../src/sharing/encode-state";
import { exportDiagramToSQL } from "../../src/sql-export";
import { parseSQLWithType } from "../../src/sql/sql-import";

function checksOf(sql: string, type: DatabaseType = "postgresql") {
  return parseSQLWithType(sql, type).tables.map((table) => table.checks);
}

/** The lines of the export that speak of a check. */
function exported(sql: string, from: DatabaseType, to: DatabaseType = from) {
  return exportDiagramToSQL(parseSQLWithType(sql, from), to).split("\n").filter((line) => line.includes("CHECK (")).map((line) => line.trim().replace(/,$/, ""));
}

const PRODUCTS = `
CREATE TABLE products (
  id INT PRIMARY KEY CHECK (id > 0),
  price NUMERIC(10,2) NOT NULL CONSTRAINT positive_price CHECK (price > 0) DEFAULT 1,
  label TEXT CHECK (label <> ')' AND label <> 'it''s, (x'),
  discount INT,
  CONSTRAINT "Fair discount" CHECK ((discount >= 0) AND ((discount < price) OR (price IS NULL))),
  CHECK (length(label) > 2),
  UNIQUE (label, price)
);`;

const PRODUCT_CHECKS = [
  { expression: "id > 0" },
  { name: "positive_price", expression: "price > 0" },
  { expression: "label <> ')' AND label <> 'it''s, (x'" },
  { name: "Fair discount", expression: "(discount >= 0) AND ((discount < price) OR (price IS NULL))" },
  { expression: "length(label) > 2" },
];

describe("CHECK constraints read from SQL", () => {
  it.each(["postgresql", "supabase", "mysql", "mariadb", "sqlite", "generic", "clickhouse"] as const)("are kept from columns and tables (%s)", (type) => {
    const unread: string[] = [];
    const [table] = parseSQLWithType(PRODUCTS, type, undefined, (stmt) => unread.push(stmt)).tables;
    expect(table!.checks).toEqual(PRODUCT_CHECKS);
    // What is next to them is still read
    expect(table!.fields.map((f) => f.name)).toEqual(["id", "price", "label", "discount"]);
    expect(table!.fields[0]!.primaryKey).toBe(true);
    expect(table!.fields[1]).toMatchObject({ nullable: false, default: "1" });
    expect(table!.indexes).toMatchObject([{ columns: ["label", "price"], unique: true }]);
    expect(unread).toEqual([]);
  });

  it("no longer cost the table its primary key when the parser does not know their syntax", () => {
    const [table] = parseSQLWithType("CREATE TABLE t (id INT, name TEXT, PRIMARY KEY (id), CHECK (name !~* '^x' AND name IS DISTINCT FROM 'y') NO INHERIT);", "postgresql").tables;
    expect(table!.fields[0]!.primaryKey).toBe(true);
    expect(table!.checks).toEqual([{ expression: "name !~* '^x' AND name IS DISTINCT FROM 'y'" }]);
  });

  it("are added and dropped by ALTER TABLE", () => {
    const base = "CREATE TABLE public.t (a INT, b INT, s TEXT);";
    expect(checksOf(`${base}
      ALTER TABLE ONLY public.t ADD CONSTRAINT a_ok CHECK (((a > 0) AND (a < 9))) NOT VALID;
      ALTER TABLE t ADD CHECK (b > 0), ADD COLUMN c INT CONSTRAINT c_ok CHECK (c > 1);
      ALTER TABLE t ADD CONSTRAINT s_ok CHECK (((s)::text = ANY ((ARRAY['a'::character varying, 'b,c'::character varying])::text[])));
    `)).toEqual([[
      { name: "a_ok", expression: "((a > 0) AND (a < 9))" },
      { expression: "b > 0" },
      { name: "c_ok", expression: "c > 1" },
      { name: "s_ok", expression: "((s)::text = ANY ((ARRAY['a'::character varying, 'b,c'::character varying])::text[]))" },
    ]]);
    expect(checksOf(`${base}
      ALTER TABLE t ADD CONSTRAINT a_ok CHECK (a > 0), ADD CONSTRAINT b_ok CHECK (b > 0);
      ALTER TABLE t DROP CONSTRAINT b_ok, DROP CONSTRAINT IF EXISTS a_ok, ADD CONSTRAINT a_ok CHECK (a > 5);
    `)).toEqual([[{ name: "a_ok", expression: "a > 5" }]]);
    expect(checksOf("CREATE TABLE t (a INT, CONSTRAINT a_ok CHECK (a > 0)); ALTER TABLE t DROP CHECK a_ok;", "mysql")).toEqual([undefined]);
  });

  it("are reported when their table is not known", () => {
    const unread: string[] = [];
    parseSQLWithType("CREATE TABLE t (a INT); ALTER TABLE other ADD CONSTRAINT c CHECK (a > 0);", "postgresql", undefined, (stmt) => unread.push(stmt));
    expect(unread).toEqual(["ALTER TABLE other ADD CONSTRAINT c CHECK (a > 0)"]);
  });

  it("are left out when MySQL does not apply them", () => {
    expect(checksOf("CREATE TABLE t (a INT CHECK (a > 0) NOT ENFORCED, b INT, CONSTRAINT c CHECK ((`b` > 0)) /*!80016 NOT ENFORCED */, CHECK (b < 9) ENFORCED);", "mysql"))
      .toEqual([[{ expression: "b < 9" }]]);
  });

  it("can have no parentheses in ClickHouse", () => {
    expect(checksOf("CREATE TABLE t (a Int32, b Int32, CONSTRAINT a_ok CHECK a > 0, CONSTRAINT both CHECK (a > 1) AND (b > 1)) ENGINE = MergeTree() ORDER BY a;", "clickhouse"))
      .toEqual([[{ name: "a_ok", expression: "a > 0" }, { name: "both", expression: "(a > 1) AND (b > 1)" }]]);
  });

  it("are not seen in a column called check, nor in a text", () => {
    expect(checksOf("CREATE TABLE t (`check` INT, a VARCHAR(20) DEFAULT 'CHECK (a)' COMMENT 'CHECK (b)');", "mysql")).toEqual([undefined]);
  });
});

describe("CHECK constraints in the exported SQL", () => {
  it.each(["postgresql", "mysql", "mariadb", "sqlite", "generic", "clickhouse"] as const)("come back as they were (%s)", (type) => {
    const once = parseSQLWithType(PRODUCTS, type);
    const [table] = parseSQLWithType(exportDiagramToSQL(once), type).tables;
    expect(table!.checks!.map((c) => c.expression)).toEqual(PRODUCT_CHECKS.map((c) => c.expression));
    expect(table!.checks![3]!.name).toBe("Fair discount");
  });

  it("are written for the other databases", () => {
    const dump = `CREATE TABLE t (rank INT, "Total" INT, s VARCHAR(20), CONSTRAINT ok CHECK (((rank > (0)::numeric) AND ("Total" < -1) AND ((s)::text <> 'a'::text) AND (char_length(s) > 2))));`;
    expect(exported(dump, "postgresql", "mysql")).toEqual(["CONSTRAINT `ok` CHECK (((`rank` > (0)) AND (`Total` < -1) AND ((`s`) <> 'a') AND (char_length(`s`) > 2)))"]);
    expect(exported(dump, "postgresql", "sqlite")).toEqual([`CONSTRAINT "ok" CHECK ((("rank" > (0)) AND ("Total" < -1) AND (("s") <> 'a') AND (length("s") > 2)))`]);
    expect(exported('CREATE TABLE t (`Kind` VARCHAR(9), CHECK (`Kind` IN ("it\'s", \'b\')));', "mysql", "postgresql")).toEqual([`CHECK ("Kind" IN ('it''s', 'b'))`]);
  });

  it("give the list of values that pg_dump writes as an array", () => {
    const list = (check: string, to: DatabaseType = "mysql") => exported(`CREATE TABLE t (s VARCHAR(20), n INT, CHECK (${check}));`, "postgresql", to);
    // What PostgreSQL keeps of s IN ('a', 'it''s, b') for a varchar, for a text, and before its version 9.5
    expect(list("((s)::text = ANY ((ARRAY['a'::character varying, 'it''s, b'::character varying])::text[]))")).toEqual(["CHECK (((`s`) IN ('a', 'it''s, b')))"]);
    expect(list("(s = ANY (ARRAY['a'::text, 'b]'::text]))", "sqlite")).toEqual([`CHECK (("s" IN ('a', 'b]')))`]);
    expect(list("((s)::text = ANY (ARRAY[('a'::character varying(10))::text, ('b'::character varying)::text]))")).toEqual(["CHECK (((`s`) IN ('a', 'b')))"]);
    expect(list("(n <> ALL (ARRAY[1, -2, 3.5]))")).toEqual(["CHECK ((`n` NOT IN (1, -2, 3.5)))"]);
    // PostgreSQL gets it as it was
    expect(list("(s = ANY (ARRAY['a'::text]))", "postgresql")).toEqual(["CHECK ((s = ANY (ARRAY['a'::text])))"]);
    // Not a list of values, or not the same question
    for (const other of ["n = ANY (ARRAY[n, 1])", "n > ANY (ARRAY[1, 2])", "n = ALL (ARRAY[1, 2])", "n >= ALL (ARRAY[1, 2])", "s = ANY (ARRAY['a'::kind])", "n = ANY (ARRAY[]::integer[])"]) {
      expect(list(other)[0]).toMatch(/^-- Not exported/);
    }
    expect(list("s <> '= ANY (ARRAY[1])'")).toEqual(["CHECK (`s` <> '= ANY (ARRAY[1])')"]);
  });

  it("name a column as it is created", () => {
    expect(exported("CREATE TABLE t (Price INT, low INT, CHECK (Price > low AND price::int < 9));", "postgresql")).toEqual(['CHECK ("Price" > low AND "Price"::int < 9)']);
  });

  it.each([
    ["a function of one database", "CREATE TABLE t (a TEXT, CHECK (jsonb_typeof(a) = 'x'));", "postgresql", "mysql"],
    ["an operator of one database", "CREATE TABLE t (a TEXT, CHECK (a ~ '^x'));", "postgresql", "sqlite"],
    ["bytes and not characters", "CREATE TABLE t (a VARCHAR(9), CHECK (LENGTH(a) > 1));", "mysql", "postgresql"],
    ["a text with a backslash", "CREATE TABLE t (a VARCHAR(9), CHECK (a <> 'x\\\\y'));", "mysql", "postgresql"],
    ["a boolean compared to a number", "CREATE TABLE t (a BOOLEAN, CHECK (a IN (0, 1)));", "sqlite", "postgresql"],
    ["a column that MySQL numbers", "CREATE TABLE t (id SERIAL PRIMARY KEY, CHECK (id > 0));", "postgresql", "mysql"],
    ["a database without checks", "CREATE TABLE t (a INT, CHECK (a > 0));", "postgresql", "bigquery"],
    ["a database without checks", "CREATE TABLE t (a INT, CHECK (a > 0));", "postgresql", "snowflake"],
  ] as const)("become a comment for %s", (_, sql, from, to) => {
    const lines = exported(sql, from, to);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^-- Not exported from ${from}: CHECK \\(`));
  });

  it("have a name of their own in MySQL", () => {
    const sql = "CREATE TABLE a (n INT, CONSTRAINT positive CHECK (n > 0)); CREATE TABLE b (n INT, CONSTRAINT positive CHECK (n > 0));";
    expect(exported(sql, "postgresql", "mysql")).toEqual(["CONSTRAINT `positive` CHECK (`n` > 0)", "CONSTRAINT `b_positive` CHECK (`n` > 0)"]);
  });
});

describe("CHECK constraints in what is shared and compared", () => {
  it("are in the link, which keeps its form without them", () => {
    const diagram = parseSQLWithType(PRODUCTS, "postgresql");
    expect(decodeState(encodeState(diagram))!.tables[0]!.checks).toEqual(PRODUCT_CHECKS);
    const without = decodeState(encodeState(parseSQLWithType("CREATE TABLE t (a INT);", "postgresql")))!;
    expect(without.tables[0]).not.toHaveProperty("checks");
  });

  it("are compared by what they say", () => {
    const before = parseSQLWithType("CREATE TABLE t (a INT, b INT, CONSTRAINT x CHECK (a > 0), CHECK (b > 0));", "postgresql");
    const same = parseSQLWithType("CREATE TABLE t (a INT, b INT, CONSTRAINT y CHECK (((a >  0))), CHECK (b > 0));", "postgresql");
    expect(diffSchemas(before, same).modifiedTables).toEqual([]);
    const after = parseSQLWithType("CREATE TABLE t (a INT, b INT, CONSTRAINT x CHECK (a > 1), CHECK (b > 0));", "postgresql");
    expect(diffSchemas(before, after).modifiedTables).toMatchObject([{ addedChecks: ["CHECK (a > 1)"], removedChecks: ["CHECK (a > 0)"] }]);
  });
});
