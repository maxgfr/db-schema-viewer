import type { DBField, Diagram } from "../domain";
import { enumOfType, withoutCast } from "../parsing/enum-types";
import { isGeneratedMarker } from "./column-utils";
import { foreignKeysOf } from "./foreign-keys";

/**
 * Export a Diagram to DBML (Database Markup Language) format.
 * Compatible with dbdiagram.io and other DBML tools.
 */
export function exportDiagramToDBML(diagram: Diagram): string {
  const lines: string[] = [];

  for (const type of diagram.enums ?? []) {
    lines.push(`Enum ${qualifiedName(type)} {`, ...type.values.map((value) => `  ${plainOrQuoted(value)}`), "}", "");
  }

  for (const table of diagram.tables) {
    // DBML has no view syntax: views are emitted as a fully commented block.
    const start = lines.length;
    const keyword = table.isView ? "View:" : "Table";
    lines.push(`${keyword} ${qualifiedName(table)} {`);

    for (const field of table.fields) {
      const found = enumOfType(field.type, diagram);
      const type = found ? qualifiedName(found.type) + found.array : dbmlType(field.type || "varchar");
      const attrs = buildAttributes(found ? { ...field, default: withoutCast(field.default) } : field);
      const attrStr = attrs.length > 0 ? ` [${attrs.join(", ")}]` : "";
      lines.push(`  ${plainOrQuoted(field.name)} ${type}${attrStr}`);
    }

    if (table.indexes.length > 0) {
      lines.push("");
      lines.push("  indexes {");
      for (const idx of table.indexes) {
        const cols =
          idx.columns.length === 1
            ? plainOrQuoted(idx.columns[0]!)
            : `(${idx.columns.map(plainOrQuoted).join(", ")})`;
        const idxAttrs: string[] = [];
        if (idx.unique) idxAttrs.push("unique");
        if (idx.name) idxAttrs.push(`name: '${idx.name}'`);
        const idxAttrStr = idxAttrs.length > 0 ? ` [${idxAttrs.join(", ")}]` : "";
        lines.push(`    ${cols}${idxAttrStr}`);
      }
      lines.push("  }");
    }

    if (table.comment) {
      lines.push("");
      lines.push(`  Note: ${dbmlString(table.comment)}`);
    }

    lines.push("}");
    if (table.isView) {
      for (let i = start; i < lines.length; i++) {
        lines[i] = lines[i] ? `// ${lines[i]}` : "//";
      }
    }
    lines.push("");
  }

  // Relationships as standalone Ref lines
  for (const key of foreignKeysOf(diagram)) {
    const { relationship: rel, sourceTable: srcTable, targetTable: tgtTable } = key;
    // Views are commented out, so a Ref to one would point at an unknown table.
    if (srcTable.isView || tgtTable.isView) continue;

    // In DBML: source (FK side) > target (PK side) for many-to-one / one-to-many
    let symbol: string;
    switch (rel.cardinality) {
      case "one-to-one":
        symbol = "-";
        break;
      case "one-to-many":
        symbol = ">";
        break;
      case "many-to-many":
        symbol = "<>";
        break;
      default:
        symbol = ">";
    }

    const columns = (fields: DBField[]) => key.composite ? `(${fields.map((f) => plainOrQuoted(f.name)).join(", ")})` : plainOrQuoted(fields[0]!.name);
    const actions = key.actions.map(({ event, action }) => `${event === "onDelete" ? "delete" : "update"}: ${action.toLowerCase()}`);
    lines.push(
      `Ref: ${qualifiedName(srcTable)}.${columns(key.sourceFields)} ${symbol} ${qualifiedName(tgtTable)}.${columns(key.targetFields)}${actions.length > 0 ? ` [${actions.join(", ")}]` : ""}`,
    );
  }

  return lines.join("\n");
}

function buildAttributes(field: {
  primaryKey: boolean;
  unique: boolean;
  nullable: boolean;
  default?: string;
  comment?: string;
}): string[] {
  const attrs: string[] = [];

  if (field.primaryKey) attrs.push("pk");
  if (field.unique && !field.primaryKey) attrs.push("unique");
  if (!field.nullable && !field.primaryKey) attrs.push("not null");
  if (isGeneratedMarker(field.default)) attrs.push("increment");
  else if (field.default) attrs.push(`default: ${formatDefault(field.default)}`);
  if (field.comment) attrs.push(`note: ${dbmlString(field.comment)}`);

  return attrs;
}

/** Between quotes when it is not a word. DBML has no way to write a quote in it. */
function plainOrQuoted(name: string): string {
  return /^\w+$/.test(name) ? name : `"${name.replace(/"/g, "'")}"`;
}

function qualifiedName({ name, schema }: { name: string; schema?: string }): string {
  return `${schema ? `${plainOrQuoted(schema)}.` : ""}${plainOrQuoted(name)}`;
}

/** A type of several words, or with texts in it, is written between quotes. */
function dbmlType(type: string): string {
  return /^[\w.]+(?:\([\d\s,]*\))?(?:\[\d*\])*$/.test(type) ? type : `"${type.replace(/"/g, "")}"`;
}

/** DBML string literal: single-quoted with backslash escapes. */
function dbmlString(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

const SQL_VALUE_KEYWORDS = new Set([
  "current_timestamp",
  "current_date",
  "current_time",
  "localtimestamp",
  "localtime",
  "current_user",
  "session_user",
]);

/**
 * Format a default value for DBML: numbers, booleans and null stay bare,
 * quoted SQL strings become escaped DBML strings, and anything else that looks
 * like an expression (function calls, casts, SQL keywords) goes in backticks.
 */
function formatDefault(raw: string): string {
  const value = raw.trim();
  if (/^-?\d+(\.\d+)?$/.test(value)) return value;
  if (/^(true|false|null)$/i.test(value)) return value.toLowerCase();

  const quoted = value.match(/^'((?:[^']|'')*)'$/) ?? value.match(/^"((?:[^"]|"")*)"$/);
  if (quoted) {
    const quote = value[0]!;
    return dbmlString(quoted[1]!.split(quote + quote).join(quote));
  }

  if (/[()]|::|[+*/|]/.test(value) || SQL_VALUE_KEYWORDS.has(value.toLowerCase())) {
    return `\`${value.replace(/`/g, "")}\``;
  }

  return dbmlString(value);
}
