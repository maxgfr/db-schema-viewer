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

/** Tells the other tabs which project was deleted here: saved again by one that shows it, it would come back on every device. */
const DELETED = "db-schema-viewer:deleted";
let deletions: BroadcastChannel | undefined;

export function onSynced(listener: (change: SyncedChange) => void): () => void {
  listeners.add(listener);
  if (!deletions && typeof BroadcastChannel === "function") {
    deletions = new BroadcastChannel(DELETED);
    deletions.onmessage = ({ data }: MessageEvent<unknown>) => {
      announceSynced({ ids: new Set([String(data)]), merge: () => undefined, isForkOf: () => false });
    };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    deletions?.close();
    deletions = undefined;
  };
}

/** What a file replaces is told without a storage too: `isAlways`. */
export function announceDeleted(id: string, isAlways = sync.isSetUp()): void {
  if (!isAlways || typeof BroadcastChannel !== "function") return;
  // The channel that this tab listens to does not hear itself
  const channel = deletions ?? new BroadcastChannel(DELETED);
  channel.postMessage(id);
  if (channel !== deletions) channel.close();
}

export function announceSynced(change: SyncedChange): void {
  for (const listener of [...listeners]) listener(change);
}

let saveOpen: (() => Promise<boolean>) | undefined;

/** The open project says how to save what is on screen and not stored yet; false when that failed. */
export function setOpenProjectSaver(save: () => Promise<boolean>): () => void {
  saveOpen = save;
  return () => { if (saveOpen === save) saveOpen = undefined; };
}

/** Before a sync reads or writes the projects. False when what is on screen could not be saved. */
export async function saveOpenProject(): Promise<boolean> {
  return (await saveOpen?.()) ?? true;
}
