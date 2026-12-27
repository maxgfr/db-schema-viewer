/**
 * What devices share: a record per project, with its schema, its layout and its notes.
 *
 * The rest stays on its device: the source code it was imported from, which can hold the address
 * and the password of a database; the view (zoom, filters, notation, colours), which changes when a
 * project is only looked at, as does the date of its last save.
 */
import { encodeState } from "db-schema-toolkit";
import { mergeJson } from "localkeep";
import { ProjectSchema, type Project } from "@/lib/project/project";
import { numbered, sameContent } from "@/lib/storage/project-storage";

export type SharedProject = Pick<Project, "format" | "version" | "diagram" | "annotations">;
type Diagram = Project["diagram"];
type Note = Project["annotations"][number];

const PREFIX = "projects/";
export const keyOf = (id: string): string => PREFIX + id;
export const idOf = (key: string): string => key.slice(PREFIX.length);
export const isProject = (key: string): boolean => key.startsWith(PREFIX);

export function sharedPart({ format, version, diagram, annotations }: Project): SharedProject {
  const schema = { ...diagram };
  delete schema.sourceContent;
  delete schema.updatedAt;
  return { format, version, diagram: schema, annotations };
}

/**
 * False for a project that lost its notes or a table its place: read with the defaults of the
 * schema, it would look as if someone had deleted them.
 */
export function isWhole(value: unknown): boolean {
  const { annotations, diagram } = value as { annotations?: unknown; diagram?: { tables?: unknown } };
  const tables = diagram?.tables;
  return Array.isArray(annotations) && Array.isArray(tables)
    && tables.every((table: { x?: unknown; y?: unknown }) => typeof table?.x === "number" && typeof table.y === "number");
}

/** A record as this version reads it; undefined when it cannot. */
export function readShared(key: string, value: unknown): SharedProject | undefined {
  const project = isWhole(value ?? {}) ? ProjectSchema.safeParse(value).data : undefined;
  return project && keyOf(project.diagram.id) === key ? sharedPart(project) : undefined;
}

const asProject = (shared: SharedProject): Project => ({ ...shared, viewSettings: {} });
/** With its keys in the order of the schema, for `equal`. */
const inOrder = (shared: SharedProject): SharedProject => sharedPart(ProjectSchema.parse(asProject(shared)));
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Whether two diagrams have the same tables, wherever they are: the source code of one is then that of the other. */
export function isSameSchema(a: Diagram, b: Diagram): boolean {
  const columns = ({ tables }: Diagram) => tables.map(({ id, fields }) => [id, ...fields.map((field) => field.id)]).sort();
  return equal(columns(a), columns(b));
}

/** Undefined when two share an id: nothing tells them apart then. */
function byId<T extends { id: string }>(list: readonly T[]): Map<string, T> | undefined {
  const items = new Map(list.map((item) => [item.id, item]));
  return items.size === list.length ? items : undefined;
}

/** What both changed is disputed: this device's stands. */
function pick<T>(base: T | undefined, mine: T, theirs: T): { value: T; disputed: boolean } {
  if (equal(mine, theirs) || (base !== undefined && equal(base, theirs))) return { value: mine, disputed: false };
  if (base !== undefined && equal(base, mine)) return { value: theirs, disputed: false };
  return { value: mine, disputed: true };
}

/** `disputed`: a table was moved on both sides. */
function mergeDiagrams(base: Diagram | undefined, mine: Diagram, theirs: Diagram): { diagram: Diagram; disputed: boolean } | undefined {
  const unplaced = (diagram: Diagram): Diagram => ({ ...diagram, tables: diagram.tables.map((table) => ({ ...table, x: 0, y: 0 })) });
  // Two schemas under one id, with nothing in common: joining their tables would make a third one.
  if (!base && encodeState(unplaced(mine)) !== encodeState(unplaced(theirs))) return undefined;
  const schema = mergeJson(base && unplaced(base), unplaced(mine), unplaced(theirs)) as Diagram | undefined;
  const [before, here, there] = [byId(base?.tables ?? []), byId(mine.tables), byId(theirs.tables)];
  if (!schema || !before || !here || !there) return undefined;

  const placeOf = (table: Diagram["tables"][number] | undefined) => table && { x: table.x, y: table.y };
  let disputed = false;
  const tables = schema.tables.map((table) => {
    const [from, my, their] = [before, here, there].map((side) => placeOf(side.get(table.id)));
    if (!my || !their) return { ...table, ...(my ?? their) };
    const place = pick(from, my, their);
    disputed ||= place.disputed;
    return { ...table, ...place.value };
  });
  return { diagram: { ...schema, tables }, disputed };
}

