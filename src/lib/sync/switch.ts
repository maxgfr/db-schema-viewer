/**
 * Whether the projects are also kept on a storage of the user's own (`sync.ts`, localkeep). Nothing
 * else of it is loaded until that is set up, or its panel is opened: without it, the app starts and
 * works as if it did not exist.
 */
import { syncSwitch } from "localkeep/switch";
import type { Project } from "@/lib/project/project";

export const sync = syncSwitch("db-schema-viewer", () => import("./sync"));

/** Projects that a sync, an import or a restore wrote or deleted here, in this tab or another. */
export interface SyncedChange {
  ids: ReadonlySet<string>;
  /** One project changed on both sides since `base`; undefined when there is a choice to make. */
  merge(base: Project, mine: Project, theirs: Project): Project | undefined;
  /** Whether `copy` is what became of `project`, whose id another one took. */
  isForkOf(copy: Project, project: Project): boolean;
}

const listeners = new Set<(change: SyncedChange) => void>();

export function onSynced(listener: (change: SyncedChange) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function announceSynced(change: SyncedChange): void {
  for (const listener of [...listeners]) listener(change);
}

let saveOpen: (() => Promise<unknown>) | undefined;

/** The open project says how to save what is on screen and not stored yet. */
export function setOpenProjectSaver(save: () => Promise<unknown>): () => void {
  saveOpen = save;
  return () => { if (saveOpen === save) saveOpen = undefined; };
}

/** Before a sync reads or writes the projects. A save that fails is reported by the editor. */
export async function saveOpenProject(): Promise<void> {
  await saveOpen?.();
}
