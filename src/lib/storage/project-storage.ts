import { z } from "zod";
import { Diagram as DiagramSchema, encodeState, generateId, type Diagram } from "db-schema-toolkit";
import { createProject, ProjectSchema, type Project } from "@/lib/project/project";
import { deleteChallengeHistory, pruneChallengeHistory } from "@/lib/storage/challenge-history";
import { announceDeleted, sync } from "@/lib/sync/switch";

/*
 * Projects live in IndexedDB. localStorage is a single ~5 MB quota per origin: too small for whole
 * projects with their source, and at the old address, maxgfr.github.io, shared by every project
 * page of the account, so another site can fill it.
 */
const DB_NAME = "db-schema-viewer-projects";
/** id → project record (a versioned project, or a diagram saved by an older version). */
const RECORDS = "projects";
/** id → metadata for the recent list, written in the same transaction as the record. */
const ENTRIES = "entries";

/**
 * A project the page could not finish saving before it went (a reload right after an edit):
 * written synchronously for this tab, moved to IndexedDB on the next start.
 */
const UNSAVED_KEY = "db-schema-viewer:unsaved-project";

/**
 * With sync only: the id of the project that this tab stored last. Its address holds it too, and a
 * reload must not take a project deleted meanwhile for a new one.
 */
const STORED_KEY = "db-schema-viewer:stored-project";

/** Where versions before IndexedDB kept projects: copied once, then removed. */
const LEGACY_RECORD_PREFIX = "db-schema-viewer-diagram-";
const LEGACY_INDEX_KEY = "db-schema-viewer-diagrams";

const StoredDiagramSchema = z.object({
  id: z.string(),
  name: z.string(),
  databaseType: z.string(),
  tableCount: z.number(),
  updatedAt: z.string(),
});
export type StoredDiagram = z.infer<typeof StoredDiagramSchema>;

export interface SaveResult {
  /** The source code did not fit in storage; the rest of the project was saved. */
  sourceDropped: boolean;
  /** Another tab changed the project meanwhile: this version was saved under a new id, as this copy. */
  copy?: Project;
  /** Another tab changed the project and this one only its view: nothing was written, this is the stored project. */
  newer?: Project;
  /** Synced projects only: it was deleted meanwhile and this tab changed only its view, so nothing was written. */
  deleted?: boolean;
}

function toEntry(project: Project): StoredDiagram {
  const d = project.diagram;
  return { id: d.id, name: d.name, databaseType: d.databaseType,
    tableCount: d.tables.length, updatedAt: project.updatedAt ?? d.updatedAt ?? d.createdAt };
}

export function parseRecord(data: unknown): Project | null {
  try {
    // Legacy diagrams become projects on their next successful save.
    return data && typeof data === "object" && "version" in data
      ? ProjectSchema.parse(data)
      : createProject(DiagramSchema.parse(data));
  } catch {
    return null;
  }
}

/**
 * False for a project that lost its notes or a table its place: read with the defaults of the
 * schema, it would look as if someone had deleted them. Only a diagram saved before projects
 * existed has neither notes nor a version.
 */
export function isWhole(data: unknown): boolean {
  if (typeof data !== "object" || data === null || !("version" in data)) return true;
  const { annotations, diagram } = data as { annotations?: unknown; diagram?: { tables?: unknown } };
  const tables = diagram?.tables;
  return Array.isArray(annotations) && Array.isArray(tables)
    && tables.every((table: { x?: unknown; y?: unknown }) => typeof table?.x === "number" && typeof table.y === "number");
}
/** A record that is not whole, saved again as it reads, would delete what it lost on the other devices. */
function parseStored(data: unknown): Project | null {
  return sync.isSetUp() && !isWhole(data) ? null : parseRecord(data);
}

export function isQuotaExceeded(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || code === 22;
}

/* ---------- IndexedDB ---------- */

