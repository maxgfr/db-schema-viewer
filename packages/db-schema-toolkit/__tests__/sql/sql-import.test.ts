import { describe, it, expect } from "vitest";
import { parseSQLToDiagram, parseSQLWithType } from "../../src/sql/sql-import";
import { SAMPLE_SCHEMAS } from "../../src/sql/sample-schemas";
import { SCHEMA_TEMPLATES } from "../../src/sql/schema-templates";
import type { DatabaseType } from "../../src/domain";

describe("parseSQLToDiagram", () => {
  it("parses a simple PostgreSQL schema", () => {
    const sql = `
      CREATE TABLE users (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255) NOT NULL UNIQUE,
        name TEXT
      );
    `;
    const diagram = parseSQLToDiagram(sql, "Test");

    expect(diagram.name).toBe("Test");
    expect(diagram.tables).toHaveLength(1);

    const users = diagram.tables[0]!;
    expect(users.name).toBe("users");
    expect(users.fields.length).toBeGreaterThanOrEqual(3);

    const idField = users.fields.find((f) => f.name === "id");
    expect(idField).toBeDefined();
    expect(idField!.primaryKey).toBe(true);
  });

  it("parses foreign key references", () => {
    const sql = `
      CREATE TABLE users (
        id SERIAL PRIMARY KEY,
        name TEXT
      );
      CREATE TABLE orders (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id)
      );
    `;
    const diagram = parseSQLToDiagram(sql);

    expect(diagram.tables).toHaveLength(2);
    expect(diagram.relationships.length).toBeGreaterThanOrEqual(1);

    const rel = diagram.relationships[0]!;
    const ordersTable = diagram.tables.find((t) => t.name === "orders")!;
    const usersTable = diagram.tables.find((t) => t.name === "users")!;

    expect(rel.sourceTableId).toBe(ordersTable.id);
    expect(rel.targetTableId).toBe(usersTable.id);
  });

  it("parses ALTER TABLE foreign keys", () => {
    const sql = `
      CREATE TABLE users (
        id SERIAL PRIMARY KEY
      );
      CREATE TABLE orders (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL
      );
      ALTER TABLE orders ADD CONSTRAINT fk_user FOREIGN KEY (user_id) REFERENCES users(id);
    `;
    const diagram = parseSQLToDiagram(sql);

    expect(diagram.relationships).toHaveLength(1);
  });

  it("parses MySQL syntax", () => {
    const sql = `
      CREATE TABLE users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        email VARCHAR(255) NOT NULL
      ) ENGINE=InnoDB;
    `;
    const diagram = parseSQLWithType(sql, "mysql");

    expect(diagram.tables).toHaveLength(1);
    expect(diagram.databaseType).toBe("mysql");
  });

  it("parses SQLite syntax", () => {
    const sql = `
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL
      );
    `;
    const diagram = parseSQLWithType(sql, "sqlite");
    expect(diagram.tables).toHaveLength(1);
  });

  it("handles multiple tables with relationships", () => {
    const sql = `
      CREATE TABLE categories (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL
      );
      CREATE TABLE products (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        category_id INTEGER REFERENCES categories(id)
      );
      CREATE TABLE order_items (
        id SERIAL PRIMARY KEY,
        product_id INTEGER REFERENCES products(id),
        quantity INTEGER DEFAULT 1
      );
    `;
    const diagram = parseSQLToDiagram(sql);

    expect(diagram.tables).toHaveLength(3);
    expect(diagram.relationships.length).toBeGreaterThanOrEqual(2);
  });

  it("generates unique IDs for all entities", () => {
    const sql = `
      CREATE TABLE a (id SERIAL PRIMARY KEY);
      CREATE TABLE b (id SERIAL PRIMARY KEY, a_id INTEGER REFERENCES a(id));
    `;
    const diagram = parseSQLToDiagram(sql);

    const allIds = [
      diagram.id,
      ...diagram.tables.map((t) => t.id),
      ...diagram.tables.flatMap((t) => t.fields.map((f) => f.id)),
      ...diagram.relationships.map((r) => r.id),
    ];
    const uniqueIds = new Set(allIds);
    expect(uniqueIds.size).toBe(allIds.length);
  });

  it.each(["generic", "mysql", "postgresql"] as const)("keeps tables and columns with quoted names (%s)", (type) => {
    const sql = `
      CREATE TABLE "Orders" ("Order ID" INT PRIMARY KEY);
      CREATE TABLE "Order Details" (
        "Order ID" INT NOT NULL REFERENCES "Orders"("Order ID"),
        "Unit Price" DECIMAL(10,2),
        "été" TEXT
      );
    `;
    const diagram = parseSQLWithType(sql, type);
    expect(diagram.tables.map((table) => [table.name, table.fields.map((field) => field.name)])).toEqual([
      ["Orders", ["Order ID"]],
      ["Order Details", ["Order ID", "Unit Price", "été"]],
    ]);
    expect(diagram.relationships).toHaveLength(1);
  });

  it("keeps a table with bracketed names", () => {
    const diagram = parseSQLToDiagram("CREATE TABLE [dbo].[Order Details] ([Order ID] INT NOT NULL, [Unit Price] DECIMAL(10,2));");
    expect(diagram.tables.map((table) => [table.schema, table.name, table.fields.length])).toEqual([["dbo", "Order Details", 2]]);
  });
});

