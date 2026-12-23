import { expect, it } from "vitest";
import { createProject, serializeProject } from "@/lib/project/project";
import { parseSchemaInput } from "@/lib/parsing/parse-input";

it("opens a project file that is pasted instead of dropped", async () => {
  const project = createProject({ id: "p", name: "Shop", databaseType: "postgresql", tables: [], relationships: [], createdAt: "2026-01-01" });
  project.annotations.push({ id: "n", text: "Keep me", x: 1, y: 2, color: "0" });
  await expect(parseSchemaInput(`\n${serializeProject(project)}`)).resolves.toEqual(project);
});