function completion(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new DOMException("Transaction aborted", "AbortError"));
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let opening: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (opening) return opening;
  const attempt = (async () => {
    if (typeof indexedDB === "undefined") throw new Error("IndexedDB unavailable");
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(RECORDS);
      request.result.createObjectStore(ENTRIES);
    };
    const db = await result(request);
    db.onversionchange = () => {
      db.close();
      if (opening === attempt) opening = null;
    };
    // A failed copy leaves the old records in place, to be copied on the next start.
    await migrateFromLocalStorage(db).catch(() => {});
    await recoverUnsaved(db).catch(() => {});
    await pruneOrphanedHistory(db).catch(() => {});
    return db;
  })();
  opening = attempt;
  // A failure is not cached: the next call tries again.
  attempt.catch(() => { if (opening === attempt) opening = null; });
  return attempt;
}

/**
 * Copies the projects older versions kept in localStorage, then removes them there (those keys are
 * this app's own). A project already in IndexedDB is never overwritten, so running it again, or in
 * two tabs at once, is harmless. An unreadable record is left where it is.
 */
async function migrateFromLocalStorage(db: IDBDatabase): Promise<void> {
  const legacy: { key: string; data: unknown; project: Project }[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(LEGACY_RECORD_PREFIX)) continue;
      let data: unknown;
      try { data = JSON.parse(localStorage.getItem(key) ?? ""); } catch { continue; }
      const project = parseRecord(data);
      if (project?.diagram.id === key.slice(LEGACY_RECORD_PREFIX.length)) legacy.push({ key, data, project });
    }
  } catch {
    return; // localStorage blocked: nothing to read.
  }
  if (legacy.length) {
    const tx = db.transaction([RECORDS, ENTRIES], "readwrite");
    const done = completion(tx);
    const keepExisting = (request: IDBRequest) => {
      // ConstraintError: this id is already in IndexedDB. Keep that copy, go on with the others.
      request.onerror = (event) => { event.preventDefault(); event.stopPropagation(); };
    };
    for (const { data, project } of legacy) {
      keepExisting(tx.objectStore(RECORDS).add(data, project.diagram.id));
      keepExisting(tx.objectStore(ENTRIES).add(toEntry(project), project.diagram.id));
    }
    await done;
  }
  try {
    for (const { key } of legacy) localStorage.removeItem(key);
    localStorage.removeItem(LEGACY_INDEX_KEY);
  } catch {
    // Removed on the next start.
  }
}

/** What this tab knows of the stored project: when it was saved, and whether its own changes go beyond the view. */
interface Base {
  updatedAt: string;
  changes(stored: Project): { stored: boolean; own: boolean };
  /** The project was stored, and what this tab has is no different: written again, it would undo a deletion. */
  isOnlySeen?: boolean;
}

/** Projects as this tab read them from storage, or wrote them there. */
const knownStored = new WeakSet<Project>();
function known(project: Project): Project {
  knownStored.add(project);
  return project;
}

function noteStored(id: string): void {
  if (!sync.isSetUp()) return;
  try { sessionStorage.setItem(STORED_KEY, id); } catch { /* blocked */ }
}
function wasStored(id: string): boolean {
  try { return sync.isSetUp() && sessionStorage.getItem(STORED_KEY) === id; } catch { return false; }
}

/** Reads and writes in one transaction, so that two tabs cannot both believe that nothing changed. */
async function writeTo(db: IDBDatabase, project: Project, base?: Base): Promise<Omit<SaveResult, "sourceDropped"> & { isNew?: boolean }> {
  const tx = db.transaction([RECORDS, ENTRIES], "readwrite");
  const done = completion(tx);
  const id = project.diagram.id;
  let copy: Project | undefined;
  let isNew = false;
  if (base) {
    isNew = (await result(tx.objectStore(RECORDS).getKey(id))) === undefined;
    if (isNew && base.isOnlySeen) return { deleted: true };
    const entry = StoredDiagramSchema.safeParse(await result(tx.objectStore(ENTRIES).get(id))).data;
    // The dates differ after each save of another tab; its content only when it changed more than the view
    const stored = entry && entry.updatedAt !== base.updatedAt ? parseStored(await result(tx.objectStore(RECORDS).get(id))) : null;
    if (stored && !sameContent(stored, project)) {
      const changed = base.changes(stored);
      if (changed.stored && !changed.own) return { newer: stored };
      if (changed.stored) copy = numbered(fork(project));
    }
  }
  const written = copy ?? project;
  tx.objectStore(RECORDS).put(written, written.diagram.id);
  tx.objectStore(ENTRIES).put(toEntry(written), written.diagram.id);
  await done;
  return copy ? { copy } : { isNew };
}

