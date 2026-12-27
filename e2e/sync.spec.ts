/**
 * The projects on a storage of the user's own (localkeep, on a GitHub repository in memory). What must
 * hold: nothing is lost, nothing is asked of the network while it is off, and nothing readable
 * leaves the device.
 */
import { readFileSync } from "node:fs";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import {
  connectGithub, copySetupCode, dumpStorage, enterSetupCode, eraseBrowserData, expectConnected, fakeGithub, panel, requestsOutside,
  serveGithub, syncNow, type FakeGithub,
} from "./fake-github";

test.skip(({ browserName }) => browserName !== "chromium", "the storage and the clipboard are played on Chromium");
// A service worker hides the requests from the fake.
test.use({ serviceWorkers: "block" });

type Stores = Record<"projects" | "entries", Record<string, unknown>>;
/** What the version before this one stored, written by its own build. */
const BEFORE = JSON.parse(readFileSync(new URL("fixtures/storage-before-sync.json", import.meta.url), "utf8")) as Stores & { localStorage: Record<string, string> };
const FILE = "localkeep/db-schema-viewer.lk";

let github: FakeGithub;
test.beforeEach(async ({ context }) => {
  github = fakeGithub();
  await prepare(context);
});
async function prepare(context: BrowserContext) {
  await serveGithub(context, github);
  // The clock hides whether the page was reloaded, which the app asks
  await context.addInitScript(() => { Object.assign(window, { opened: performance.getEntriesByType("navigation") }); });
  await context.clock.install();
  await context.addInitScript(() => {
    const { opened } = window as unknown as { opened: PerformanceEntryList };
    performance.getEntriesByType = (type) => (type === "navigation" ? opened : []);
  });
  context.on("page", (page) => page.on("dialog", (dialog) => dialog.accept()));
}

