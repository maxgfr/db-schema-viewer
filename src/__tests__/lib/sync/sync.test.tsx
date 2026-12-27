// This browser, with its real database and an open project, and another device that only holds
// records, on one storage in memory: what localkeep really asks of the adapter.
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { Adapter } from "localkeep";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useProjectSession } from "@/hooks/use-project-session";
import { createProject, type Project } from "@/lib/project/project";
import { deleteDiagram, listDiagrams, loadProject, readStoredProjects, resetProjectStorageForTests, resolveSharedProject, saveProject } from "@/lib/storage/project-storage";
import type { SharedProject } from "@/lib/sync/records";

const files = new Map<string, { content: string; sha: string }>();
let version = 0;
const storage = vi.hoisted(() => ({ fetch: async (_url: string, _init: RequestInit): Promise<Response> => new Response() }));
storage.fetch = async (url, { method = "GET", body }) => {
  const path = decodeURIComponent(new URL(url).pathname);
  if (!path.includes("/contents/")) return Response.json({ private: true, permissions: { push: true } });
  const file = files.get(path);
  if (method === "GET") return file ? Response.json({ type: "file", size: file.content.length, encoding: "base64", ...file }) : Response.json({}, { status: 404 });
  const { sha, content } = JSON.parse(String(body)) as { sha?: string; content: string };
  if (sha !== file?.sha) return Response.json({}, { status: 409 });
  files.set(path, { content, sha: `v${(version += 1)}` });
  return Response.json({});
};
// Only when asked.
vi.mock("localkeep", async (original) => {
  const real = await original<typeof import("localkeep")>();
  const locks = () => {
    const last = new Map<string, Promise<unknown>>();
    return {
      request: (name: string, _options: unknown, work: (lock: unknown) => unknown) => {
        const run = () => work({ name });
        const turn = (last.get(name) ?? Promise.resolve()).then(run, run);
        last.set(name, turn);
        return turn;
      },
    } as unknown as LockManager;
  };
  return {
    ...real,
    createKeep: (options: Parameters<typeof real.createKeep>[0], database: IDBFactory = indexedDB) =>
      real.createKeep(options, {
        indexedDB: database, locks: locks(), channel: undefined,
        fetch: ((url: string, init: RequestInit) => storage.fetch(url, init)) as typeof fetch,
        rest: async () => {}, later: () => () => {},
      }),
  };
});
vi.mock("localkeep/panel", () => ({ mountPanel: () => () => {}, registerMessages: () => {} }));

type Keep = (typeof import("@/lib/sync/sync"))["keep"];
const { keep, adapter, countDamaged } = await import("@/lib/sync/sync");
const { createKeep } = (await import("localkeep")) as unknown as { createKeep: (o: { adapter: Adapter }, d: IDBFactory) => Keep };
const TARGET = { kind: "github", repo: "me/data", token: "T" } as const;
const ok = async (result: ReturnType<Keep["sync"]>) => expect(await result).toMatchObject({ status: "done" });
const syncHere = () => act(() => ok(keep.sync()));

/** The other device. */
const phone = new Map<string, SharedProject>();
let phoneKeep: Keep;
const connectPhone = (database = new IDBFactory()) => createKeep({
  adapter: {
    app: "db-schema-viewer", schema: 1,
    read: () => new Map(phone),
    apply: ({ put, remove }) => {
      for (const [key, value] of put) phone.set(key, value as SharedProject);
      for (const key of remove) phone.delete(key);
    },
  },
}, database);

const field = (id: string) => ({ id, name: id, type: "INT", primaryKey: true, unique: false, nullable: false, isForeignKey: false });
const table = (id: string, x = 0) => ({ id, name: id, fields: [field(`${id}-id`)], indexes: [], x, y: 0, isView: false });
const project = (id: string, change: Partial<Project> = {}): Project => ({
  ...createProject({ id, name: id, databaseType: "postgresql", tables: [table("users"), table("posts", 300)], relationships: [], createdAt: "2026-01-01T00:00:00.000Z", sourceContent: `url = "postgresql://admin:secret@db/${id}"` }),
  updatedAt: "2026-01-02T00:00:00.000Z",
  ...change,
});
const note = (id: string, text: string) => ({ id, text, x: 0, y: 0, color: "0" });
const names = async () => (await listDiagrams()).map(({ name }) => name).sort();
const onPhone = (id: string) => phone.get(`projects/${id}`);
async function phoneChanges(id: string, change: Partial<SharedProject> | undefined) {
  if (change) phone.set(`projects/${id}`, { ...onPhone(id)!, ...change });
  else phone.delete(`projects/${id}`);
  await ok(phoneKeep.sync());
}
/** Shop, blog and library, on both devices. */
async function shared() {
  for (const id of ["shop", "blog", "library"]) await saveProject(project(id));
  await ok(keep.configure(TARGET));
  await ok(phoneKeep.useSetupCode(await keep.setupCode()));
  expect(phone.size).toBe(3);
}
async function open(id: string, options = {}) {
  const { result } = renderHook(() => useProjectSession(options));
  await act(async () => { await result.current.openProject((await loadProject(id))!); await result.current.flush(); });
  return result;
}

