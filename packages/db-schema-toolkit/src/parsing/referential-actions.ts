import type { ReferentialAction } from "../domain";
import type { ReferentialActions } from "./types";

const ACTIONS: Record<string, ReferentialAction> = {
  cascade: "CASCADE",
  setnull: "SET NULL",
  setdefault: "SET DEFAULT",
  restrict: "RESTRICT",
  noaction: "NO ACTION",
};

const SQL_CLAUSES = /^(?:\s*(?:MATCH\s+\w+|ON\s+(?:DELETE|UPDATE)\s+(?:SET\s+\w+|NO\s+ACTION|\w+)))+/i;

/** `SET NULL`, `set null` and `SetNull` alike. */
function toAction(value: string | undefined): ReferentialAction | undefined {
  return value === undefined ? undefined : ACTIONS[value.toLowerCase().replace(/[^a-z]/g, "")];
}

/** Only the actions that are stated: what a database does without one is its own matter. */
export function referentialActions(onDelete: string | undefined, onUpdate: string | undefined): ReferentialActions {
  const del = toAction(onDelete);
  const upd = toAction(onUpdate);
  return { ...(del && { onDelete: del }), ...(upd && { onUpdate: upd }) };
}

/** The `ON DELETE` and `ON UPDATE` clauses at the start of a text, which follows a `REFERENCES t (c)`. */
export function sqlActions(after: string): ReferentialActions {
  const clauses = SQL_CLAUSES.exec(after)?.[0] ?? "";
  const stated = (event: string) => new RegExp(String.raw`\bON\s+${event}\s+(SET\s+\w+|NO\s+ACTION|\w+)`, "i").exec(clauses)?.[1];
  return referentialActions(stated("DELETE"), stated("UPDATE"));
}

/** `onDelete: "CASCADE"` in the options of an ORM; the keys differ (`deleteRule`, DBML's `delete`). */
export function optionActions(options: string | undefined, onDelete = "onDelete", onUpdate = "onUpdate"): ReferentialActions {
  const stated = (key: string) =>
    options === undefined ? undefined : new RegExp(String.raw`\b(?:${key})\s*:\s*["'\`]?([A-Za-z][A-Za-z ]*)`).exec(options)?.[1];
  return referentialActions(stated(onDelete), stated(onUpdate));
}
