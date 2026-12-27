import "fake-indexeddb/auto";
import type { ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorLayout } from "@/app/_components/canvas/EditorLayout";
import type { SchemaCanvas } from "@/app/_components/canvas/SchemaCanvas";
import { StickyNoteNode } from "@/app/_components/canvas/StickyNoteNode";
import { I18nProvider } from "@/lib/i18n/context";
import { createProject, type Project } from "@/lib/project/project";

const mocks = vi.hoisted(() => ({ canvas: {} as unknown, undo: undefined as (() => void) | undefined }));
vi.mock("@/app/_components/canvas/SchemaCanvas", () => ({ SchemaCanvas: (props: unknown) => { mocks.canvas = props; return null; } }));
vi.mock("sonner", () => ({ toast: Object.assign((_text: string, options: { action: { onClick: () => void } }) => { mocks.undo = options.action.onClick; }, { dismiss: () => {} }) }));
beforeEach(() => localStorage.clear());
afterEach(cleanup);

const note = (text: string) => ({ id: "note", text, x: 0, y: 0, color: "0" });

function editor(annotations: Project["annotations"]) {
  let project: Project = { ...createProject({ id: "a", name: "A", databaseType: "postgresql", tables: [], relationships: [], createdAt: "2026-01-01" }), annotations };
  const none = () => {};
  const view = () => (
    <I18nProvider>
      <EditorLayout project={project} onProjectChange={change} onProjectOpened={none} saveStatus="saved" onSave={() => true} onKeepDeleted={none} onBack={none} theme="dark" themeMode="dark" onToggleTheme={none} />
    </I18nProvider>
  );
  function change(update: Partial<Project> | ((current: Project) => Partial<Project>)) {
    project = { ...project, ...(typeof update === "function" ? update(project) : update) };
    rerender(view());
  }
  const { rerender } = render(view());
  return { change, notes: () => project.annotations, canvas: () => mocks.canvas as ComponentProps<typeof SchemaCanvas> };
}

it("takes a deleted note back, unless another device brought it back with a newer text", () => {
  const { change, notes, canvas } = editor([note("Old")]);
  act(() => canvas().onAnnotationDelete!("note"));
  act(() => mocks.undo!());
  expect(notes()).toEqual([note("Old")]);
  act(() => canvas().onAnnotationDelete!("note"));
  act(() => change({ annotations: [note("Newer")] }));
  act(() => mocks.undo!());
  expect(notes()).toEqual([note("Newer")]);
});

it("shows a text put back on another device in the field that is open", () => {
  const onTextChange = vi.fn();
  const view = (text: string) => (
    <I18nProvider>
      <StickyNoteNode {...({ id: "note", data: { text, color: "0", onTextChange, onDelete: () => {} } } as unknown as ComponentProps<typeof StickyNoteNode>)} />
    </I18nProvider>
  );
  const { rerender } = render(view("A"));
  fireEvent.doubleClick(screen.getByText("A"));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox");
  fireEvent.change(field, { target: { value: "AB" } });
  fireEvent.change(field, { target: { value: "ABC" } });
  // Its own text comes back late: what was typed since stays
  rerender(view("AB"));
  expect(field.value).toBe("ABC");
  rerender(view("ABC"));
  expect(field.value).toBe("ABC");
  rerender(view("A"));
  expect(field.value).toBe("A");
});