beforeEach(async () => {
  await keep.forget();
  await resetProjectStorageForTests();
  // The database of localkeep stays the one it opened
  await new Promise<void>((resolve) => { const q = indexedDB.deleteDatabase("db-schema-viewer-projects"); q.onsuccess = q.onerror = () => resolve(); });
  localStorage.clear();
  sessionStorage.clear();
  files.clear();
  phone.clear();
  phoneKeep = connectPhone();
});
afterEach(async () => { cleanup(); await phoneKeep.close(); });

it("shares the projects without their source, and changes nothing of what is stored", async () => {
  await saveProject(project("shop"));
  const stored = await readStoredProjects();
  await shared();
  await ok(keep.sync());
  expect((await readStoredProjects()).get("shop")).toEqual(stored.get("shop"));
  expect(JSON.stringify([...phone])).not.toMatch(/secret|viewSettings|updatedAt/);
});

it("keeps the source and the view of this device under what comes, without opening the project again", async () => {
  await shared();
  const session = await open("shop");
  act(() => session.current.updateProject({ viewSettings: { coloredEdges: true } }));
  await act(async () => { await session.current.flush(); });
  const key = session.current.sessionKey;
  await phoneChanges("shop", { annotations: [note("a", "From the phone")] });
  await syncHere();
  expect(session.current.project).toMatchObject({ annotations: [{ text: "From the phone" }], viewSettings: { coloredEdges: true }, diagram: { sourceContent: expect.stringContaining("secret") } });
  expect(session.current.sessionKey).toBe(key);
  expect(await loadProject("shop")).toMatchObject({ annotations: [{ text: "From the phone" }], viewSettings: { coloredEdges: true }, diagram: { sourceContent: expect.stringContaining("secret") } });
});

it("sends what is on screen and not saved yet, merged with what comes", async () => {
  await shared();
  const session = await open("shop");
  await phoneChanges("shop", { annotations: [note("a", "From the phone")] });
  act(() => session.current.updateProject({ annotations: [note("b", "Typed just now")] }));
  await syncHere();
  await ok(phoneKeep.sync());
  const texts = (list: { text: string }[] | undefined) => list?.map(({ text }) => text).sort();
  for (const list of [session.current.project?.annotations, onPhone("shop")?.annotations]) expect(texts(list)).toEqual(["From the phone", "Typed just now"]);
  expect(await names()).toEqual(["blog", "library", "shop"]);
});

it("does not bring back a project that was only looked at, and says that it was deleted", async () => {
  await shared();
  const session = await open("shop");
  await phoneChanges("shop", undefined);
  act(() => session.current.updateProject({ viewSettings: { viewport: { x: 5, y: 5, zoom: 1 } } }));
  await syncHere();
  expect(session.current.saveStatus).toBe("deleted");
  expect(session.current.project?.diagram.name).toBe("shop");
  act(() => session.current.updateProject({ viewSettings: { viewport: { x: 9, y: 9, zoom: 1 } } }));
  await act(async () => { await session.current.flush(); });
  expect(session.current.saveStatus).toBe("deleted");
  window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(sessionStorage.getItem("db-schema-viewer:unsaved-project")).toBeNull();
  await syncHere();
  expect(await names()).toEqual(["blog", "library"]);
  await ok(phoneKeep.sync());
  expect(phone.size).toBe(2);
});

it("does not write a project again that was deleted since it was read, before this page heard of it", async () => {
  await shared();
  const read = (await loadProject("shop"))!;
  await deleteDiagram("shop");
  const { result } = renderHook(useProjectSession);
  await act(async () => { await result.current.openProject(read); await result.current.flush(); });
  expect(result.current.saveStatus).toBe("deleted");
  expect(await names()).toEqual(["blog", "library"]);
  act(() => result.current.keepDeleted());
  await act(async () => { await result.current.flush(); });
  expect(result.current.saveStatus).toBe("saved");
  expect(await names()).toEqual(["blog", "library", "shop"]);
});