/** The app with what the version before had stored. */
async function openBefore(page: Page) {
  await page.goto("./about/");
  await page.evaluate((before) => new Promise<void>((resolve, reject) => {
    for (const [key, value] of Object.entries(before.localStorage)) localStorage.setItem(key, value);
    const request = indexedDB.open("db-schema-viewer-projects", 1);
    request.onupgradeneeded = () => { request.result.createObjectStore("projects"); request.result.createObjectStore("entries"); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction(["projects", "entries"], "readwrite");
      for (const store of ["projects", "entries"] as const) for (const [id, value] of Object.entries(before[store])) tx.objectStore(store).put(value, id);
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
  }), BEFORE);
  await page.goto("./");
}
const stored = (page: Page): Promise<Stores> => page.evaluate(async () => {
  const wait = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  const db = await wait(indexedDB.open("db-schema-viewer-projects"));
  const read = async (name: string) => {
    const store = db.transaction(name).objectStore(name);
    const [keys, values] = await Promise.all([wait(store.getAllKeys()), wait(store.getAll())]);
    return Object.fromEntries(keys.map((key, i) => [String(key), values[i]]));
  };
  const all = { projects: await read("projects"), entries: await read("entries") };
  db.close();
  return all;
});

const recent = (page: Page) => page.getByRole("region", { name: "Recent projects" });
const project = (page: Page, name: string) => recent(page).getByRole("button", { name: new RegExp(`^${name.replace(/[()]/g, "\\$&")} \\d`) });
const notes = (page: Page) => page.locator(".react-flow__node-stickyNote");
const tables = (page: Page) => page.locator(".react-flow__node-table");
const status = (page: Page) => page.getByRole("status").filter({ hasText: /^(Saved|Saving…|Deleted elsewhere)/ });

async function open(page: Page, name: string) {
  await home(page);
  await project(page, name).click();
  await expect(tables(page).first()).toBeVisible();
}
async function home(page: Page) {
  const back = page.getByRole("button", { name: "Back to home", exact: true });
  await expect(back.or(page.getByRole("heading", { name: "Your own storage" }))).toBeVisible();
  if (!(await back.isVisible())) return;
  await back.click();
  await expect(page.getByRole("heading", { name: "Your own storage" })).toBeVisible();
}
async function openPanel(page: Page) {
  await home(page);
  const setUp = page.getByRole("button", { name: "Set up your storage" });
  await expect(setUp.or(panel(page))).toBeVisible();
  if (await setUp.isVisible()) await setUp.click();
  await expect(panel(page)).toBeVisible();
}
async function sync(page: Page) {
  await openPanel(page);
  await syncNow(page);
  await expect(panel(page).getByRole("alert")).toBeEmpty();
}
async function connect(page: Page) {
  await openPanel(page);
  await connectGithub(page);
  await expectConnected(page);
}
/** Another browser that reaches the same storage, with what `page` has. */
async function secondDevice(browser: Browser, page: Page) {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL!, serviceWorkers: "block", locale: "en-US" });
  await prepare(context);
  const phone = await context.newPage();
  await phone.goto("./");
  await openPanel(phone);
  await openPanel(page);
  await enterSetupCode(phone, await copySetupCode(page));
  await expectConnected(phone);
  return phone;
}
/** Makes the open editor sync by itself, as when a tab comes back on line. */
async function comeBack(page: Page) {
  const { length } = github.calls;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  // It leaves a minute between two syncs that nobody asked for.
  await expect.poll(async () => {
    if (github.calls.length === length) await page.clock.runFor(10_000);
    return github.calls.length;
  }).toBeGreaterThan(length);
}
async function addNote(page: Page, text: string) {
  await page.getByRole("button", { name: "Add a sticky note to the canvas" }).click();
  const note = notes(page).filter({ hasText: "Double-click to edit" }).last();
  await note.getByRole("button", { name: "Double-click to edit" }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type(text);
  await page.keyboard.press("Escape");
  await expect(notes(page).filter({ hasText: text })).toHaveCount(1);
}
const edit = async (page: Page, text: string) => {
  await notes(page).filter({ hasText: text }).getByText(text).focus();
  await page.keyboard.press("Enter");
  return notes(page).locator("textarea");
};

test("off, nothing is asked of the network nor loaded, and nothing stored changes", async ({ page, context, baseURL }) => {
  const outside = requestsOutside(context, new URL(baseURL!).origin);
  const loaded: string[] = [];
  context.on("response", (response) => {
    if (response.url().endsWith(".js")) void response.text().then((text) => { if (text.includes("fine-grained token limited")) loaded.push(response.url()); }, () => {});
  });
  await openBefore(page);
  await expect(recent(page).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Set up your storage" })).toBeVisible();
  expect(await stored(page)).toEqual({ projects: BEFORE.projects, entries: BEFORE.entries });
  await open(page, "shop");
  await expect(notes(page)).toContainText("Ask Lea about refunds");
  await addNote(page, "Still works");
  await expect(status(page)).toHaveText("Saved");
  await page.reload();
  await expect(notes(page)).toHaveCount(2);
  expect(loaded).toEqual([]);
  expect((await page.evaluate(() => indexedDB.databases())).map(({ name }) => name)).toEqual(["db-schema-viewer-projects"]);

  await openPanel(page);
  await expect(panel(page).getByText(/^Off\./)).toBeVisible();
  expect(outside).toEqual([]);
});

test("off, the service worker asks nothing outside either, and keeps nothing of the sync", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, serviceWorkers: "allow", locale: "en-US" });
  const outside = requestsOutside(context, new URL(baseURL!).origin);
  const page = await context.newPage();
  await page.goto("./");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(page.getByRole("button", { name: "Set up your storage" })).toBeVisible();
  const kept = await page.evaluate(async () => {
    const texts: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) if (request.url.endsWith(".js")) texts.push(await (await cache.match(request))!.text());
    }
    return [texts.length > 0, texts.some((text) => text.includes("fine-grained token limited"))];
  });
  expect(kept).toEqual([true, false]);
  expect(outside).toEqual([]);
  await context.close();
});

