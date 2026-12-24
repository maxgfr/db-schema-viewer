import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The language the app opens in, read once when the module loads. */
async function openedIn() {
  vi.resetModules();
  return (await import("@/lib/i18n/context")).getLocale();
}

describe("the language the app opens in", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(navigator, "language", "get").mockReturnValue("fr-FR");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("is English on a French browser where nothing was picked, and nothing is saved", async () => {
    expect(await openedIn()).toBe("en");
    expect(localStorage.length).toBe(0);
  });

  it("is the one picked before", async () => {
    localStorage.setItem("db-schema-viewer-locale", "fr");
    expect(await openedIn()).toBe("fr");
  });
});
