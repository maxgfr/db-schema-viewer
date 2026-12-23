import type { ParsedIndex, ParsedTable } from "../parsing/types";

/** Adds an index on columns of the table; false when the table lacks one of them. */
export function addIndex(table: ParsedTable | undefined, name: string | undefined, names: string[], unique: boolean): boolean {
  if (!table || names.length === 0) return false;
  const columns = names.map((column) => table.columns.find((c) => c.name === column) ?? table.columns.find((c) => c.name.toLowerCase() === column.toLowerCase()));
  if (columns.some((column) => !column)) return false;
  const index: ParsedIndex = {
    name: name ?? `${unique ? "uq" : "idx"}_${table.name}_${names.join("_")}`,
    columns: columns.map((column) => column!.name),
    unique,
  };
  if (!table.indexes.some((other) => other.name === index.name)) {
    table.indexes.push(index);
    // Together, the columns of a composite index are unique; each of them is not
    if (unique && columns.length === 1) columns[0]!.unique = true;
  }
  return true;
}
