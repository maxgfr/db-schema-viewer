import type { DatabaseType, Diagram } from "../domain";
import type { ParseResult } from "../parsing/types";
import { buildDiagram } from "../parsing/build-diagram";
import { detectDatabaseType } from "./detect-db-type";
import { stripSQLComments } from "../parsing/strip-sql-comments";
import { describesStructure, parseWithNodeSqlParser, splitSQLStatements } from "./dialects/node-sql-parser-dialect";
import { droppedTables, parseWithRegex } from "./dialects/regex-dialect";

// Re-export shared types so existing consumers keep working
export type {
  ParsedColumn,
  ParsedIndex,
  ParsedTable,
  ParsedRelationship,
} from "../parsing/types";
export type { ParseResult as SQLParseResult } from "../parsing/types";

function usesRegexParser(dbType: DatabaseType): boolean {
  return dbType === "bigquery" || dbType === "snowflake";
}

function getNodeSqlParserDialect(dbType: DatabaseType): string {
  switch (dbType) {
    case "postgresql":
    case "supabase":
    case "cockroachdb":
      return "PostgreSQL";
    case "mysql":
    case "mariadb":
    case "clickhouse":
      return "MySQL";
    case "sqlite":
      return "SQLite";
    default:
      return "MySQL";
  }
}

/** Called with every statement that describes the schema and that the diagram lacks, or shows only in part. */
export type OnUnread = (statement: string) => void;

export function parseSQLToDiagram(sql: string, name?: string, onUnread?: OnUnread): Diagram {
  const databaseType = detectDatabaseType(sql);
  return parseSQLWithType(sql, databaseType, name, onUnread);
}

/** The regex reader scans the whole text: ask it again, statement by statement, what it found. */
function unreadByRegex(sql: string, databaseType: DatabaseType): string[] {
  const read = new Set<string>();
  return splitSQLStatements(stripSQLComments(sql)).filter((stmt) => {
    // It reads all the tables, then all the keys: a table dropped after its creation is still there
    if (droppedTables(stmt)?.some(({ name }) => read.has(name.toLowerCase()))) return true;
    if (!describesStructure(stmt)) return false;
    const { tables, relationships } = parseWithRegex(stmt, databaseType);
    tables.forEach((table) => read.add(table.name.toLowerCase()));
    return tables.length + relationships.length === 0;
  });
}

export function parseSQLWithType(
  sql: string,
  databaseType: DatabaseType,
  name?: string,
  onUnread?: OnUnread,
): Diagram {
  let parseResult: ParseResult;

  if (usesRegexParser(databaseType)) {
    parseResult = parseWithRegex(sql, databaseType);
    if (onUnread) unreadByRegex(sql, databaseType).forEach((stmt) => onUnread(stmt));
  } else {
    const dialect = getNodeSqlParserDialect(databaseType);
    parseResult = parseWithNodeSqlParser(sql, dialect, databaseType);
    if (onUnread) parseResult.unread?.forEach((stmt) => onUnread(stmt));
  }

  return buildDiagram(
    parseResult.tables,
    parseResult.relationships,
    databaseType,
    name,
    parseResult.enums,
  );
}
