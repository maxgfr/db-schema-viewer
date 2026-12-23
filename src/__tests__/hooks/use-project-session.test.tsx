import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useProjectSession } from "@/hooks/use-project-session";
import { createProject } from "@/lib/project/project";
import { listDiagrams, loadProject, resetProjectStorageForTests } from "@/lib/storage/project-storage";
const project = createProject({ id: "a", name: "A", databaseType: "postgresql", tables: [], relationships: [], createdAt: "2026-01-01" });
beforeEach(async () => {
  await resetProjectStorageForTests();
  globalThis.indexedDB = new IDBFactory();
  sessionStorage.clear();
  // Only the autosave delay is faked: IndexedDB keeps its own scheduling.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

/** Lets the autosave timer fire and its save finish. */
const autosave = () => act(async () => {
  vi.advanceTimersByTime(500);
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
});
/** IndexedDB refuses every write, as a full disk or a blocked site would. */
const failWrites = () => vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("Full", "QuotaExceededError"); });

it("saves all changes together and restores notes and view", async () => {
  const { result } = renderHook(useProjectSession);
  await act(async () => { await result.current.openProject(project); });
  act(() => {
    result.current.updateProject({ annotations: [{ id: "note", text: "hello", x: 0, y: 1, color: "0" }] });
    result.current.updateProject({ viewSettings: { erdNotation: "chen" } });
  });
  expect(result.current.saveStatus).toBe("saving");
  await autosave();
  expect(result.current.saveStatus).toBe("saved");
  expect((await loadProject("a"))?.annotations[0]?.text).toBe("hello");
  expect((await loadProject("a"))?.viewSettings.erdNotation).toBe("chen");
});
it("flushes on navigation and isolates the next project", async () => {
  const { result } = renderHook(useProjectSession);
  await act(async () => { await result.current.openProject(project); });
  act(() => { result.current.updateProject({ annotations: [{ id: "note", text: "A only", x: 0, y: 0, color: "0" }] }); });
  await act(async () => { await result.current.openProject(createProject({ ...project.diagram, id: "b" })); });
  expect((await loadProject("a"))?.annotations).toHaveLength(1);
  expect(result.current.project?.annotations).toEqual([]);
});
it("retains unsaved work on failure and supports retry", async () => {
  const { result } = renderHook(useProjectSession);
  const failure = failWrites();
  await act(async () => { await result.current.openProject(project); });
  await autosave();
  expect(result.current.saveStatus).toBe("error");
  await act(async () => { expect(await result.current.closeProject()).toBe(false); });
  expect(result.current.project?.diagram.id).toBe("a");
  failure.mockRestore();
  await act(async () => { expect(await result.current.flush()).toBe(true); });
  expect(result.current.saveStatus).toBe("saved");
});
it("asks before leaving unsaved work after a failed save", async () => {
  const confirmDiscard = vi.fn(() => false);
  const { result } = renderHook(() => useProjectSession({ confirmDiscard }));
  failWrites();
  await act(async () => { await result.current.openProject(project); });
  await autosave();
  expect(result.current.saveStatus).toBe("error");
  await act(async () => { expect(await result.current.closeProject()).toBe(false); });
  expect(confirmDiscard).toHaveBeenCalledTimes(1);
  expect(result.current.project?.diagram.id).toBe("a");
  confirmDiscard.mockReturnValue(true);
  await act(async () => { expect(await result.current.closeProject()).toBe(true); });
  expect(result.current.project).toBeNull();
});
it("opens another project after a failed save once the user confirms", async () => {
  const confirmDiscard = vi.fn(() => true);
  const { result } = renderHook(() => useProjectSession({ confirmDiscard }));
  failWrites();
  await act(async () => { await result.current.openProject(project); });
  await autosave();
  await act(async () => { expect(await result.current.openProject(createProject({ ...project.diagram, id: "b" }))).toBe(true); });
  expect(confirmDiscard).toHaveBeenCalledTimes(1);
  expect(result.current.project?.diagram.id).toBe("b");
});
it("saves without the source when storage is full and reports it once", async () => {
  const onSourceDropped = vi.fn();
  const { result } = renderHook(() => useProjectSession({ onSourceDropped }));
  const original = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    if (JSON.stringify(value).includes("HUGE SOURCE")) throw new DOMException("Full", "QuotaExceededError");
    return original.call(this, value, key);
  });
  await act(async () => { await result.current.openProject(createProject({ ...project.diagram, sourceContent: "HUGE SOURCE" })); });
  await autosave();
  expect(result.current.saveStatus).toBe("saved");
  expect((await loadProject("a"))?.diagram.sourceContent).toBeUndefined();
  act(() => { result.current.updateProject({ viewSettings: { erdNotation: "chen" } }); });
  await autosave();
  expect((await loadProject("a"))?.viewSettings.erdNotation).toBe("chen");
  expect(onSourceDropped).toHaveBeenCalledTimes(1);
  expect(result.current.project?.diagram.sourceContent).toBe("HUGE SOURCE");
});
it("keeps a copy for the next start when the page goes before a save finished", async () => {
  const { result } = renderHook(useProjectSession);
  await act(async () => { await result.current.openProject(project); });
  act(() => { result.current.updateProject({ annotations: [{ id: "note", text: "typed just now", x: 0, y: 0, color: "0" }] }); });
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(false);
  expect(sessionStorage.getItem("db-schema-viewer:unsaved-project")).toContain("typed just now");
});
it("asks before the page closes after a failed save", async () => {
  const { result } = renderHook(useProjectSession);
  failWrites();
  await act(async () => { await result.current.openProject(project); });
  await autosave();
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
});

