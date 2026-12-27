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
  it("does not give another schema the source of this device", () => {
    const { diagram } = shop;
    const theirs = { ...shop, diagram: { ...diagram, tables: diagram.tables.slice(0, 1), relationships: [] } };
    const merged = mergeProjects(shop, { ...shop, annotations: [] }, theirs)!;
    expect([merged.diagram.tables.length, merged.diagram.sourceContent]).toEqual([1, undefined]);
  });
  it("does not take a project that came without its notes for one whose notes were deleted", () => {
    const { annotations: _notes, ...damaged } = base;
    void _notes;
    expect(both(moved(base, user.id, 500), damaged as SharedProject)).toEqual([undefined, undefined]);
  });
  it("does not let blanks win over a text", () => {
    for (const merged of both(withNotes(base, { ...note, text: "   " }), withNotes(base, { ...note, text: "Useful" }))) {
      expect(merged?.annotations.map(({ text }) => text)).toEqual(["Useful"]);
    }
  });
  it("still has two notes when one of the two goes on being written before it hears of the other", () => {
    const at = (text: string) => ({ ...note, text });
    const phone = withNotes(base, at("phone"));
    const split = mergeShared(base, withNotes(base, at("desktop")), phone)!;
    const merged = mergeShared(phone, withNotes(base, at("phone+")), split)!;
    expect(merged.annotations.map(({ id, text }) => [id, text])).toEqual([[note.id, "desktop"], [`${note.id}-2`, "phone+"]]);
    // And back on the other side
    const again = mergeShared(split, withNotes(base, at("desktop+"), split.annotations[1]!), merged)!;
    expect(again.annotations.map(({ text }) => text).sort()).toEqual(["desktop+", "phone+"]);
  });
  it("writes over no note that both already had", () => {
    const two = (one: string, other: string) => withNotes(base, { ...note, text: one }, { ...note, id: `${note.id}-2`, text: other });
    const merged = mergeShared(two("In progress", "Backlog"), two("Done", "Backlog"), two("Blocked", "In progress"));
    expect(merged?.annotations.map(({ text }) => text).sort()).toEqual(["Blocked", "Done", "In progress"]);
  });
  it("deletes the note that was deleted, not the one that took its id meanwhile", () => {
    const phone = withNotes(base, { ...note, text: "Call Lea" });
    const split = mergeShared(base, withNotes(base, { ...note, text: "Email the invoice" }), phone)!;
    expect(split.annotations).toHaveLength(2);
    for (const merged of both(withNotes(base), split, phone)) expect(merged?.annotations.map(({ text }) => text)).toEqual(["Email the invoice"]);
    // The same for where it goes, and its colour
    for (const merged of both(withNotes(base, { ...note, text: "Call Lea", x: 900, color: "5" }), split, phone)) {
      expect(merged?.annotations.map(({ text, x, color }) => [text, x, color]).sort()).toEqual([["Call Lea", 900, "5"], ["Email the invoice", note.x, note.color]]);
    }
  });
  it("adds the other text of a note once, however often it comes", () => {
    const old = withNotes(base, { ...note, text: "old" });
    const once = mergeShared(undefined, base, old)!;
    expect(once.annotations).toHaveLength(2);
    expect(mergeShared(undefined, once, old)?.annotations).toEqual(once.annotations);
  });
  it("never keeps a relationship whose table the other version dropped", () => {
    const line = { ...order, id: "line", name: "Line" };
    const [link] = base.diagram.relationships;
    const without = { ...base, diagram: { ...base.diagram, tables: [user], relationships: [] } };
    const more = { ...base, diagram: { ...base.diagram, tables: [user, order, line], relationships: [link!, { ...link!, id: "new", sourceTableId: "line", targetTableId: order.id, targetFieldId: order.fields[0]!.id }] } };
    expect(both(without, more)).toEqual([undefined, undefined]);
    // One that leads nowhere on its own side is no reason to choose
    const orphan = { ...base, diagram: { ...base.diagram, relationships: [link!, { ...link!, id: "orphan", targetFieldId: "missing" }] } };
    expect(mergeShared(base, orphan, withNotes(base))?.diagram.relationships).toHaveLength(2);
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