it("keeps what is written on a project deleted elsewhere, before or after it hears of it", async () => {
  await shared();
  const [shop, blog] = [await open("shop"), await open("blog")];
  act(() => shop.current.updateProject({ annotations: [note("a", "Before")] }));
  await act(async () => { await shop.current.flush(); });
  phone.delete("projects/shop");
  await phoneChanges("blog", undefined);
  await syncHere();
  expect([shop.current.saveStatus, blog.current.saveStatus]).toEqual(["saved", "deleted"]);
  act(() => blog.current.updateProject({ annotations: [note("a", "After")] }));
  await act(async () => { await blog.current.flush(); });
  expect(blog.current.saveStatus).toBe("saved");
  await syncHere();
  await ok(phoneKeep.sync());
  expect([onPhone("shop"), onPhone("blog")].map((one) => one?.annotations[0]?.text)).toEqual(["Before", "After"]);
});

it("keeps two different projects under one id, and the open one follows its own", async () => {
  const theirs = project("shop", { annotations: [note("a", "Theirs")] });
  const { sourceContent: _source, ...diagram } = theirs.diagram;
  void _source;
  phone.set("projects/shop", { format: theirs.format, version: 1, annotations: theirs.annotations, diagram: { ...diagram, tables: [table("invoices")] } });
  await ok(phoneKeep.configure(TARGET));
  await saveProject(project("shop", { viewSettings: { coloredEdges: true } }));
  const onKeptApart = vi.fn();
  const session = await open("shop", { onKeptApart });
  await act(async () => ok(keep.useSetupCode(await phoneKeep.setupCode())));
  expect(onKeptApart).toHaveBeenCalledExactlyOnceWith("shop (2)");
  const mine = session.current.project!;
  expect(mine.diagram.tables).toHaveLength(2);
  await act(async () => { await session.current.flush(); });
  expect(await loadProject(mine.diagram.id)).toMatchObject({ viewSettings: { coloredEdges: true }, diagram: { name: "shop (2)", sourceContent: expect.stringContaining("secret") } });
  expect((await loadProject("shop"))?.diagram.tables[0]?.name).toBe("invoices");
  expect((await loadProject("shop"))?.diagram.sourceContent).toBeUndefined();
  await syncHere();
  await ok(phoneKeep.sync());
  expect(phone.size).toBe(2);
});

it("does not bring a project deleted in another tab back from the address, after a reload", async () => {
  await shared();
  const session = await open("shop");
  const shown = session.current.project!;
  await act(async () => { await deleteDiagram("shop"); });
  // This tab wrote it: a reload of the page finds its address, and nothing stored
  cleanup();
  sessionStorage.setItem("db-schema-viewer:stored-project", "shop");
  const { result } = renderHook(useProjectSession);
  await act(async () => { await result.current.openProject(await resolveSharedProject(structuredClone(shown), true)); await result.current.flush(); });
  expect(result.current.saveStatus).toBe("deleted");
  expect(await names()).toEqual(["blog", "library"]);
  await ok(keep.sync());
  await ok(phoneKeep.sync());
  expect(phone.size).toBe(2);
});

it("hears of what another tab deletes", async () => {
  await shared();
  const session = await open("shop");
  await new Promise<void>((resolve) => {
    const request = indexedDB.open("db-schema-viewer-projects");
    request.onsuccess = () => {
      const tx = request.result.transaction("projects", "readwrite");
      tx.objectStore("projects").delete("shop");
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
  });
  const other = new BroadcastChannel("db-schema-viewer:deleted");
  other.postMessage("shop");
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(session.current.saveStatus).toBe("deleted");
  });
  other.close();
});

it("opens a link again as a new project once its project was deleted in this tab", async () => {
  await shared();
  const session = await open("shop");
  const shown = session.current.project!;
  cleanup();
  await deleteDiagram("shop");
  const { result } = renderHook(useProjectSession);
  await act(async () => { await result.current.openProject(await resolveSharedProject(shown, false)); await result.current.flush(); });
  expect(result.current.saveStatus).toBe("saved");
});

it("saves a link that came for a project deleted elsewhere, unless the page is only loaded again", async () => {
  await shared();
  const session = await open("shop");
  const received = { ...session.current.project!, annotations: [note("a", "Updated")] };
  cleanup();
  await phoneChanges("shop", undefined);
  await syncHere();
  // This tab wrote it, before the link came
  sessionStorage.setItem("db-schema-viewer:stored-project", "shop");
  const { result } = renderHook(useProjectSession);
  await act(async () => { await result.current.openProject(await resolveSharedProject(received, false)); await result.current.flush(); });
  expect(result.current.saveStatus).toBe("saved");
  expect((await loadProject("shop"))?.annotations[0]?.text).toBe("Updated");
});

