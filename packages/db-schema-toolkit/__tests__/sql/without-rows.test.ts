import { describe, expect, it } from "vitest";
import { withoutDataRows } from "../../src/sql/without-rows";
import { EXAMPLE_SCHEMAS } from "../../src/examples/example-schemas";
import { SAMPLE_SCHEMAS } from "../../src/sql/sample-schemas";
import { SCHEMA_TEMPLATES } from "../../src/sql/schema-templates";

describe("withoutDataRows", () => {
  it.each([
    ["INSERT", "CREATE TABLE t (a TEXT);\nINSERT INTO t VALUES ('secret; one'), ('it''s secret');\nCREATE TABLE u (id INT);\n"],
    ["INSERT on the same line", "CREATE TABLE t (a TEXT); insert ignore into t values ('secret'); CREATE TABLE u (id INT);"],
    ["REPLACE and UPDATE", "CREATE TABLE t (a TEXT);\nREPLACE INTO t VALUES ('secret');\nUPDATE t SET a = 'secret';\nCREATE TABLE u (id INT);"],
    ["COPY", "CREATE TABLE t (a TEXT);\nCOPY t (a) FROM stdin;\nO'secret\n\\.\n\nCREATE TABLE u (id INT);"],
    ["a comment", "CREATE TABLE t (a TEXT);\n-- INSERT INTO t VALUES ('secret');\nCREATE TABLE u (id INT);"],
    ["a comment for MySQL", "CREATE TABLE t (a TEXT);\n/*!40000 INSERT INTO t VALUES ('secret') */;\nCREATE TABLE u (id INT);"],
    ["dollar quotes", "CREATE TABLE t (a TEXT);\nINSERT INTO t VALUES ($$secret; 'secret$$);\nCREATE TABLE u (id INT);"],
  ])("leaves out %s and keeps the tables", (_name, source) => {
    const kept = withoutDataRows(source);
    expect(kept).not.toMatch(/secret/);
    expect(kept).toContain("CREATE TABLE t (a TEXT);");
    expect(kept).toContain("CREATE TABLE u (id INT);");
    expect(kept.startsWith("-- Data rows are left out of this source.\n")).toBe(true);
    // A project exported, opened and exported again
    expect(withoutDataRows(kept)).toBe(kept);
  });

  it.each([
    ["a COPY cut before its end", "CREATE TABLE t (a TEXT);\nCOPY t (a) FROM stdin;\nsecret\nsecret 2"],
    ["statements without semicolons", "CREATE TABLE [t] ([a] TEXT)\nGO\nINSERT [dbo].[t] ([a]) VALUES (N'secret')\nINSERT [dbo].[t] ([a]) VALUES (N'secret 2')\nGO"],
    ["a string that ends with a backslash", "CREATE TABLE t (a TEXT DEFAULT 'C:\\');\nINSERT INTO t VALUES ('one;secret');\nINSERT INTO t VALUES ('secret');"],
    ["a string never closed", "CREATE TABLE t (a TEXT);\nINSERT INTO t VALUES ('secret"],
    ["a COPY in a file that starts with a psql command", "\\connect demo\nCREATE TABLE t(id text);\nCOPY t(id) FROM stdin;\nsecret\n\\.\n"],
    ["a dump of rows only", "INSERT INTO t VALUES ('secret');"],
  ])("does not let a row through with %s", (_name, source) => {
    expect(withoutDataRows(source)).not.toMatch(/secret/);
  });

  it("changes nothing in a source without rows", () => {
    const source = `-- Users; and what they may do
SET FOREIGN_KEY_CHECKS=0;
CREATE TABLE users (id INT, updated_at TIMESTAMP DEFAULT now()); -- the values of a user
ALTER TABLE users ADD FOREIGN KEY (id) REFERENCES people (id) ON UPDATE CASCADE;
CREATE TABLE logs (at DATE) PARTITION BY RANGE (at);
CREATE TABLE logs_1 PARTITION OF logs FOR VALUES FROM ('2024-01-01') TO ('2025-01-01');
CREATE TRIGGER touched AFTER INSERT OR UPDATE ON users FOR EACH ROW EXECUTE FUNCTION touch();
GRANT SELECT, INSERT ON users TO app;
`;
    expect(withoutDataRows(source)).toBe(source);
  });

  it.each([...EXAMPLE_SCHEMAS, ...SAMPLE_SCHEMAS, ...SCHEMA_TEMPLATES].map((s) => [s.name, s.sql]))(
    "changes nothing in the example %s", (_name, source) => {
      expect(withoutDataRows(source)).toBe(source);
    });
});
