import { afterEach, beforeEach, expect, it } from "vitest";
import { binDate } from "@/app/_components/data/DataCharts";

let tz: string | undefined;
// West of UTC, where local getters moved first-of-month dates back a month
beforeEach(() => {
  tz = process.env.TZ;
  process.env.TZ = "America/New_York";
});
afterEach(() => {
  process.env.TZ = tz;
});

it("bins date-only values in UTC, whatever the local time zone", () => {
  expect(binDate("2024-03-01", "day")).toBe("2024-03-01");
  expect(binDate("2024-03-01", "month")).toBe("2024-03");
  expect(binDate("2024-01-01", "year")).toBe("2024");
  // 2024-03-03 is a Sunday: its week starts on Monday 2024-02-26
  expect(binDate("2024-03-03", "week")).toBe("W 2024-02-26");
  expect(binDate("2024-03-04", "week")).toBe("W 2024-03-04");
  expect(binDate("not a date", "month")).toBe("not a date");
});

it.each(["America/New_York", "UTC", "Europe/Paris", "Asia/Tokyo"])("bins the same dates in the same way in %s", (zone) => {
  process.env.TZ = zone;
  // Without a zone: the day as written
  for (const date of ["2024-03-01T00:30:00", "2024-03-01 00:30:00.123", "2024-03-01 23:30", "2024/03/01", "Mar 1, 2024", "Mar 1, 2024 11:30 PM"]) {
    expect([date, binDate(date, "day")]).toEqual([date, "2024-03-01"]);
    expect([date, binDate(date, "month")]).toEqual([date, "2024-03"]);
  }
  expect(binDate("2024-03-04 00:30:00", "week")).toBe("W 2024-03-04");
  expect(binDate("2024-01-01 00:30:00", "year")).toBe("2024");
  // With one: the day in UTC
  expect(binDate("2024-03-01T00:30:00Z", "day")).toBe("2024-03-01");
  expect(binDate("2024-03-01 00:30:00+00", "day")).toBe("2024-03-01");
  expect(binDate("2024-03-01T00:30:00.5+02:00", "day")).toBe("2024-02-29");
  expect(binDate("Fri, 01 Mar 2024 00:30:00 GMT", "day")).toBe("2024-03-01");
});
