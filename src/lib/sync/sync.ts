/**
 * The projects on a storage that belongs to the user (GitHub, GitLab, Codeberg, S3, WebDAV or a
 * folder), with localkeep, which encrypts them end to end. It reads and writes them as one more tab
 * would; the open project and the recent list hear of it through `onSynced`.
 */
import { createKeep, KeepError, type Adapter } from "localkeep";
import { registerMessages } from "localkeep/panel";
import { en } from "@/lib/i18n/translations/en";
import { fr } from "@/lib/i18n/translations/fr";
import type { Project } from "@/lib/project/project";
import { isQuotaExceeded, isSameSchema, isWhole, parseRecord, readStoredProjects, replaceStoredProjects } from "@/lib/storage/project-storage";
import { forkShared, idOf, isForkOf, isProject, keyOf, mergeProjects, mergeShared, readShared, sharedPart, type SharedProject } from "./records";
import { announceDeleted, announceSynced, saveOpenProject } from "./switch";

export { mountPanel } from "localkeep/panel";

// A shared project has no date (see `records.ts`): the panel must not say that the most recent one was kept.
registerMessages("en", { asideHint: en["storage.aside"] });
registerMessages("fr", { asideHint: fr["storage.aside"] });

/** Records of this device that cannot be read: neither sent, nor taken for deleted, nor written over. */
const damaged = new Set<string>();
export const countDamaged = (): number => damaged.size;

/** What came and this version cannot read. For one sync: the next one may bring what it can. */
const refused = new Set<string>();

const isLeftAlone = (key: string): boolean => damaged.has(key) || refused.has(key);

function storedProject(id: string, data: unknown): Project | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const project = isWhole(data) ? parseRecord(data) : null;
  return project?.diagram.id === id ? project : undefined;
}

/** Without what is on screen, a sync would say that all is kept when it is not. */
async function saveScreen(): Promise<void> {
  if (!(await saveOpenProject())) throw new KeepError("data", "the open project");
}

export const adapter: Adapter = {
  app: "db-schema-viewer",
  schema: 1,
  // `replaceStoredProjects` compares in the transaction that writes.
  atomic: true,
  owns: (key) => (isLeftAlone(key) ? undefined : isProject(key)),
  skip: isLeftAlone,
  label: (_key, value) => (value as SharedProject).diagram.name,
  merge: (_key, base, mine, theirs) =>
    mergeShared(base as SharedProject | undefined, mine as SharedProject, theirs as SharedProject),
  fork(_key, value, seed) {
    const copy = forkShared(value as SharedProject, seed);
    return [keyOf(copy.diagram.id), copy];
  },

  async read() {
    await saveScreen();
    const records = new Map<string, unknown>();
    const stored = await readStoredProjects();
    damaged.clear();
    for (const [id, data] of stored) {
      const project = storedProject(id, data);
      if (project) records.set(keyOf(id), sharedPart(project));
      else damaged.add(keyOf(id));
    }
    return records;
  },

  async apply({ put, remove, expected, signal }) {
    // What was just typed counts as a change: compared below, then merged.
    await saveScreen();
    const asIs = (key: string, value: unknown) => value === undefined ? undefined : JSON.stringify(readShared(key, value) ?? null);
    try {
      const isDone = await replaceStoredProjects([...put.keys(), ...remove].map(idOf), (stored) => {
        // Disconnected while this waited for its turn.
        if (signal?.aborted) throw new KeepError("stopped");
        for (const [id, data] of stored) {
          const project = storedProject(id, data);
          const here = data === undefined ? undefined : JSON.stringify(project ? sharedPart(project) : null);
          if (here !== asIs(keyOf(id), expected.get(keyOf(id)))) return undefined;
        }
        const next = new Map<string, Project | undefined>(remove.map((key) => [idOf(key), undefined]));
        for (const [key, value] of put) {
          const id = idOf(key);
          const shared = readShared(key, value);
          if (!shared) { refused.add(key); continue; }
          const project: Project = { ...shared, viewSettings: {} };
          let own = storedProject(id, stored.get(id));
          const isHere = own !== undefined;
          // Another project takes this id: the source and the view of the one here are not its own
          if (own && !isSameSchema(own.diagram, project.diagram)) own = undefined;
          // The version of this device that goes on under another id takes its view and its source along
          for (const [other, data] of stored) {
            const from = isHere ? undefined : storedProject(other, data);
            if (from && isForkOf(project, from)) own = from;
          }
          const source = own?.diagram.sourceContent;
          next.set(id, {
            ...project,
            diagram: { ...project.diagram, ...(source !== undefined && { sourceContent: source }) },
            viewSettings: own?.viewSettings ?? {},
            // Another date tells the tabs that show it that it changed
            updatedAt: isHere ? new Date().toISOString() : own?.updatedAt,
          });
        }
        return next;
      });
      // The tabs that show one would save it again: they do not hear of an import by localkeep when it is off
      if (isDone) for (const key of remove) announceDeleted(idOf(key), true);
      return isDone;
    } catch (error) {
      throw isQuotaExceeded(error) ? new KeepError("local-full") : error;
    }
  },
};

export const keep = createKeep({
  adapter,
  onApplied: ({ keys }) => announceSynced({ ids: new Set(keys.filter(isProject).map(idOf)), merge: mergeProjects, isForkOf }),
});

keep.subscribe(({ syncing }) => {
  if (!syncing) refused.clear();
});
