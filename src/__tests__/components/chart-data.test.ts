import { expect, it } from "vitest";
import { processChartData } from "@/app/_components/data/DataCharts";

const table = {
  name: "sales",
  columns: ["shop", "amount"],
  rows: [
    { shop: "a", amount: 10 }, { shop: "a", amount: null }, { shop: "a", amount: "20" }, { shop: "a", amount: "" }, { shop: "a", amount: "n/a" },
    { shop: "b", amount: null },
    { shop: "c", amount: 0 }, { shop: "c", amount: -4 },
  ],
};

it.each([
  ["sum", [30, null, -4]],
  ["avg", [15, null, -2]],
  ["min", [10, null, -4]],
  ["max", [20, null, 0]],
  ["count", [5, 1, 2]],
] as const)("leaves missing numbers out of %s", (aggregation, expected) => {
  expect(processChartData(table, "shop", "amount", aggregation).map((point) => point.y)).toEqual(expected);
});

it("does not draw a missing number as zero", () => {
  expect(processChartData(table, "shop", "amount", "none").map((point) => point.y)).toEqual([10, null, 20, null, null, null, 0, -4]);
});