const note = (text: string) => ({ annotations: [{ id: "note", text, x: 0, y: 0, color: "0" }] });
/** The same project open in two tabs, both saved once. */
async function twoTabs(options = {}) {
  const a = renderHook(useProjectSession);
  await act(async () => { await a.result.current.openProject(project); });
  await autosave();
  const b = renderHook(() => useProjectSession(options));
  await act(async () => { await b.result.current.openProject((await loadProject("a"))!); });
  await autosave();
  return { a: a.result, b: b.result };
}

it("does not lose the note of another tab when this one only moves the view", async () => {
  const onNewerVersion = vi.fn();
  const { a, b } = await twoTabs({ onNewerVersion });
  act(() => { a.current.updateProject(note("from A")); });
  await autosave();
  const key = b.current.sessionKey;
  act(() => { b.current.updateProject({ viewSettings: { viewport: { x: 5, y: 5, zoom: 1 } } }); });
  await autosave();
  await autosave();
  expect((await loadProject("a"))?.annotations[0]?.text).toBe("from A");
  expect(b.current.project?.annotations[0]?.text).toBe("from A");
  expect(b.current.project?.viewSettings.viewport?.x).toBe(5);
  expect(b.current.sessionKey).toBeGreaterThan(key);
  expect(b.current.saveStatus).toBe("saved");
  expect(onNewerVersion).toHaveBeenCalledTimes(1);
  // The view that B saved is no conflict for A
  act(() => { a.current.updateProject(note("again from A")); });
  await autosave();
  expect((await loadProject("a"))?.annotations[0]?.text).toBe("again from A");
  expect(await listDiagrams()).toHaveLength(1);
});
it("keeps both versions when two tabs change the project", async () => {
  const onSavedAsCopy = vi.fn();
  const { a, b } = await twoTabs({ onSavedAsCopy });
  act(() => { a.current.updateProject(note("from A")); });
  await autosave();
  act(() => { b.current.updateProject(note("from B")); });
  await autosave();
  expect((await loadProject("a"))?.annotations[0]?.text).toBe("from A");
  const copy = b.current.project!;
  expect([copy.diagram.name, copy.annotations[0]?.text, b.current.saveStatus]).toEqual(["A (2)", "from B", "saved"]);
  expect(onSavedAsCopy).toHaveBeenCalledExactlyOnceWith("A (2)");
  // Both go on, each in its own project
  act(() => { b.current.updateProject(note("more from B")); });
  await autosave();
  expect((await loadProject(copy.diagram.id))?.annotations[0]?.text).toBe("more from B");
  expect((await loadProject("a"))?.annotations[0]?.text).toBe("from A");
  expect(await listDiagrams()).toHaveLength(2);
});
