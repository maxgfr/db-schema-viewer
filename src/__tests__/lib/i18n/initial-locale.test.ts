import { act, renderHook } from "@testing-library/react";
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
    history.replaceState(null, "", "/");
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

  it("is the one the address asks for, for this visit: the French page links to ?lang=fr", async () => {
    localStorage.setItem("db-schema-viewer-locale", "de");
    history.replaceState(null, "", "/?lang=fr");
    expect(await openedIn()).toBe("fr");
    expect(localStorage.getItem("db-schema-viewer-locale")).toBe("de");
    history.replaceState(null, "", "/?lang=xx");
    expect(await openedIn()).toBe("de");
  });

  it("is the one picked after that, and only ?lang= leaves the address", async () => {
    history.replaceState(null, "", "/?lang=fr&kept=1#d=x");
    vi.resetModules();
    const { I18nProvider, useTranslation } = await import("@/lib/i18n/context");
    const { result } = renderHook(useTranslation, { wrapper: I18nProvider });
    act(() => result.current.setLocale("en"));
    expect(location.search + location.hash).toBe("?kept=1#d=x");
    expect(await openedIn()).toBe("en");
  });
});
