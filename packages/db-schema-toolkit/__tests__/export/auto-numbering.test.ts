import { describe, expect, it } from "vitest";
import { exportDiagramToSQL } from "../../src/sql-export";
import { parseSQLWithType } from "../../src/sql";
import type { DatabaseType } from "../../src/domain";

const convert = (sql: string, to: DatabaseType) => exportDiagramToSQL(parseSQLWithType(sql, "postgresql"), to);

describe("columns that PostgreSQL numbers", () => {
  const nextval = `CREATE TABLE t (id bigint NOT NULL DEFAULT nextval('t_id_seq'::regclass), n int, PRIMARY KEY (id));`;

  it("keep their numbering when the default is a sequence", () => {
    expect(convert(nextval, "mysql")).toContain("`id` BIGINT NOT NULL AUTO_INCREMENT,");
    expect(convert(nextval, "sqlite")).toContain('"id" INTEGER PRIMARY KEY AUTOINCREMENT');
    expect(convert(nextval, "snowflake")).toContain("id BIGINT NOT NULL AUTOINCREMENT,");
    // The sequence itself is not exported: BIGSERIAL makes its own
    expect(convert(nextval, "postgresql")).toContain('"id" BIGSERIAL NOT NULL,');
  });

  it("keep it for SMALLSERIAL", () => {
    expect(convert("CREATE TABLE t (id SMALLSERIAL PRIMARY KEY);", "mysql")).toContain("`id` SMALLINT AUTO_INCREMENT NOT NULL,");
  });

  it("are not numbered in MySQL when they are not a key: it refuses the table", () => {
    const sql = convert("CREATE TABLE t (id uuid PRIMARY KEY, n integer NOT NULL DEFAULT nextval('t_n_seq'::regclass));", "mysql");
    expect(sql).toContain("`n` INTEGER NOT NULL,");
  });
});
