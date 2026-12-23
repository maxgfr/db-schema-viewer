import type { DBField, DBIndex, DBTable } from "../domain";

/** The numbers of a type: `DECIMAL(10,2)` gives [10, 2]. */
export function typeArguments(sqlType: string): number[] {
  const args = /\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)/.exec(sqlType);
  return args ? args.slice(1).filter((n) => n !== undefined).map(Number) : [];
}

/** The type without its numbers, in upper case: `timestamp(3) with time zone` gives `TIMESTAMP WITH TIME ZONE`. */
export function baseType(sqlType: string): string {
  return sqlType.toUpperCase().replace(/\(.*\)/, " ").replace(/\s+/g, " ").trim();
}

/** Indexes on plain columns: one on an expression such as `lower(email)` names no column of the table. */
export function columnIndexes(table: DBTable): DBIndex[] {
  const names = new Set(table.fields.map((f) => f.name));
  return table.indexes.filter((idx) => idx.columns.length > 0 && idx.columns.every((c) => names.has(c)));
}

/** The actions of a foreign key, those that the schema states only. */
export function statedActions(field: DBField): { event: "onDelete" | "onUpdate"; action: string }[] {
  return (["onDelete", "onUpdate"] as const).flatMap((event) => {
    const action = field.references?.[event];
    return action ? [{ event, action }] : [];
  });
}