describe("statements that cannot be read", () => {
  const read = (sql: string, type?: DatabaseType) => {
    const unread: string[] = [];
    const diagram = type
      ? parseSQLWithType(sql, type, undefined, (statement) => unread.push(statement))
      : parseSQLToDiagram(sql, undefined, (statement) => unread.push(statement));
    return { diagram, unread, names: diagram.tables.map((table) => table.name) };
  };

  it.each(["postgresql", "mysql", "sqlite", "generic", "bigquery", "snowflake"] as const)("are reported, the others are kept (%s)", (type) => {
    const { names, unread } = read(`
      CREATE TABLE first (id INT);
      CREATE TABLE copied CLONE elsewhere ???;
      CRATE TABLE typo (id INT);
      CREATE TABLE last (id INT);
    `, type);
    expect(names).toEqual(["first", "last"]);
    expect(unread).toEqual(["CREATE TABLE copied CLONE elsewhere ???", "CRATE TABLE typo (id INT)"]);
  });

  it("are not reported when they say nothing about the schema", () => {
    const { names, unread } = read(`
      SET statement_timeout = 0;
      SELECT pg_catalog.set_config('search_path', '', false);
      CREATE EXTENSION IF NOT EXISTS citext;
      CREATE FUNCTION touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.at = now(); RETURN NEW; END; $$;
      CREATE TABLE public.users (id integer NOT NULL, email text);
      ALTER TABLE public.users OWNER TO postgres;
      ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);
      ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
      CREATE INDEX users_email ON public.users USING btree (email);
      CREATE TRIGGER touch BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION touch();
      INSERT INTO public.users VALUES (1, 'a@example.com');
      GRANT ALL ON TABLE public.users TO app;
    `, "postgresql");
    expect(names).toEqual(["users"]);
    expect(unread).toEqual([]);
  });

  it("does not lose what follows the rows of a pg_dump", () => {
    const { names, unread, diagram } = read(`CREATE TABLE public.users (id integer NOT NULL, name text);
CREATE TABLE public.posts (id integer NOT NULL, user_id integer);
COPY public.users (id, name) FROM stdin;
1\tO'Brien
2\tCREATE TABLE fake (id INT);
\\.

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_name_key UNIQUE (name);
ALTER TABLE ONLY public.posts
    ADD CONSTRAINT posts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);
`, "postgresql");
    expect(names).toEqual(["users", "posts"]);
    expect(unread).toEqual([]);
    expect(diagram.tables[0]!.fields.map((field) => [field.name, field.primaryKey, field.unique])).toEqual([["id", true, false], ["name", false, true]]);
    expect(diagram.relationships).toHaveLength(1);
  });

  it.each(["postgresql", "mysql"] as const)("applies an added column and reports a removed one (%s)", (type) => {
    const { diagram, unread } = read(`
      CREATE TABLE users (id INT, old INT);
      ALTER TABLE users ADD COLUMN email VARCHAR(255) NOT NULL;
      ALTER TABLE users DROP COLUMN old;
    `, type);
    expect(diagram.tables[0]!.fields.map((field) => field.name)).toEqual(["id", "old", "email"]);
    expect(unread).toEqual(["ALTER TABLE users DROP COLUMN old"]);
  });

  const indexesOf = (diagram: ReturnType<typeof read>["diagram"], table = 0) =>
    diagram.tables[table]!.indexes.map(({ name, columns, unique }) => [name, columns.join(), unique]);

  it.each(["postgresql", "mysql", "sqlite"] as const)("applies a dropped table and the created indexes (%s)", (type) => {
    const { diagram, names, unread } = read(`
      DROP TABLE IF EXISTS t;
      DROP INDEX IF EXISTS gone;
      CREATE TABLE t (a INT, b INT, c INT);
      CREATE TABLE old (id INT PRIMARY KEY);
      CREATE TABLE child (id INT, old_id INT REFERENCES old(id), CONSTRAINT fk FOREIGN KEY (id) REFERENCES old(id));
      CREATE UNIQUE INDEX uq ON t(a,b);
      CREATE UNIQUE INDEX IF NOT EXISTS one ON t (c);
      CREATE INDEX plain ON t (b DESC, a);
      DROP TABLE old;
      DROP TABLE IF EXISTS never;
    `, type);
    expect(names).toEqual(["t", "child"]);
    expect(diagram.relationships).toEqual([]);
    expect(diagram.tables[1]!.fields.map((field) => field.isForeignKey)).toEqual([false, false]);
    expect(indexesOf(diagram)).toEqual([["uq", "a,b", true], ["one", "c", true], ["plain", "b,a", false]]);
    expect(diagram.tables[0]!.fields.map((field) => field.unique)).toEqual([false, false, true]);
    expect(unread).toEqual([]);
  });

  it("keeps a table of the same name in another schema", () => {
    const { diagram, unread } = read("CREATE TABLE a.t (id INT); CREATE TABLE b.t (id INT); DROP TABLE a.t CASCADE;", "postgresql");
    expect(diagram.tables.map((table) => table.schema)).toEqual(["b"]);
    expect(unread).toEqual([]);
  });

  it("reads the indexes that MySQL declares in a table or adds to it", () => {
    const { diagram, unread } = read(`
      CREATE TABLE t (a INT, b INT, c INT, d VARCHAR(255), PRIMARY KEY (a), UNIQUE KEY uq (a, b), KEY ix (b), FULLTEXT KEY ft (d));
      ALTER TABLE t ADD KEY added (c), ADD UNIQUE KEY one (c), DROP INDEX ix;
      ALTER TABLE t MODIFY a INT NOT NULL AUTO_INCREMENT, AUTO_INCREMENT=5;
      CREATE INDEX prefix ON t (d(10));
      DROP INDEX added ON t;
    `, "mysql");
    expect(indexesOf(diagram)).toEqual([["uq", "a,b", true], ["one", "c", true], ["prefix", "d", false]]);
    expect(unread).toEqual([]);
  });

  it("applies a column that starts or stops accepting nulls", () => {
    const { diagram, unread } = read(`
      CREATE TABLE t (a INT, b INT NOT NULL);
      ALTER TABLE t ALTER COLUMN a SET NOT NULL;
      ALTER TABLE t ALTER COLUMN b DROP NOT NULL;
    `, "postgresql");
    expect(diagram.tables[0]!.fields.map((field) => field.nullable)).toEqual([false, true]);
    expect(unread).toEqual([]);
  });

  it.each([
    ["postgresql", "CREATE INDEX i ON t (lower(a))"],
    ["postgresql", "CREATE UNIQUE INDEX i ON t (a) WHERE b > 1"],
    ["postgresql", "CREATE INDEX i ON t (missing)"],
    ["postgresql", "CREATE INDEX i ON elsewhere (a)"],
    ["postgresql", "ALTER TABLE t DROP CONSTRAINT t_a_key"],
    ["postgresql", "ALTER TABLE t DROP CONSTRAINT IF EXISTS t_a_key"],
    ["mysql", "CREATE UNIQUE INDEX i ON t (a(10))"],
    ["mysql", "ALTER TABLE t DROP PRIMARY KEY"],
    ["mysql", "ALTER TABLE t DROP FOREIGN KEY fk"],
    ["mysql", "ALTER TABLE t DROP b"],
    ["bigquery", "DROP TABLE t"],
    ["snowflake", "DROP TABLE IF EXISTS db.public.T"],
    ["snowflake", "CREATE INDEX i ON t (a)"],
  ] as const)("are reported when the diagram cannot show them (%s: %s)", (type, statement) => {
    expect(read(`DROP TABLE IF EXISTS t; CREATE TABLE t (a VARCHAR(20), b INT); ${statement};`, type).unread).toEqual([statement]);
  });

  it("keeps both tables when a semicolon is missing", () => {
    const { names, unread } = read("CREATE TABLE a (id INT, x INT)\nCREATE TABLE b (id INT);", "postgresql");
    expect(names).toEqual(["a", "b"]);
    expect(unread).toEqual([]);
  });

  it("reports a table hidden behind a skipped statement", () => {
    expect(read("SET NAMES utf8\nCREATE TABLE a (id INT);", "mysql").unread).toHaveLength(1);
  });

  it.each([...SAMPLE_SCHEMAS, ...SCHEMA_TEMPLATES].map((sample) => [sample.name, sample.sql]))("finds none in the sample %s", (_name, sql) => {
    expect(read(sql).unread).toEqual([]);
  });
});
