import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseSQLWithType } from "db-schema-toolkit";
import { I18nProvider } from "@/lib/i18n/context";
import { createProject } from "@/lib/project/project";

vi.mock("@/lib/parsing/parse-input", () => ({ parseSchemaInput: vi.fn() }));
vi.mock("@/lib/storage/ai-settings", () => ({ loadAISettings: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { toast } from "sonner";
import { parseSchemaInput } from "@/lib/parsing/parse-input";
import { SchemaDiffPanel } from "@/app/_components/analysis/SchemaDiffPanel";

const diagram = parseSQLWithType("CREATE TABLE users (id INT PRIMARY KEY);", "postgresql");
const IDENTICAL = "The schemas are identical.";

/** Compares the diagram with itself, some statements of the file being left out. */
async function compare(unread: string[]) {
  vi.mocked(parseSchemaInput).mockImplementationOnce(async (_content, _name, _signal, onUnread) => {
    if (unread.length) onUnread?.(unread);
    return createProject(diagram);
  });
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(["x"], "schema.sql")] } });
  await screen.findByRole("button", { name: "Compare another schema" });
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { cleanup(); });

it("does not call two schemas identical when a part of one was not read", async () => {
  render(<I18nProvider><SchemaDiffPanel currentDiagram={diagram} onClose={() => {}} /></I18nProvider>);
  await compare(["CREATE TABLE broken CLONE elsewhere ???"]);
  expect(screen.queryByText(IDENTICAL)).not.toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("This comparison is incomplete.");
  expect(screen.getByRole("alert")).toHaveTextContent("CREATE TABLE broken CLONE elsewhere ???");
  expect(toast.success).not.toHaveBeenCalled();

  // The next comparison starts afresh
  fireEvent.click(screen.getByRole("button", { name: "Compare another schema" }));
  await compare([]);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getAllByText(IDENTICAL).length).toBeGreaterThan(0);
  expect(toast.success).toHaveBeenCalledWith(IDENTICAL);
});

it("shows a check that changed", async () => {
  const withCheck = (check: string) => parseSQLWithType(`CREATE TABLE users (id INT PRIMARY KEY, age INT CHECK (${check}));`, "postgresql");
  vi.mocked(parseSchemaInput).mockImplementationOnce(async () => createProject(withCheck("age > 21")));
  render(<I18nProvider><SchemaDiffPanel currentDiagram={withCheck("age > 18")} onClose={() => {}} /></I18nProvider>);
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(["x"], "schema.sql")] } });
  expect(await screen.findByText("CHECK (age > 21)")).toBeInTheDocument();
  expect(screen.getByText("CHECK (age > 18)")).toBeInTheDocument();
  expect(screen.queryByText(IDENTICAL)).not.toBeInTheDocument();
});
