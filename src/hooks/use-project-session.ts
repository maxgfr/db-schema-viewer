"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isSameSchema, lookUpProject, sameContent, saveProject, stashUnsavedProject } from "@/lib/storage/project-storage";
import { onSynced, setOpenProjectSaver, type SyncedChange } from "@/lib/sync/switch";
import type { Project } from "@/lib/project/project";

/** `deleted`: with sync only, the project was deleted elsewhere. It stays on screen, and is saved again once it is edited. */
export type SaveStatus = "saving" | "saved" | "error" | "deleted";

export interface ProjectSessionOptions {
  /** Asked when unsaved work would be lost; returning true discards it. */
  confirmDiscard?: () => boolean;
  /** Called once per project when storage is full and its source code was not saved. */
  onSourceDropped?: () => void;
  /** Called when another tab changed the project too: this version goes on as a copy with this name. */
  onSavedAsCopy?: (name: string) => void;
  /** Called when the changes of another tab replaced the project, unchanged in this one. */
  onNewerVersion?: () => void;
  /** Called when a sync found another project under the same id: this version goes on as a copy with this name. */
  onKeptApart?: (name: string) => void;
}

export function useProjectSession(options: ProjectSessionOptions = {}) {
  const [sessionKey, setSessionKey] = useState(0);
  const [project, setProject] = useState<Project | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const current = useRef<Project | null>(null);
  const persisted = useRef<Project | null>(null);
  /** The project as storage had it when this tab last opened or saved it. */
  const base = useRef<Project | null>(null);
  const sourceDroppedFor = useRef<string | null>(null);
  const saveFailed = useRef(false);
  const isDeleted = useRef(false);
  const callbacks = useRef(options);
  useEffect(() => { callbacks.current = options; });

  // Saves run one after another, so an older snapshot never lands after a newer one.
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));

  const flush = useCallback((): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      const snapshot = current.current;
      if (!snapshot || snapshot === persisted.current) return true;
      try {
        const opened = base.current ?? snapshot;
        // Whatever became of the sync since
        if (isDeleted.current && sameContent(snapshot, opened)) {
          persisted.current = snapshot;
          setSaveStatus("deleted");
          return true;
        }
        const { sourceDropped, copy, newer, deleted } = await saveProject(snapshot, opened);
        saveFailed.current = false;
        const latest = current.current ?? snapshot;
        if (deleted) {
          if (!sameContent(latest, opened)) return run();
          persisted.current = latest;
          isDeleted.current = true;
          setSaveStatus("deleted");
          return true;
        }
        isDeleted.current = false;
        if (newer) {
          // Edited while it was read: now it has something to save as a copy
          if (!sameContent(latest, opened)) return run();
          base.current = newer;
          current.current = { ...newer, viewSettings: latest.viewSettings, updatedAt: latest.updatedAt };
          setProject(current.current);
          setSessionKey((key) => key + 1);
          callbacks.current.onNewerVersion?.();
          return true;
        }
        base.current = persisted.current = copy ?? snapshot;
        if (copy) {
          const { id, name } = copy.diagram;
          current.current = latest === snapshot ? copy
            : { ...latest, diagram: { ...latest.diagram, id, name: latest.diagram.name === snapshot.diagram.name ? name : latest.diagram.name } };
          setProject(current.current);
          callbacks.current.onSavedAsCopy?.(current.current.diagram.name);
        }
        if (current.current === persisted.current) setSaveStatus("saved");
        const id = (copy ?? snapshot).diagram.id;
        if (sourceDropped && sourceDroppedFor.current !== id) {
          sourceDroppedFor.current = id;
          callbacks.current.onSourceDropped?.();
        }
        return true;
      } catch {
        saveFailed.current = true;
        if (current.current === snapshot) setSaveStatus("error");
        return false;
      }
    };
    queue.current = queue.current.then(run);
    return queue.current;
  }, []);

  /** Saves pending work, or lets the user knowingly discard it when saving fails. */
  const leaveCurrent = useCallback(async () => {
    if (await flush()) return true;
    return callbacks.current.confirmDiscard?.() ?? false;
  }, [flush]);

  const openProject = useCallback(async (next: Project) => {
    // Retain an unsaved project in memory until the user retries, exports or discards it.
    if (!(await leaveCurrent())) return false;
    current.current = next;
    base.current = next;
    isDeleted.current = false;
    setProject(next);
    setSessionKey((key) => key + 1);
    setSaveStatus("saving");
    return true;
  }, [leaveCurrent]);

  const updateProject = useCallback((update: Partial<Project> | ((project: Project) => Partial<Project>)) => {
    if (!current.current) return;
    const patch = typeof update === "function" ? update(current.current) : update;
    const { diagram, annotations } = current.current;
    const next = { ...current.current, ...patch, updatedAt: new Date().toISOString() };
    current.current = next;
    setProject(next);
    // Looking around a deleted project does not bring it back
    if (!isDeleted.current || next.diagram !== diagram || next.annotations !== annotations) setSaveStatus("saving");
  }, []);

  /** Saves a project deleted elsewhere again, as it is on screen. */
  const keepDeleted = useCallback(() => {
    if (!isDeleted.current || !current.current) return;
    const kept = { ...current.current, updatedAt: new Date().toISOString() };
    current.current = kept;
    base.current = kept;
    isDeleted.current = false;
    setProject(kept);
    setSaveStatus("saving");
  }, []);

  /** Brings what a sync wrote to the screen, under what was changed here since. Nothing is opened again. */
  const takeSynced = useCallback((change: SyncedChange) => {
    const run = async (): Promise<boolean> => {
      const opened = base.current;
      const id = current.current?.diagram.id;
      if (!opened || id === undefined || !change.ids.has(id)) return true;
      const stored = await lookUpProject(id);
      let copy: Project | undefined;
      for (const other of change.ids) {
        const found = other.startsWith(`${id}-`) ? await lookUpProject(other) : null;
        if (found && found !== "deleted" && change.isForkOf(found, opened)) copy = found;
      }
      const latest = current.current;
      if (!latest || !stored || latest.diagram.id !== id || base.current !== opened) return true;
      const isEdited = !sameContent(latest, opened);

      if (copy) {
        base.current = copy;
        current.current = { ...latest, diagram: { ...latest.diagram, id: copy.diagram.id, name: copy.diagram.name } };
        setProject(current.current);
        callbacks.current.onKeptApart?.(copy.diagram.name);
      } else if (stored === "deleted") {
        // Edited since, it is saved again
        if (isEdited) return true;
        persisted.current = latest;
        isDeleted.current = true;
        setSaveStatus("deleted");
      } else {
        const next = isEdited ? change.merge(opened, latest, stored) : stored;
        // The same thing was changed in both: the next save makes a copy
        if (!next) return true;
        base.current = stored;
        if (isDeleted.current) {
          isDeleted.current = false;
          setSaveStatus("saved");
        }
        if (sameContent(next, latest)) return true;
        // The source of another schema is not its own, nor a filter on what it does not have
        const isSame = isSameSchema(next.diagram, latest.diagram);
        const source = next.diagram.sourceContent ?? (isSame ? latest.diagram.sourceContent : undefined);
        const { filters, ...view } = latest.viewSettings;
        const { tables } = next.diagram;
        const isFiltered = filters && (!filters.focusTableId || tables.some(({ id }) => id === filters.focusTableId))
          && (filters.namespace === null || tables.some(({ schema }) => (schema ?? "") === filters.namespace));
        current.current = {
          ...next,
          ...(source !== next.diagram.sourceContent && { diagram: { ...next.diagram, sourceContent: source } }),
          viewSettings: isFiltered ? latest.viewSettings : view,
          updatedAt: isEdited ? new Date().toISOString() : stored.updatedAt,
        };
        setProject(current.current);
      }
      return true;
    };
    queue.current = queue.current.then(run);
  }, []);
  useEffect(() => onSynced(takeSynced), [takeSynced]);
  useEffect(() => setOpenProjectSaver(flush), [flush]);

  const closeProject = useCallback(async () => {
    if (!(await leaveCurrent())) return false;
    current.current = null;
    base.current = null;
    isDeleted.current = false;
    setProject(null);
    setSaveStatus("saved");
    return true;
  }, [leaveCurrent]);

  useEffect(() => {
    if (!project) return;
    const timer = setTimeout(() => { void flush(); }, 500);
    return () => clearTimeout(timer);
  }, [project, flush]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      const pending = current.current;
      if (!pending || pending === persisted.current) return;
      if (isDeleted.current && base.current && sameContent(pending, base.current)) return;
      void flush();
      // IndexedDB may not finish before the page goes: keep a copy for the next start (a
      // reload), and ask the user to stay when saving already failed or even that is refused.
      if (!stashUnsavedProject(pending, base.current ?? pending) || saveFailed.current) event.preventDefault();
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") void flush(); };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flush]);

  return { project, sessionKey, saveStatus, openProject, updateProject, closeProject, keepDeleted, flush };
}
