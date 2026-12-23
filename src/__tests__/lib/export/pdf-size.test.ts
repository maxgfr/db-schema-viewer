import { crc32, deflateSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import type { Diagram } from "db-schema-toolkit";

const WIDTH = 800;
const HEIGHT = 500;

/** A plain PNG with transparency, as the capture of the canvas gives. */
function whitePng(): string {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    const sum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(WIDTH * 4, 255)]);
  const pixels = Buffer.concat(Array.from({ length: HEIGHT }, () => row));
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const png = Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

const saved = vi.hoisted(() => [] as number[]);
vi.mock("@/lib/export/image-export", () => ({ exportFullDiagramToPng: async () => ({ dataUrl: whitePng(), width: WIDTH, height: HEIGHT }) }));
vi.mock("jspdf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jspdf")>();
  return { default: function PDF(options: ConstructorParameters<typeof actual.jsPDF>[0]) {
    const pdf = new actual.jsPDF(options);
    pdf.save = ((): typeof pdf => {
      saved.push(pdf.output("arraybuffer").byteLength);
      return pdf;
    }) as typeof pdf.save;
    return pdf;
  } };
});
import { exportToPdf } from "@/lib/export/pdf-export";

it("compresses the picture of the diagram", async () => {
  const diagram: Diagram = { id: "d", name: "Small", databaseType: "postgresql", createdAt: "2026-01-01", relationships: [], tables: [{
    id: "t", name: "users", x: 0, y: 0, indexes: [], isView: false,
    fields: [{ id: "f", name: "id", type: "INTEGER", primaryKey: true, nullable: false, unique: false, isForeignKey: false }],
  }] };
  await exportToPdf(diagram);
  // 800 x 500 pixels are 1.2 MB when they are stored as they are
  expect(saved).toHaveLength(1);
  expect(saved[0]).toBeLessThan(100_000);
});