/**
 * Every note of both sides, but those one of them deleted. A note written on both becomes two, side
 * by side. `disputed`: a note was moved, or got another colour, on both sides.
 */
function mergeNotes(base: Note[], mine: Note[], theirs: Note[]): { notes: Note[]; disputed: boolean } | undefined {
  const [before, here, there] = [byId(base), byId(mine), byId(theirs)];
  if (!before || !here || !there) return undefined;
  const ids = new Set([...there.keys(), ...here.keys()]);
  const notes: Note[] = [];
  let disputed = false;
  for (const id of [...ids]) {
    const [from, my, their] = [before.get(id), here.get(id), there.get(id)];
    if (!my || !their) {
      const only = (my ?? their)!;
      // Deleted on one side: kept only when the other changed it.
      if (!from || !equal(from, only)) notes.push(only);
      continue;
    }
    const text = pick(from?.text, my.text, their.text);
    const place = pick(from && [from.x, from.y], [my.x, my.y], [their.x, their.y]);
    const color = pick(from?.color, my.color, their.color);
    disputed ||= place.disputed || color.disputed;
    const [x, y] = place.value as [number, number];
    const isTwo = text.disputed && my.text.trim() !== "" && their.text.trim() !== "";
    notes.push({ id, text: text.disputed && !isTwo ? my.text || their.text : text.value, x, y, color: color.value });
    if (!isTwo) continue;
    let number = 2;
    while (ids.has(`${id}-${number}`)) number++;
    ids.add(`${id}-${number}`);
    notes.push({ ...their, id: `${id}-${number}`, x: x + 24, y: y + 24 });
  }
  return { notes, disputed };
}

/**
 * A project changed on two devices. Undefined when one of the two layouts has to be chosen: one
 * version shows and the other is set aside, or, without a version in common, both are kept as
 * projects (`forkShared`). When that would hide what was written on a note, the notes of both are
 * kept instead, with this device's place for the tables that both moved.
 */
export function mergeShared(from: SharedProject | undefined, here: SharedProject, there: SharedProject): SharedProject | undefined {
  const [base, mine, theirs] = [from && inOrder(from), inOrder(here), inOrder(there)];
  if (sameContent(asProject(mine), asProject(theirs))) return theirs;
  const drawn = mergeDiagrams(base?.diagram, mine.diagram, theirs.diagram);
  const written = mergeNotes(base?.annotations ?? [], mine.annotations, theirs.annotations);
  if (!drawn || !written) return undefined;
  if (drawn.disputed || written.disputed) {
    const texts = (notes: Note[]) => notes.map(({ id, text }) => `${id} ${text}`).sort();
    if (!base || equal(texts(mine.annotations), texts(theirs.annotations))) return undefined;
  }
  const merged = { ...theirs, diagram: drawn.diagram, annotations: written.notes };
  return ProjectSchema.safeParse(asProject(merged)).success ? merged : undefined;
}

/** The same for projects on screen: `mine` keeps what is only of this device. */
export function mergeProjects(base: Project, mine: Project, theirs: Project): Project | undefined {
  const merged = mergeShared(sharedPart(base), sharedPart(mine), sharedPart(theirs));
  const source = mine.diagram.sourceContent;
  return merged && { ...mine, ...merged, diagram: { ...merged.diagram, ...(source !== undefined && { sourceContent: source }) } };
}

/** The version that leaves its id to the other goes on as a project of its own: "Shop (2)". */
export function forkShared(shared: SharedProject, seed: number): SharedProject {
  const { diagram, ...rest } = numbered(asProject(shared));
  return sharedPart({ ...rest, diagram: { ...diagram, id: `${diagram.id}-${seed.toString(36)}` } });
}

/** Whether `copy` is what `forkShared` made of `project`. */
export function isForkOf(copy: Project, project: Project): boolean {
  const { id, name } = project.diagram;
  return copy.diagram.id.startsWith(`${id}-`) && sameContent({ ...copy, diagram: { ...copy.diagram, id, name } }, project);
}