async function write(project: Project, base?: Project): Promise<Omit<SaveResult, "sourceDropped">> {
  const { isNew, ...written } = await writeTo(await openDatabase(), project, base && {
    updatedAt: toEntry(base).updatedAt,
    changes: (stored) => ({ stored: !sameContent(stored, base), own: !sameContent(project, base) }),
    isOnlySeen: sync.isSetUp() && knownStored.has(base) && sameContent(project, base),
  });
  if (!written.newer && !written.deleted) {
    noteStored(known(written.copy ?? project).diagram.id);
    // A project only looked at has nothing to send
    if (!base || isNew || written.copy || project.diagram !== base.diagram || project.annotations !== base.annotations) sync.changed();
  }
  // Saved for real: an older copy stashed while the page was leaving is obsolete.
  try {
    const stashed = readStash();
    if (stashed && stashed.project.diagram.id === project.diagram.id && toEntry(stashed.project).updatedAt > toEntry(project).updatedAt) {
      // Newer than this save, which it follows
      if (!written.copy && !written.newer && !written.deleted) sessionStorage.setItem(UNSAVED_KEY, JSON.stringify({ ...stashed, base: toEntry(project).updatedAt }));
    } else sessionStorage.removeItem(UNSAVED_KEY);
  } catch { /* blocked: nothing was stashed */ }
  return written;
}

/** Drops the challenge history of diagrams deleted before deleting one removed it too. */
async function pruneOrphanedHistory(db: IDBDatabase): Promise<void> {
  const ids = new Set((await result(db.transaction(RECORDS, "readonly").objectStore(RECORDS).getAllKeys())).map(String));
  // Projects still waiting in localStorage (a copy that failed) keep their history too.
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(LEGACY_RECORD_PREFIX)) ids.add(key.slice(LEGACY_RECORD_PREFIX.length));
    }
  } catch {
    return; // Unreadable: prune nothing rather than guess.
  }
  pruneChallengeHistory(ids);
}

interface Stash {
  project: Project;
  /** When the project that this tab had opened or last saved was written. */
  base?: string;
  /** Whether it differs from that one by more than its view. */
  changed?: boolean;
  /** Whether that one was in storage. */
  isStored?: boolean;
}

/** Older versions stashed the project alone. */
function readStash(): Stash | null {
  const raw = sessionStorage.getItem(UNSAVED_KEY);
  if (raw === null) return null;
  try {
    const data = JSON.parse(raw);
    const project = parseRecord(data?.project ?? data);
    return project && (data.project ? { ...data, project } : { project });
  } catch {
    return null;
  }
}

/** id → id of the copy that kept what this tab had not saved before a reload. */
const recoveredCopies = new Map<string, string>();

/** Keeps the stashed project unless IndexedDB already holds a newer copy. */
async function recoverUnsaved(db: IDBDatabase): Promise<void> {
  let stash: Stash | null;
  try { stash = readStash(); } catch { return; }
  if (stash) {
    const { project, base, changed, isStored } = stash;
    const id = project.diagram.id;
    const stored = parseRecord(await result(db.transaction(RECORDS, "readonly").objectStore(RECORDS).get(id)));
    if (base !== undefined) {
      const { copy } = await writeTo(db, project, { updatedAt: base, changes: () => ({ stored: true, own: changed !== false }), isOnlySeen: sync.isSetUp() && isStored && changed === false });
      if (copy) recoveredCopies.set(id, copy.diagram.id);
    } else if (!stored || (project.updatedAt ?? "") > (stored.updatedAt ?? "")) await writeTo(db, project);
  }
  try { sessionStorage.removeItem(UNSAVED_KEY); } catch { /* removed on the next start */ }
}

async function removeEntry(id: string): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(ENTRIES, "readwrite");
  const done = completion(tx);
  tx.objectStore(ENTRIES).delete(id);
  await done;
}

/* ---------- API ---------- */

/**
 * Synchronously keeps a project whose save cannot finish before the page goes, for this tab
 * only; the next start saves it. `base` is the project as this tab opened or last saved it.
 * False when it did not fit.
 */