it("still offers to keep a deleted project after an edit that changes nothing", async () => {
  await shared();
  await phoneChanges("shop", { annotations: [note("a", "Same colour")] });
  await syncHere();
  const session = await open("shop");
  await phoneChanges("shop", undefined);
  await syncHere();
  act(() => session.current.updateProject(({ annotations }) => ({ annotations: annotations.map((one) => ({ ...one })) })));
  await act(async () => { await session.current.flush(); });
  expect(session.current.saveStatus).toBe("deleted");
});

it("tells the other tabs what replacing everything by a file removed, without a storage too", async () => {
  await saveProject(project("blog"));
  const file = await keep.exportFile();
  await saveProject(project("shop"));
  const heard: unknown[] = [];
  const other = new BroadcastChannel("db-schema-viewer:deleted");
  other.onmessage = ({ data }) => heard.push(data);
  await keep.importFile(file, { mode: "replace" });
  await vi.waitFor(() => expect(heard).toEqual(["shop"]));
  other.close();
});

it("does not bring back what another tab removed, without a storage", async () => {
  await saveProject(project("shop"));
  const session = await open("shop");
  await deleteDiagram("shop");
  const other = new BroadcastChannel("db-schema-viewer:deleted");
  other.postMessage("shop");
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(session.current.saveStatus).toBe("deleted");
  });
  other.close();
  act(() => session.current.updateProject({ viewSettings: { coloredEdges: true } }));
  await act(async () => { await session.current.flush(); });
  expect(await names()).toEqual([]);
});

it("does not bring a deleted project back with a view that was not saved before a reload", async () => {
  await shared();
  const session = await open("shop");
  act(() => session.current.updateProject({ viewSettings: { viewport: { x: 5, y: 5, zoom: 1 } } }));
  window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const stash = sessionStorage.getItem("db-schema-viewer:unsaved-project")!;
  expect(stash).toContain("viewport");
  await act(async () => { await session.current.flush(); });
  cleanup();
  await deleteDiagram("shop");
  await resetProjectStorageForTests();
  sessionStorage.setItem("db-schema-viewer:unsaved-project", stash);
  expect(await names()).toEqual(["blog", "library"]);
});

it("does not bring a deleted project back with its view once sync is off", async () => {
  await shared();
  const session = await open("shop");
  await phoneChanges("shop", undefined);
  await syncHere();
  expect(session.current.saveStatus).toBe("deleted");
  await keep.disconnect();
  act(() => session.current.updateProject({ viewSettings: { coloredEdges: true } }));
  await act(async () => { await session.current.flush(); });
  expect(await names()).toEqual(["blog", "library"]);
});

it("does not bring back a deleted project whose source had no room", async () => {
  await shared();
  await saveProject(project("huge"));
  const session = await open("huge");
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    if (this.name === "projects" && JSON.stringify(value).includes("sourceContent")) throw new DOMException("Full", "QuotaExceededError");
    return put.call(this, value, key);
  });
  act(() => session.current.updateProject({ annotations: [note("a", "More")] }));
  await act(async () => { await session.current.flush(); });
  expect(session.current.saveStatus).toBe("saved");
  await deleteDiagram("huge");
  act(() => session.current.updateProject({ viewSettings: { coloredEdges: true } }));
  await act(async () => { await session.current.flush(); });
  vi.restoreAllMocks();
  expect(await names()).toEqual(["blog", "library", "shop"]);
});

it("does not say that it synced what the editor could not save", async () => {
  await shared();
  const session = await open("shop");
  const failing = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore) {
    throw new DOMException("Broken", "UnknownError");
  });
  act(() => session.current.updateProject({ annotations: [note("a", "Not saved")] }));
  let refused = false;
  await act(async () => { try { await adapter.read(); } catch { refused = true; } });
  failing.mockRestore();
  expect(refused).toBe(true);
  expect(session.current.saveStatus).toBe("error");
  await syncHere();
  await ok(phoneKeep.sync());
  expect(onPhone("shop")?.annotations[0]?.text).toBe("Not saved");
});