test("erased with the browser's data, every project comes back with the setup code, and no password left", async ({ page }) => {
  await openBefore(page);
  await connect(page);
  const code = await copySetupCode(page);
  expect(github.files.get(FILE)!.bytes.toString("latin1")).not.toMatch(/shop|Order|refunds|hunter2/);

  await page.goto("./about/");
  await eraseBrowserData(page);
  await page.goto("./");
  await expect(recent(page)).toHaveCount(0);
  await openPanel(page);
  await enterSetupCode(page, code);
  await expectConnected(page);
  await expect(recent(page).getByRole("listitem")).toHaveCount(3);
  expect(await dumpStorage(page)).not.toMatch(/hunter2|A private title/);

  await open(page, "shop");
  await expect(notes(page)).toContainText("Ask Lea about refunds");
  await expect(page.locator(".react-flow__edge-path")).toHaveCount(1);
  const placed = (all: Stores) => Object.values(all.projects as Record<string, { diagram?: { name: string; tables: { x: number; y: number }[] } }>)
    .find(({ diagram }) => diagram?.name === "shop")!.diagram!.tables.map(({ x, y }) => [x, y]);
  expect(placed(await stored(page))).toEqual(placed(BEFORE));

  // After a reload it goes on by itself, away from the panel.
  await expect.poll(() => new URL(page.url()).hash).toContain("#d=");
  await page.reload();
  const { sha } = github.files.get(FILE)!;
  await addNote(page, "After the reload");
  await expect(status(page)).toHaveText("Saved");
  await page.clock.runFor(60_000);
  await expect.poll(() => github.files.get(FILE)!.sha).not.toBe(sha);
});

test("a project changed on two devices keeps both, while it is open and being written in", async ({ page, browser }) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);
  await open(phone, "shop");
  await addNote(phone, "From the phone");
  await sync(phone);

  await open(page, "shop");
  const field = await edit(page, "Ask Lea");
  await field.press("End");
  await page.keyboard.type(" today");
  await comeBack(page);
  await expect(notes(page).filter({ hasText: "From the phone" })).toHaveCount(1);
  await expect(field).toBeFocused();
  await page.keyboard.type(" at noon");
  await expect(field).toHaveValue("Ask Lea about refunds today at noon");
  await page.keyboard.press("Escape");
  await expect(status(page)).toHaveText("Saved");

  await sync(page);
  await sync(phone);
  for (const device of [page, phone]) {
    await open(device, "shop");
    await expect(notes(device)).toHaveCount(2);
    await expect(notes(device).filter({ hasText: "Ask Lea about refunds today at noon" })).toHaveCount(1);
    await expect(notes(device).filter({ hasText: "From the phone" })).toHaveCount(1);
  }
  // The source and the view stay where they were
  await expect(page.getByRole("button", { name: "Source", exact: true })).toBeVisible();
  await expect(phone.getByRole("button", { name: "Source", exact: true })).toHaveCount(0);
  await phone.context().close();
});

test("a note that is only open takes the text written elsewhere", async ({ page, browser }) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);
  await open(phone, "shop");
  await (await edit(phone, "Ask Lea")).fill("Ask Paul");
  await sync(phone);
  await open(page, "shop");
  const field = await edit(page, "Ask Lea");
  await comeBack(page);
  await expect(field).toHaveValue("Ask Paul");
  await field.press("End");
  await page.keyboard.type(" too");
  await sync(page);
  await sync(phone);
  await open(phone, "shop");
  await expect(notes(phone)).toHaveCount(1);
  await expect(notes(phone)).toContainText("Ask Paul too");
  await phone.context().close();
});