export function stashUnsavedProject(project: Project, base?: Project): boolean {
  try {
    const stash: Stash = { project, ...(base && { base: toEntry(base).updatedAt, changed: !sameContent(project, base), isStored: knownStored.has(base) }) };
    sessionStorage.setItem(UNSAVED_KEY, JSON.stringify(stash));
    return true;
  } catch {
    return false;
  }
}

/**
 * One atomic record per project. Validation happens on import and load, not on every autosave.
 * When storage is full, the project is saved again without its source code. Rejects when the
 * project could not be stored.
 *
 * `base` is the project as this tab opened or last saved it. With it, a project that another tab
 * changed since is never overwritten: see `copy` and `newer`.
 */
export async function saveProject(project: Project, base?: Project): Promise<SaveResult> {
  try {
    return { sourceDropped: false, ...(await write(project, base)) };
  } catch (error) {
    if (!isQuotaExceeded(error) || project.diagram.sourceContent === undefined) throw error;
    const written = await write({ ...project, diagram: { ...project.diagram, sourceContent: undefined } }, base);
    if (!written.newer && !written.deleted) known(project);
    return { sourceDropped: true, ...written };
  }
}
export async function saveDiagram(diagram: Diagram): Promise<void> {
  const existing = await loadProject(diagram.id);
  await saveProject({ ...(existing ?? createProject(diagram)), diagram });
}
async function readRecord(id: string): Promise<unknown> {
  const db = await openDatabase();
  return result(db.transaction(RECORDS, "readonly").objectStore(RECORDS).get(id));
}
export async function loadProject(id: string): Promise<Project | null> {
  let data: unknown;
  try {
    data = await readRecord(id);
  } catch {
    return null;
  }
  if (data === undefined) return null;
  const project = parseStored(data);
  if (project?.diagram.id === id) return known(project);
  // Unreadable record: drop it from the recent list, which never parses records.
  if (parseRecord(data)?.diagram.id !== id) await removeEntry(id).catch(() => {});
  return null;
}
export async function loadDiagram(id: string): Promise<Diagram | null> {
  return (await loadProject(id))?.diagram ?? null;
}
export async function deleteDiagram(id: string): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction([RECORDS, ENTRIES], "readwrite");
  const done = completion(tx);
  tx.objectStore(RECORDS).delete(id);
  tx.objectStore(ENTRIES).delete(id);
  await done;
  deleteChallengeHistory(id);
  // Its link, opened again in this tab, is a project like any other
  if (wasStored(id)) sessionStorage.removeItem(STORED_KEY);
  announceDeleted(id);
  sync.changed();
}
export async function listDiagrams(): Promise<StoredDiagram[]> {
  try {
    const db = await openDatabase();
    const entries = await result(db.transaction(ENTRIES, "readonly").objectStore(ENTRIES).getAll());
    return entries
      .flatMap((entry: unknown) => {
        const parsed = StoredDiagramSchema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch {
    return [];
  }
}

/* ---------- Sync (`src/lib/sync/`) ---------- */

/** The project as stored now, or "deleted"; null when that cannot be told. */
export async function lookUpProject(id: string): Promise<Project | "deleted" | null> {
  try {
    const data = await readRecord(id);
    if (data === undefined) return "deleted";
    const project = parseStored(data);
    return project?.diagram.id === id ? known(project) : null;
  } catch {
    return null;
  }
}

/** Every record as it is stored, by id. Rejects when they cannot be read: no record means that there is none. */
export async function readStoredProjects(): Promise<Map<string, unknown>> {
  const db = await openDatabase();
  const records = db.transaction(RECORDS, "readonly").objectStore(RECORDS);
  const [ids, values] = await Promise.all([result(records.getAllKeys()), result(records.getAll())]);
  return new Map(ids.map((id, i) => [String(id), values[i]]));
}

/**
 * Reads these records and writes what `decide` makes of them (undefined deletes one) in a single
 * transaction. Nothing is written, and the answer is false, when it returns nothing.
 */
export async function replaceStoredProjects(
  ids: string[],
  decide: (stored: Map<string, unknown>) => Map<string, Project | undefined> | undefined,
): Promise<boolean> {
  const db = await openDatabase();
  const tx = db.transaction([RECORDS, ENTRIES], "readwrite");
  const done = completion(tx);
  const [records, entries] = [tx.objectStore(RECORDS), tx.objectStore(ENTRIES)];
  try {
    const stored = new Map<string, unknown>();
    for (const id of ids) stored.set(id, await result(records.get(id)));
    const next = decide(stored);
    for (const [id, project] of next ?? []) {
      if (project) {
        records.put(project, id);
        entries.put(toEntry(project), id);
      } else {
        records.delete(id);
        entries.delete(id);
      }
    }
    await done;
    return next !== undefined;
  } catch (error) {
    done.catch(() => {});
    try { tx.abort(); } catch { /* already over */ }
    throw error;
  }
}

/** Closes the database and forgets it, as a page reload would (tests). */
export async function resetProjectStorageForTests(): Promise<void> {
  const current = opening;
  opening = null;
  if (current) (await current.catch(() => null))?.close();
}

/** A stored project comes back with its keys in the order of the schema: compare both that way. */
function normalized(project: Project): Project {
  return ProjectSchema.safeParse(project).data ?? project;
}
function sameDiagram(a: Project, b: Project): boolean {
  return encodeState(normalized(a).diagram) === encodeState(normalized(b).diagram);
}
/** The same schema, layout and notes; the view and the original source are not compared. */
export function sameContent(a: Project, b: Project): boolean {
  return a === b || (sameDiagram(a, b) && JSON.stringify(normalized(a).annotations) === JSON.stringify(normalized(b).annotations));
}
/** Whether two diagrams have the same tables, wherever they are: the source code of one is then that of the other. */
export function isSameSchema(a: Diagram, b: Diagram): boolean {
  const columns = ({ tables }: Diagram) => JSON.stringify(tables.map(({ id, fields }) => [id, ...fields.map((field) => field.id)]).sort());
  return columns(a) === columns(b);
}
function fork(project: Project): Project {
  return { ...project, diagram: { ...project.diagram, id: generateId() } };
}
/** "Shop" → "Shop (2)" → "Shop (3)": the recent list shows both versions. */
export function numbered(project: Project): Project {
  const [, name, number] = project.diagram.name.match(/^([\s\S]*?)(?: \((\d{1,2})\))?$/)!;
  return { ...project, diagram: { ...project.diagram, name: `${name} (${Number(number ?? 1) + 1})` } };
}

/**
 * An incoming project never silently overwrites a different local project with the same id, nor the
 * source of the same one: a project file leaves the data rows out of it.
 */
export async function withoutIdConflict(incoming: Project): Promise<Project> {
  const stored = await loadProject(incoming.diagram.id);
  if (!stored) return incoming;
  if (!sameContent(stored, incoming)) return fork(incoming);
  return known({ ...incoming, diagram: { ...incoming.diagram, sourceContent: stored.diagram.sourceContent ?? incoming.diagram.sourceContent } });
}

/**
 * A reload reopens the local copy of the link, or the copy that kept what was not saved in this
 * tab when another one changed the project; any other visit to a link whose id exists
 * locally with different content opens it under a new id. A link does not say when its project was
 * saved: without the date of the local one, the other tabs would not see that it changed.
 */
export async function resolveSharedProject(shared: Project, reload: boolean): Promise<Project> {
  const stored = await loadProject(shared.diagram.id);
  // Stored by this tab before a reload, it was deleted since: shown as such, and not saved
  if (!stored) return reload && wasStored(shared.diagram.id) ? known({ ...shared }) : { ...shared };
  const recovered = reload && recoveredCopies.get(shared.diagram.id);
  if (reload) return (recovered && (await loadProject(recovered))) || stored;
  // Only restore a source belonging to exactly the same shared schema and layout.
  const withSource = stored.diagram.sourceContent && sameDiagram(stored, shared)
    ? { ...shared, diagram: { ...shared.diagram, sourceContent: stored.diagram.sourceContent } }
    : shared;
  return sameContent(stored, shared) ? known({ ...withSource, updatedAt: stored.updatedAt }) : fork(withSource);
}
