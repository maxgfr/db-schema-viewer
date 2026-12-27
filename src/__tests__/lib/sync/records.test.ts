import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ProjectSchema, type Project } from "@/lib/project/project";
import { forkShared, isForkOf, keyOf, mergeProjects, mergeShared, readShared, sharedPart, type SharedProject } from "@/lib/sync/records";

/** What the version before sync stored, written by its own build. */
const before = JSON.parse(readFileSync("e2e/fixtures/storage-before-sync.json", "utf8")) as { projects: Record<string, unknown> };
const shop = Object.values(before.projects).map((data) => ProjectSchema.safeParse(data).data).find((project) => project?.diagram.name === "shop")!;
const base = sharedPart(shop);
const [user, order] = base.diagram.tables as [Project["diagram"]["tables"][number], Project["diagram"]["tables"][number]];
const note = base.annotations[0]!;

const moved = (from: SharedProject, id: string, x: number, y = 0): SharedProject =>
  ({ ...from, diagram: { ...from.diagram, tables: from.diagram.tables.map((table) => (table.id === id ? { ...table, x, y } : table)) } });
const withNotes = (from: SharedProject, ...annotations: SharedProject["annotations"]): SharedProject => ({ ...from, annotations });
const placeOf = (project: SharedProject | undefined, id: string) => {
  const table = project?.diagram.tables.find((one) => one.id === id);
  return table && [table.x, table.y];
};

describe("what is shared", () => {
  it("leaves out the source, with the password it holds, the view and the date", () => {
    expect(shop.diagram.sourceContent).toContain("hunter2");
    expect(JSON.stringify(base)).not.toContain("hunter2");
    expect(Object.keys(base).sort()).toEqual(["annotations", "diagram", "format", "version"]);
    expect(sharedPart({ ...shop, updatedAt: "2027-01-01", viewSettings: { coloredEdges: true } })).toEqual(base);
  });
  it("is only what this version can read, whole", () => {
    const key = keyOf(shop.diagram.id);
    expect(readShared(key, base)).toEqual(base);
    expect(readShared("projects/other", base)).toBeUndefined();
    expect(readShared(key, { ...base, version: 2 })).toBeUndefined();
    // Without its notes or its places, it would pass for a project that has none
    expect(readShared(key, { ...base, annotations: undefined })).toBeUndefined();
    const [{ x: _x, ...unplaced }] = [user];
    void _x;
    expect(readShared(key, { ...base, diagram: { ...base.diagram, tables: [unplaced, order] } })).toBeUndefined();
    expect(readShared(key, undefined)).toBeUndefined();
  });
});

describe("a project changed on two devices", () => {
  const both = (mine: SharedProject, theirs: SharedProject, from: SharedProject | undefined = base) =>
    [mergeShared(from, mine, theirs), mergeShared(from, theirs, mine)];

  it("keeps a table moved on each, and the notes of both", () => {
    const mine = withNotes(moved(base, user.id, 500), note, { ...note, id: "mine", text: "From here" });
    const theirs = withNotes(moved(base, order.id, 700), { ...note, color: "4" }, { ...note, id: "theirs", text: "From there" });
    for (const merged of both(mine, theirs)) {
      expect(placeOf(merged, user.id)).toEqual([500, 0]);
      expect(placeOf(merged, order.id)).toEqual([700, 0]);
      expect(merged?.annotations.map(({ text }) => text).sort()).toEqual(["Ask Lea about refunds", "From here", "From there"]);
      expect(merged?.annotations.find(({ id }) => id === note.id)?.color).toBe("4");
    }
  });
  it("deletes a note that one deleted, unless the other wrote on it", () => {
    const without = withNotes(base);
    for (const merged of both(without, moved(base, user.id, 500))) expect(merged?.annotations).toEqual([]);
    for (const merged of both(without, withNotes(base, { ...note, text: "Done" }))) expect(merged?.annotations[0]?.text).toBe("Done");
  });
  it("keeps both texts of a note written on both, this one in its place", () => {
    const merged = mergeShared(base, withNotes(base, { ...note, text: "Here" }), withNotes(base, { ...note, text: "There" }));
    expect(merged?.annotations.map(({ id, text }) => [id, text])).toEqual([[note.id, "Here"], [`${note.id}-2`, "There"]]);
    expect(merged!.annotations[1]!.x).not.toBe(note.x);
  });
  it("never mixes the two places of a table, and sets a layout aside rather than losing it", () => {
    expect(both(moved(base, user.id, 500, 1), moved(base, user.id, 900, 2))).toEqual([undefined, undefined]);
  });
  it("does not let that choice hide a note", () => {
    const mine = withNotes(moved(base, user.id, 500, 1), note, { ...note, id: "mine", text: "From here" });
    const merged = mergeShared(base, mine, moved(base, user.id, 900, 2));
    expect(placeOf(merged, user.id)).toEqual([500, 1]);
    expect(merged?.annotations).toHaveLength(2);
  });
  it("keeps on screen what is only of this device", () => {
    const theirs = { ...shop, ...moved(base, order.id, 700), diagram: { ...moved(base, order.id, 700).diagram, sourceContent: "none" } };
    const mine: Project = { ...shop, annotations: [], viewSettings: { coloredEdges: true } };
    const merged = mergeProjects(shop, mine, theirs)!;
    expect([merged.annotations, placeOf(merged, order.id), merged.viewSettings, merged.diagram.sourceContent])
      .toEqual([[], [700, 0], { coloredEdges: true }, shop.diagram.sourceContent]);
  });
  it("ignores the order in which a storage gives the fields", () => {
    const turned = (value: unknown): unknown => Array.isArray(value) ? value.map(turned)
      : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).reverse().map(([key, one]) => [key, turned(one)])) : value;
    const merged = mergeShared(turned(base) as SharedProject, withNotes(base), turned(moved(base, user.id, 500)) as SharedProject);
    expect(merged?.annotations).toEqual([]);
    expect(placeOf(merged, user.id)).toEqual([500, 0]);
  });
});

describe("two versions with nothing in common", () => {
  it("join their notes when the diagram is the same", () => {
    const merged = mergeShared(undefined, withNotes(base, note), withNotes(base, { ...note, id: "theirs" }));
    expect(merged?.annotations).toHaveLength(2);
  });
  it("are never mixed when the diagrams differ", () => {
    const other = { ...base, diagram: { ...base.diagram, createdAt: "2020-01-01", tables: [user], relationships: [] } };
    expect(mergeShared(undefined, base, other)).toBeUndefined();
    expect(mergeShared(undefined, base, moved(base, user.id, 900))).toBeUndefined();
  });
  it("go on as two projects, the same on every device", () => {
    const fork = forkShared(base, 123456789);
    expect(fork).toEqual(forkShared(base, 123456789));
    expect(fork.diagram).toEqual({ ...base.diagram, id: `${base.diagram.id}-21i3v9`, name: "shop (2)" });
    expect(isForkOf({ ...fork, viewSettings: {} }, shop)).toBe(true);
    expect(isForkOf({ ...fork, viewSettings: {} }, { ...shop, annotations: [] })).toBe(false);
  });
});