test("a project deleted elsewhere while it is open is said to be, and comes back only if asked", async ({ page, browser }) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);
  await phone.getByRole("button", { name: "Delete shop", exact: true }).click();
  await expect(project(phone, "shop")).toHaveCount(0);
  await sync(phone);

  await open(page, "shop");
  await comeBack(page);
  await expect(status(page)).toContainText("Deleted elsewhere");
  await expect(tables(page)).toHaveCount(2);
  // Looking around, then a reload, bring nothing back
  await page.locator(".react-flow__controls-zoomin").click();
  await expect.poll(() => new URL(page.url()).hash).toBe("");
  await page.waitForTimeout(800);
  await page.reload();
  await expect(recent(page).getByRole("listitem")).toHaveCount(2);

  await phone.getByRole("button", { name: "Delete blog", exact: true }).click();
  await expect(project(phone, "blog")).toHaveCount(0);
  await sync(phone);
  await open(page, "blog");
  await comeBack(page);
  await page.getByRole("button", { name: "Keep it", exact: true }).click();
  await expect(status(page)).toHaveText("Saved");
  await sync(page);
  await sync(phone);
  await expect(project(phone, "blog")).toBeVisible();
  await expect(recent(phone).getByRole("listitem")).toHaveCount(2);
  await phone.context().close();
});

test("a file imported over a project changed since keeps both", async ({ page, browser }) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);
  await open(page, "shop");
  await addNote(page, "Written since");
  await sync(page);
  await sync(phone);
  const old = Object.values(BEFORE.projects as Record<string, { diagram?: { name: string } }>).find(({ diagram }) => diagram?.name === "shop");
  await phone.getByRole("button", { name: "Import Schema" }).click();
  await phone.getByRole("button", { name: /Auto-Detect/ }).click();
  await phone.getByRole("dialog").locator('input[type="file"]').setInputFiles({ name: "shop.dbschema.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(old)) });
  await expect(notes(phone)).toHaveCount(1);
  await expect(status(phone)).toHaveText("Saved");
  await sync(phone);
  await sync(page);
  for (const device of [page, phone]) {
    await expect(project(device, "shop")).toHaveCount(2);
    await expect(recent(device).getByRole("listitem")).toHaveCount(4);
  }
  await phone.context().close();
});

test("two tabs, one of them open since before the setup, send what each one changes", async ({ page, context, browser }) => {
  await openBefore(page);
  const other = await context.newPage();
  await other.goto("./");
  await open(other, "blog");
  await connect(page);
  await addNote(other, "From the other tab");
  await expect(status(other)).toHaveText("Saved");
  await sync(page);
  const phone = await secondDevice(browser, page);
  await open(phone, "blog");
  await expect(notes(phone)).toContainText("From the other tab");
  await addNote(phone, "From the phone");
  await sync(phone);
  await sync(page);
  await expect(notes(other)).toHaveCount(2);

  // Deleted in one tab, it does not come back from the other one, nor from its address
  await expect.poll(() => new URL(other.url()).hash).toContain("#d=");
  await expect(status(other)).toHaveText("Saved");
  const address = other.url();
  await home(page);
  await page.getByRole("button", { name: "Delete blog", exact: true }).click();
  await expect(status(other)).toContainText("Deleted elsewhere");
  await expect.poll(() => new URL(other.url()).hash).toBe("");
  await other.evaluate((url) => window.history.replaceState({}, "", url), address);
  await other.reload();
  await expect(status(other)).toContainText("Deleted elsewhere");
  await home(other);
  await sync(page);
  await expect(project(page, "blog")).toHaveCount(0);
  await expect(project(other, "blog")).toHaveCount(0);
  await phone.context().close();
});

test("the panel fits a phone, in both themes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBefore(page);
  await openPanel(page);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((name) => localStorage.setItem("db-schema-viewer-theme", name), theme);
    await page.reload();
    await openPanel(page);
    await expect(panel(page)).toHaveAttribute("theme", theme);
    expect(await page.evaluate(() => Math.max(innerWidth, document.documentElement.scrollWidth))).toBe(390);
    await page.getByRole("region", { name: "Your own storage" }).screenshot({ path: test.info().outputPath(`panel-${theme}.png`) });
  }
  // The language and the theme change on the panel in place: what is typed in it stays
  await panel(page).getByLabel("Private repository").fill("me/data");
  await page.getByRole("combobox", { name: "Language" }).selectOption("fr");
  await expect(panel(page).getByLabel("Dépôt privé")).toHaveValue("me/data");
});