it("does not give a new schema the source and the filters of the one it replaces", async () => {
  await shared();
  const session = await open("shop");
  act(() => session.current.updateProject({ viewSettings: { filters: { search: "", namespace: null, focusTableId: "posts" } } }));
  const { diagram } = onPhone("shop")!;
  await phoneChanges("shop", { diagram: { ...diagram, tables: [table("users")] } });
  await syncHere();
  await act(async () => { await session.current.flush(); });
  for (const one of [session.current.project, await loadProject("shop")]) {
    expect(one?.diagram.tables).toHaveLength(1);
    expect([one?.diagram.sourceContent, one?.viewSettings.filters]).toEqual([undefined, undefined]);
  }
});

it("does not open a project that lost its notes: saved again, it would delete them elsewhere", async () => {
  await shared();
  await phoneChanges("shop", { annotations: [note("a", "From the phone")] });
  await syncHere();
  await new Promise<void>((resolve) => {
    const request = indexedDB.open("db-schema-viewer-projects");
    request.onsuccess = () => {
      const tx = request.result.transaction("projects", "readwrite");
      const { annotations: _notes, ...damaged } = project("shop");
      void _notes;
      tx.objectStore("projects").put(damaged, "shop");
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
  });
  expect(await loadProject("shop")).toBeNull();
  expect(await names()).toHaveLength(3);
  await syncHere();
  await ok(phoneKeep.sync());
  expect(onPhone("shop")?.annotations).toHaveLength(1);
});

it("neither sends nor deletes elsewhere a project it cannot read, connected again too", async () => {
  await shared();
  await new Promise<void>((resolve) => {
    const request = indexedDB.open("db-schema-viewer-projects");
    request.onsuccess = () => {
      const tx = request.result.transaction("projects", "readwrite");
      const { annotations: _notes, ...damaged } = project("shop");
      void _notes;
      tx.objectStore("projects").put(damaged, "shop");
      tx.objectStore("projects").put({ version: 1 }, "blog");
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
  });
  await phoneChanges("shop", { annotations: [note("a", "From the phone")] });
  const code = await keep.setupCode();
  await syncHere();
  await keep.disconnect();
  await ok(keep.useSetupCode(code));
  expect(countDamaged()).toBe(2);
  expect((await readStoredProjects()).get("blog")).toEqual({ version: 1 });
  await ok(phoneKeep.sync());
  expect(phone.size).toBe(3);
  expect(onPhone("shop")?.annotations).toHaveLength(1);
});

it("refuses to sync when the database cannot be read", async () => {
  await shared();
  await resetProjectStorageForTests();
  const failing = vi.spyOn(IDBObjectStore.prototype, "getAll").mockImplementation(() => { throw new DOMException("Broken", "UnknownError"); });
  await expect(async () => adapter.read()).rejects.toThrow();
  failing.mockRestore();
  await ok(phoneKeep.sync());
  expect(phone.size).toBe(3);
});

it("leaves alone what a later version wrote and this one cannot read", async () => {
  await shared();
  phone.set("projects/graph", { ...onPhone("shop")!, diagram: { ...onPhone("shop")!.diagram, id: "graph", databaseType: "neo4j" as "generic" } });
  await phoneChanges("shop", { annotations: [note("a", "From the phone")] });
  await syncHere();
  await syncHere();
  expect(await names()).toEqual(["blog", "library", "shop"]);
  expect((await loadProject("shop"))?.annotations).toHaveLength(1);
  await ok(phoneKeep.sync());
  expect(phone.size).toBe(4);
});

it("writes nothing once it is stopped", async () => {
  await shared();
  const stop = new AbortController();
  stop.abort();
  await expect(async () => adapter.apply({ put: new Map(), remove: ["projects/shop"], expected: new Map([["projects/shop", onPhone("shop")]]), signal: stop.signal })).rejects.toThrow();
  expect(await names()).toHaveLength(3);
});

it("takes everything the version before stored, a diagram older than projects included", async () => {
  const before = JSON.parse(readFileSync("e2e/fixtures/storage-before-sync.json", "utf8")) as Record<"projects" | "entries", Record<string, unknown>>;
  await listDiagrams();
  await new Promise<void>((resolve) => {
    const request = indexedDB.open("db-schema-viewer-projects");
    request.onsuccess = () => {
      const tx = request.result.transaction(["projects", "entries"], "readwrite");
      for (const store of ["projects", "entries"] as const) for (const [id, value] of Object.entries(before[store])) tx.objectStore(store).put(value, id);
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
  });
  await ok(keep.configure(TARGET));
  await ok(phoneKeep.useSetupCode(await keep.setupCode()));
  expect([...phone.values()].map(({ diagram }) => diagram.name).sort()).toEqual(["Old library", "blog", "shop"]);
  expect(Object.fromEntries(await readStoredProjects())).toEqual(before.projects);
});
