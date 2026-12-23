import { describe, it, expect } from "vitest";
import { parseSQLWithType } from "../../src/sql/sql-import";
import { exportDiagramToSQL } from "../../src/sql-export";
import { parsePrismaSchema } from "../../src/prisma/prisma-parser";

const PG_SQL = `
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  name TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE posts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  title VARCHAR(255) NOT NULL,
  body TEXT,
  status VARCHAR(50) DEFAULT 'draft'
);

ALTER TABLE posts ADD CONSTRAINT fk_posts_user_id FOREIGN KEY (user_id) REFERENCES users (id);
`;

describe("SQL export roundtrip", () => {
  it("PG -> MySQL: contains backticks and AUTO_INCREMENT mapping", () => {
    const diagram = parseSQLWithType(PG_SQL, "postgresql", "Test");
    const mysqlOutput = exportDiagramToSQL(diagram, "mysql");

    expect(mysqlOutput).toContain("`users`");
    expect(mysqlOutput).toContain("`posts`");
    expect(mysqlOutput).toContain("AUTO_INCREMENT");
  });

  it("PG -> SQLite: maps UUID-like and TIMESTAMPTZ types to TEXT", () => {
    const pgWithUuid = `
CREATE TABLE tokens (
  id UUID PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at TIMESTAMPTZ
);
`;
    const diagram = parseSQLWithType(pgWithUuid, "postgresql", "Tokens");
    const sqliteOutput = exportDiagramToSQL(diagram, "sqlite");

    expect(sqliteOutput).toContain("TEXT");
  });

  it("generates FK ALTER TABLE statements for each FK field", () => {
    const diagram = parseSQLWithType(PG_SQL, "postgresql", "Test");
    const output = exportDiagramToSQL(diagram, "postgresql");

    expect(output).toContain("FOREIGN KEY");
    expect(output).toContain("REFERENCES");
    expect(output).toContain("ALTER TABLE");
  });

  it("preserves table count through roundtrip", () => {
    const diagram = parseSQLWithType(PG_SQL, "postgresql", "Test");

    // Should have 2 tables (users and posts)
    const nonViewTables = diagram.tables.filter((t) => !t.isView);
    expect(nonViewTables).toHaveLength(2);

    // Export and verify both tables appear
    const output = exportDiagramToSQL(diagram, "postgresql");
    expect(output).toContain('"users"');
    expect(output).toContain('"posts"');
  });

  it("PG -> MySQL: maps SERIAL to INT AUTO_INCREMENT", () => {
    const diagram = parseSQLWithType(PG_SQL, "postgresql", "Test");
    const mysqlOutput = exportDiagramToSQL(diagram, "mysql");

    // SERIAL should become INT AUTO_INCREMENT
    expect(mysqlOutput).toContain("INT AUTO_INCREMENT");
  });
});

describe("defaults in the exported SQL", () => {
  const sql = `CREATE TABLE t (
    id INT PRIMARY KEY,
    status VARCHAR(20) DEFAULT 'active',
    note TEXT DEFAULT 'it''s; new',
    word TEXT DEFAULT 'user name',
    empty TEXT DEFAULT '',
    born DATE DEFAULT '2024-01-31',
    n INT DEFAULT -3,
    ratio DECIMAL(4,2) DEFAULT 0.5,
    yes BOOLEAN DEFAULT true,
    nothing TEXT DEFAULT NULL,
    code VARCHAR(4) DEFAULT '007',
    who TEXT DEFAULT 'user',
    made TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    seen TIMESTAMP DEFAULT now()
  );`;

  it.each(["postgresql", "mysql", "sqlite"] as const)("quotes texts, and only them (%s)", (type) => {
    const exported = exportDiagramToSQL(parseSQLWithType(sql, type), type);
    const written = [...exported.matchAll(/^ {2}\W(\w+)\W .* DEFAULT (.*?),?$/gm)].map((m) => [m[1], m[2]!.toLowerCase()]);
    // MySQL takes the default of a TEXT as an expression only
    const text = (value: string) => (type === "mysql" ? `(${value})` : value);
    expect(Object.fromEntries(written)).toEqual({
      status: "'active'", note: text("'it''s; new'"), word: text("'user name'"), empty: text("''"), born: "'2024-01-31'",
      n: "-3", ratio: "0.5", yes: "true", nothing: "null", code: "'007'", who: text("'user'"), made: "current_timestamp",
      // SQLite has no now()
      seen: type === "sqlite" ? "current_timestamp" : "now()",
    });
  });

  it("quotes the text and enum defaults of a Prisma schema", () => {
    const exported = exportDiagramToSQL(parsePrismaSchema(`enum Role {\n  USER\n}\nmodel A {\n  id String @id @default(uuid())\n  name String @default("new one")\n  role Role @default(USER)\n}`), "postgresql");
    expect(exported).toContain("DEFAULT 'new one'");
    expect(exported).toContain("DEFAULT 'USER'");
    expect(exported).toContain("DEFAULT gen_random_uuid()");
  });

  it("leaves out the identifiers that Prisma makes itself", () => {
    const exported = exportDiagramToSQL(parsePrismaSchema("model A {\n  id String @id @default(cuid())\n  code String @default(nanoid(8))\n}"), "postgresql");
    expect(exported).not.toContain("DEFAULT");
  });
});

