import { expect, it } from "vitest";
import { exportDiagramToDrizzle } from "../../src/export/drizzle-export";
import { exportDiagramToPrisma } from "../../src/export/prisma-export";
import { parseSQLWithType } from "../../src/sql";

it("writes the text of a default that has a cast in Prisma and Drizzle", () => {
  const diagram = parseSQLWithType(`CREATE TABLE t (a varchar(9) DEFAULT 'x "y"'::character varying, b text DEFAULT 'it''s'::text);`, "postgresql");
  expect(exportDiagramToPrisma(diagram)).toContain(String.raw`@default("x \"y\"")`);
  expect(exportDiagramToPrisma(diagram)).toContain(`@default("it's")`);
  expect(exportDiagramToDrizzle(diagram)).toContain(`.default("it's")`);
});
