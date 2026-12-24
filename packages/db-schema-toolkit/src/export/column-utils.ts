import type { DBField, DBIndex, DBTable } from "../domain";
import type { ReferentialActions } from "../parsing/types";

/** The numbers of a type: `DECIMAL(10,2)` gives [10, 2]. */
export function typeArguments(sqlType: string): number[] {
  const args = /\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)/.exec(sqlType);
  return args ? args.slice(1).filter((n) => n !== undefined).map(Number) : [];
}

/** The dimensions that end an array type: `text[][]` gives `[][]`. */
const ARRAY = /(?:\s*\[\d*\])+$/;

/**
 * The type without its numbers, in upper case: `timestamp(3) with time zone` gives `TIMESTAMP WITH TIME ZONE`.
 * Nor what `arrayDimensions` and `isUnsigned` tell: `int(10) unsigned` gives `INT`, `text[]` gives `TEXT`.
 */
export function baseType(sqlType: string): string {
  return sqlType.trim().replace(ARRAY, "").toUpperCase().replace(/\(.*\)/, " ").replace(/\b(?:UNSIGNED|ZEROFILL)\b/g, " ").replace(/\s+/g, " ").trim();
}

/** 0 for a type that is not an array, 2 for `integer[][]`. */
export function arrayDimensions(sqlType: string): number {
  return ARRAY.exec(sqlType.trim())?.[0].match(/\[/g)?.length ?? 0;
}

/** What each element of an array is: `varchar(20)[]` gives `varchar(20)`. */
export function elementType(sqlType: string): string {
  return sqlType.trim().replace(ARRAY, "");
}

export function isUnsigned(sqlType: string): boolean {
  return /\bunsigned\b/i.test(sqlType.replace(/\(.*\)/, " "));
}

/** The values of `ENUM('a','it''s')`; undefined when the type lists none, as `ENUM(Status)`. */
export function enumValues(sqlType: string): string[] | undefined {
  const list = /^enum\s*\((\s*'.*)\)$/is.exec(sqlType.trim())?.[1];
  return list?.match(/'(?:[^']|'')*'/g)?.map((value) => value.slice(1, -1).replace(/''/g, "'"));
}

/** Whether the database gives the next number itself: a serial type, `AUTO_INCREMENT`, an identity. */
export function isAutoIncrement(field: DBField): boolean {
  const base = baseType(field.type);
  if (/^(?:SMALL|BIG)?SERIAL$/.test(base) || base.includes("AUTO_INCREMENT")) return true;
  return isGeneratedMarker(field.default) && isIntegerType(field.type);
}

export function isIntegerType(sqlType: string): boolean {
  return /^(?:(?:TINY|SMALL|MEDIUM|BIG)?INT|INTEGER|INT[248])$/.test(baseType(sqlType));
}

/** The default of an array as SQL: the parsers drop its quotes. */
export function arrayDefault(field: DBField): string | undefined {
  return field.default?.startsWith("{") ? `'${field.default}'` : field.default || undefined;
}

/** The text of a default written with its type, as pg_dump writes all of them: `'it''s new'::text` gives `it's new`. */
export function castText(sqlDefault: string): string | undefined {
  return /^'((?:[^']|'')*)'\s*::/.exec(sqlDefault)?.[1]!.replace(/''/g, "'");
}

export function isEmptyArray(sqlDefault: string): boolean {
  return /^'\{\}'(?:\s*::.*)?$/.test(sqlDefault);
}

/** Default markers meaning "the database generates this value" (Kysely `Generated<>`, Prisma `autoincrement()`). */
export function isGeneratedMarker(value: string | undefined): boolean {
  return /^\s*(?:auto|autoincrement\(\))\s*$/i.test(value ?? "");
}

/** Indexes on plain columns: one on an expression such as `lower(email)` names no column of the table. */
export function columnIndexes(table: DBTable): DBIndex[] {
  const names = new Set(table.fields.map((f) => f.name));
  return table.indexes.filter((idx) => idx.columns.length > 0 && idx.columns.every((c) => names.has(c)));
}

/** The actions of a foreign key, those that the schema states only. */
export function statedActions(field: { references?: ReferentialActions }): { event: "onDelete" | "onUpdate"; action: string }[] {
  return (["onDelete", "onUpdate"] as const).flatMap((event) => {
    const action = field.references?.[event];
    return action ? [{ event, action }] : [];
  });
}
