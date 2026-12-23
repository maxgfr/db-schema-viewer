import type { DBEnum, Diagram } from "../domain";

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[\w$]+)`;
const NAME = String.raw`(?:(${IDENT})\s*\.\s*)?(${IDENT})`;
const TEXT = String.raw`'(?:[^']|'')*'`;

/** Not only at the start: a migration can create a type inside a `DO $$ … $$` block. */
const CREATE_ENUM = new RegExp(String.raw`\bCREATE\s+TYPE\s+${NAME}\s+AS\s+ENUM\s*\(\s*(${TEXT}(?:\s*,\s*${TEXT})*)\s*\)`, "gi");
const ADD_VALUE = new RegExp(String.raw`^ALTER\s+TYPE\s+${NAME}\s+ADD\s+VALUE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${TEXT})(?:\s+(BEFORE|AFTER)\s+(${TEXT}))?`, "i");
const RENAME_VALUE = new RegExp(String.raw`^ALTER\s+TYPE\s+${NAME}\s+RENAME\s+VALUE\s+(${TEXT})\s+TO\s+(${TEXT})`, "i");
const RENAME_TYPE = new RegExp(String.raw`^ALTER\s+TYPE\s+${NAME}\s+RENAME\s+TO\s+(${IDENT})`, "i");
const DROP_TYPE = new RegExp(String.raw`^DROP\s+TYPE\s+(?:IF\s+EXISTS\s+)?${NAME}`, "i");

/** `Status`, `public."Status"[]`, and the `ENUM(Status)` that a Prisma schema gives. */
const TYPE_NAME = new RegExp(String.raw`^(?:enum\s*\(\s*(\w+)\s*\)|${NAME})\s*((?:\[\d*\]\s*)*)$`, "i");

const unquoteName = (name: string) => (name.startsWith('"') ? name.slice(1, -1).replace(/""/g, '"') : name);
const unquoteText = (text: string) => text.slice(1, -1).replace(/''/g, "'");

/** Names are compared as written first, then without their case. */
function findEnum(enums: DBEnum[], name: string, schema?: string): DBEnum | undefined {
  const inSchema = enums.filter((e) => !schema || !e.schema || e.schema.toLowerCase() === schema.toLowerCase());
  return inSchema.find((e) => e.name === name) ?? inSchema.find((e) => e.name.toLowerCase() === name.toLowerCase());
}

/** The enum types that SQL statements leave in the database, once they have all run. */
export function readEnumTypes(statements: string[]): DBEnum[] {
  const enums: DBEnum[] = [];
  const named = (schema: string | undefined, name: string) => findEnum(enums, unquoteName(name), schema && unquoteName(schema));

  for (const stmt of statements) {
    if (!/\bTYPE\b/i.test(stmt)) continue;
    for (const [, schema, name, values] of stmt.matchAll(CREATE_ENUM)) {
      enums.push({
        name: unquoteName(name!),
        ...(schema && { schema: unquoteName(schema) }),
        values: values!.match(new RegExp(TEXT, "g"))!.map(unquoteText),
      });
    }

    const added = ADD_VALUE.exec(stmt);
    if (added) {
      const [, schema, name, text, place, neighbour] = added;
      const values = named(schema, name!)?.values;
      const value = unquoteText(text!);
      if (!values || values.includes(value)) continue;
      const next = neighbour ? values.indexOf(unquoteText(neighbour)) : -1;
      values.splice(next === -1 ? values.length : next + (/after/i.test(place!) ? 1 : 0), 0, value);
    }

    const renamedValue = RENAME_VALUE.exec(stmt);
    if (renamedValue) {
      const [, schema, name, from, to] = renamedValue;
      const values = named(schema, name!)?.values;
      const index = values?.indexOf(unquoteText(from!)) ?? -1;
      if (index !== -1) values![index] = unquoteText(to!);
    }

    const renamed = RENAME_TYPE.exec(stmt);
    const type = renamed && named(renamed[1], renamed[2]!);
    if (type) type.name = unquoteName(renamed[3]!);

    const dropped = DROP_TYPE.exec(stmt);
    const gone = dropped && named(dropped[1], dropped[2]!);
    if (gone) enums.splice(enums.indexOf(gone), 1);
  }
  return enums;
}

/** The enum type of the diagram that a column has, with the `[]` of an array of it. */
export function enumOfType(type: string, diagram: Diagram): { type: DBEnum; array: string } | undefined {
  if (!diagram.enums?.length) return undefined;
  const [, only, schema, name, array = ""] = TYPE_NAME.exec(type.trim()) ?? [];
  const written = only ?? name;
  const found = written && findEnum(diagram.enums, only ?? unquoteName(written), schema && unquoteName(schema));
  return found ? { type: found, array: array.replace(/\s+/g, "") } : undefined;
}

/** `'new'::public."Status"` gives `'new'`: the column has this type already. */
export function withoutCast(value: string | undefined): string | undefined {
  return value?.replace(/^('(?:[^']|'')*')\s*::.*$/s, "$1");
}