describe("unique constraints", () => {
  it.each(["postgresql", "mysql", "sqlite"] as const)("written next to the column are kept (%s)", (type) => {
    const diagram = parseSQLWithType(`
      CREATE TABLE users (id INT PRIMARY KEY, email VARCHAR(255) NOT NULL UNIQUE, name TEXT);
      CREATE TABLE profiles (id INT PRIMARY KEY, user_id INT UNIQUE NOT NULL REFERENCES users(id));
    `, type);
    expect(diagram.tables.map((t) => t.fields.filter((f) => f.unique).map((f) => f.name))).toEqual([["email"], ["user_id"]]);
    expect(diagram.relationships.map((r) => r.cardinality)).toEqual(["one-to-one"]);
    expect(exportDiagramToSQL(diagram, type)).toMatch(/email\W VARCHAR\(255\) NOT NULL UNIQUE/);
  });

  it("do not make each column of a composite one unique", () => {
    const diagram = parseSQLWithType(`
      CREATE TABLE users (id INT PRIMARY KEY);
      CREATE TABLE members (user_id INT REFERENCES users(id), team_id INT, badge INT, UNIQUE (user_id, team_id), CONSTRAINT one_badge UNIQUE (badge));
    `, "postgresql");
    expect(diagram.tables[1]!.fields.map((f) => f.unique)).toEqual([false, false, true]);
    expect(diagram.relationships[0]!.cardinality).toBe("one-to-many");
    const sql = exportDiagramToSQL(diagram, "postgresql");
    expect(sql).toMatch(/"user_id" INT,\n {2}"team_id" INT,/);
    expect(sql).toContain('("user_id", "team_id")');
  });
});

describe("indexes in the exported SQL", () => {
  const diagram = parseSQLWithType(`
    CREATE TABLE users (id INT PRIMARY KEY, code INT, KEY by_code (code));
    CREATE UNIQUE INDEX one_code ON users (code);
    CREATE TABLE cards (id INT PRIMARY KEY, code INT, KEY by_code (code), FOREIGN KEY (code) REFERENCES users (code));
  `, "mysql");

  it("come before the foreign keys, which can refer to a unique one", () => {
    const sql = exportDiagramToSQL(diagram, "postgresql");
    expect(sql).toContain('  "code" INT,');
    expect(sql.indexOf('CREATE UNIQUE INDEX "one_code"')).toBeGreaterThan(0);
    expect(sql.indexOf('CREATE UNIQUE INDEX "one_code"')).toBeLessThan(sql.indexOf("FOREIGN KEY"));
  });

  it("have a name of their own where a schema shares them", () => {
    const names = (type: "mysql" | "sqlite") => [...exportDiagramToSQL(diagram, type).matchAll(/INDEX .(\w+). ON/g)].map((m) => m[1]);
    expect(names("sqlite")).toEqual(["by_code", "one_code", "cards_by_code"]);
    expect(names("mysql")).toEqual(["by_code", "one_code", "by_code"]);
  });

  it.each(["bigquery", "snowflake"] as const)("are only a comment where they do not exist (%s)", (type) => {
    expect(exportDiagramToSQL(diagram, type)).not.toMatch(/^CREATE (UNIQUE )?INDEX/m);
  });
});
