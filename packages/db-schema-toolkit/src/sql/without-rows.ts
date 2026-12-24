import { stripSQLComments } from "../parsing/strip-sql-comments";
import { splitSQLSpans } from "./dialects/node-sql-parser-dialect";

/** Data that pg_dump writes after a COPY, up to `\.`, or to the end of a file that was cut. */
const COPY_BLOCK = /^[^\S\n]*COPY\s[^;]*\bFROM\s+stdin\b[^;]*;[\s\S]*?(?:^\\\.[^\S\n]*$\n?|(?![\s\S]))/gim;

/** Statements that describe the schema or set up the session. Any other may hold data. */
const KEPT = /^(?:CREATE|ALTER|DROP|COMMENT|SET|USE|PRAGMA|GRANT|REVOKE|BEGIN|START|COMMIT|END|GO|DELIMITER|LOCK|UNLOCK|\\)/i;

/** Where rows start: `INSERT INTO`, or `VALUES (` without INTO, as SQL Server writes it. */
const ROWS = /\b(?:INSERT|REPLACE|MERGE)\s+(?:\w+\s+){0,3}?INTO\b|\bVALUES\s*\(|\bCOPY\s[^;]*\bFROM\s+stdin\b/i;

const NOTE = "-- Data rows are left out of this source.\n";

/**
 * The source of a schema without the rows of a SQL dump: its INSERT, UPDATE and COPY statements,
 * and the comments that hold some. Nothing else changes, and a source without any is returned as
 * it is. When a statement cannot be told from the rows around it, it goes too: the diagram has
 * the structure already, and a row must not leave with it.
 */
export function withoutDataRows(source: string): string {
  const uncopied = source.replace(COPY_BLOCK, "");
  // Comments become spaces: both texts have the same offsets.
  const code = stripSQLComments(uncopied);
  const spans = splitSQLSpans(code);
  // Prisma, Drizzle, DBML...: no dump.
  if (uncopied === source && !spans.some(([start, end]) => /^(?:CREATE|ALTER|INSERT|REPLACE)\b/i.test(code.slice(start, end).trim()))) return source;

  let removed = uncopied !== source;
  const parts = spans.map(([start, end]) => {
    const statement = code.slice(start, end);
    const written = uncopied.slice(start, end + 1);
    if (statement.trim() && !KEPT.test(statement.trim())) {
      removed = true;
      return "";
    }
    const rows = ROWS.exec(statement);
    if (rows) {
      // In a trigger, or after a missing `;` or a quote never closed.
      removed = true;
      return `${statement.slice(0, rows.index).trimEnd()}${uncopied.slice(end, end + 1)}`;
    }
    if (ROWS.test(written)) {
      removed = true;
      return code.slice(start, end + 1).replace(/[^\S\n]+$/gm, "").replace(/\n{3,}/g, "\n\n");
    }
    return written;
  });
  if (!removed) return source;
  const kept = parts.join("").trim();
  return kept.startsWith(NOTE.trim()) ? `${kept}\n` : `${NOTE}${kept}\n`;
}
