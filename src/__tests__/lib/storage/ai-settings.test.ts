import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  saveAISettings,
  loadAISettings,
  loadAISettingsDraft,
  clearAISettings,
  resetAISettingsCacheForTests,
  wereAISettingsKept,
  type AISettings,
} from "@/lib/storage/ai-settings";
import { decrypt, encrypt, generateKey } from "pqbox";
import { ctx, LABELS, SECRET_FORMAT_VERSION, secretAad } from "@/lib/storage/secret-store";

const testSettings: AISettings = {
  apiKey: "test-key-123",
  model: "gpt-4o",
  providerId: "openai",
  providerName: "OpenAI",
  providerNpm: "@ai-sdk/openai",
  providerApi: "https://api.openai.com/v1",
  customEndpoint: undefined,
  customModel: undefined,
};

function clearCookies() {
  for (const entry of document.cookie.split(";")) {
    const name = entry.split("=")[0]?.trim();
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  }
}

/** The raw records of the secrets database: the pqbox key and the remembered ciphertext. */
async function readRawSecrets(dbName = "db-schema-viewer-secrets"): Promise<{ key?: Uint8Array; secret?: Uint8Array }> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("kv")) {
        db.close();
        resolve({});
        return;
      }
      const store = db.transaction("kv", "readonly").objectStore("kv");
      const key = store.get("key");
      const secret = store.get("secret");
      secret.onsuccess = () => {
        db.close();
        const bytes = (value: unknown) =>
          ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : undefined;
        resolve({ key: bytes(key.result), secret: bytes(secret.result) });
      };
      secret.onerror = () => reject(secret.error);
    };
  });
}

async function writeRawSecret(id: "key" | "secret", value: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("db-schema-viewer-secrets");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(value, id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}

const AAD = (where: "indexeddb" | "session") =>
  secretAad(where === "indexeddb" ? "indexeddb:db-schema-viewer-secrets" : "session:db-schema-viewer:ai-settings-key");

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

describe("pqbox conventions", () => {
  it("ctx matches the integration guide's test vector", () => {
    const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    expect(hex(ctx("demo/v1/record", new TextEncoder().encode("id-42")))).toBe(
      "64656d6f2f76312f7265636f7264000000000569642d3432",
    );
  });

  it("every label is <app>/v<N>/<purpose>, used once", () => {
    const labels = Object.values(LABELS);
    for (const label of labels) expect(label).toMatch(/^db-schema-viewer\/v\d+\/[a-z0-9-]+$/);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("ai-settings storage", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    localStorage.clear();
    sessionStorage.clear();
    clearCookies();
    resetAISettingsCacheForTests();
  });

  it("saves and loads AI settings", async () => {
    await saveAISettings(testSettings, { rememberKey: true });
    resetAISettingsCacheForTests();
    const loaded = await loadAISettings();
    expect(loaded).not.toBeNull();
    expect(loaded!.apiKey).toBe("test-key-123");
    expect(loaded!.model).toBe("gpt-4o");
    expect(loaded!.providerId).toBe("openai");
    expect(loaded!.rememberKey).toBe(true);
  });

  it("returns null when no settings are saved", async () => {
    expect(await loadAISettings()).toBeNull();
  });

  it("never writes the API key in clear text to localStorage, cookies or IndexedDB", async () => {
    await saveAISettings(testSettings, { rememberKey: true });
    expect(document.cookie).not.toContain("test-key-123");
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!;
      expect(localStorage.getItem(key)).not.toContain("test-key-123");
    }
    const { key, secret } = await readRawSecrets();
    expect(key).toHaveLength(32);
    expect(secret).toBeDefined();
    // The format version, then a pqbox AEAD ciphertext: "PQB", its own version, type 0x31,
    // cipher 0x01 (XChaCha20-Poly1305).
    expect(secret![0]).toBe(SECRET_FORMAT_VERSION);
    expect(new TextDecoder().decode(secret!.slice(1, 4))).toBe("PQB");
    expect([secret![5], secret![6]]).toEqual([0x31, 0x01]);
    expect(new TextDecoder().decode(secret!)).not.toContain("test-key-123");
  });

  it("keeps the key encrypted for the tab when rememberKey is false", async () => {
    await saveAISettings(testSettings, { rememberKey: false });
    expect((await loadAISettings())?.apiKey).toBe("test-key-123");
    expect((await readRawSecrets()).secret).toBeUndefined();
    for (let i = 0; i < sessionStorage.length; i++) {
      expect(sessionStorage.getItem(sessionStorage.key(i)!)).not.toContain("test-key-123");
    }
    expect(sessionStorage.getItem("db-schema-viewer:ai-settings-key")).toMatch(/^[A-Za-z0-9+/]+=*$/);

    // A reload keeps it, closing the tab loses it
    resetAISettingsCacheForTests();
    expect((await loadAISettings())?.apiKey).toBe("test-key-123");
    sessionStorage.clear();
    resetAISettingsCacheForTests();
    expect(await loadAISettings()).toBeNull();
  });

  it("forgets a previously remembered key when rememberKey is turned off", async () => {
    await saveAISettings(testSettings, { rememberKey: true });
    await saveAISettings(testSettings, { rememberKey: false });
    expect((await readRawSecrets()).secret).toBeUndefined();
  });

  it("clears previous provider metadata when switching to a minimal configuration", async () => {
    await saveAISettings(testSettings, { rememberKey: true });
    await saveAISettings({ apiKey: "test", model: "local", providerId: "custom" }, { rememberKey: true });
    const loaded = await loadAISettings();
    expect(loaded?.providerApi).toBeUndefined();
    expect(loaded?.providerNpm).toBeUndefined();
    expect(loaded?.providerName).toBeUndefined();
  });

  it("clears all settings", async () => {
    await saveAISettings(testSettings, { rememberKey: true });
    await clearAISettings();
    expect(await loadAISettings()).toBeNull();
    resetAISettingsCacheForTests();
    expect(await loadAISettings()).toBeNull();
  });

  it("loads a keyless custom endpoint such as a local Ollama", async () => {
    await saveAISettings(
      {
        apiKey: "",
        model: "llama3.2",
        providerId: "openai",
        customEndpoint: "http://localhost:11434/v1",
        customModel: "llama3.2",
        language: "French",
      },
      { rememberKey: true },
    );
    resetAISettingsCacheForTests();
    const loaded = await loadAISettings();
    expect(loaded?.apiKey).toBe("");
    expect(loaded?.customEndpoint).toBe("http://localhost:11434/v1");
    expect(loaded?.customModel).toBe("llama3.2");
    expect(loaded?.language).toBe("fr");
  });

  it("reads the language names stored before 2.1 as codes", async () => {
    localStorage.setItem(
      "db-schema-viewer:ai-settings",
      JSON.stringify({ model: "gpt-4o", providerId: "openai", language: "Japanese", rememberKey: false }),
    );
    expect((await loadAISettingsDraft())?.language).toBe("ja");
  });

  it("encrypts with XChaCha20-Poly1305 under the stored key, bound to where it is kept", async () => {
    await saveAISettings(testSettings, { rememberKey: true });
    const { key, secret } = await readRawSecrets();
    const sealed = secret!.subarray(1);
    expect(new TextDecoder().decode(decrypt(key!, sealed, { aad: AAD("indexeddb") }))).toBe("test-key-123");
    const where = new TextEncoder().encode("indexeddb:db-schema-viewer-secrets");
    expect(Array.from(AAD("indexeddb"))).toEqual([
      ...new TextEncoder().encode("db-schema-viewer/v2/ai-key"), 0, 0, 0, 0, where.length, ...where,
    ]);
    // The same ciphertext, read as if it were kept for the tab, does not open.
    expect(() => decrypt(key!, sealed, { aad: AAD("session") })).toThrow();
  });

  it("asks for the key again when the remembered ciphertext was altered", async () => {
    await saveAISettings(testSettings, { rememberKey: true });
    const { secret } = await readRawSecrets();
    for (const index of [1, 7, 21, secret!.length - 1]) {
      const altered = secret!.slice();
      altered[index] = altered[index]! ^ 1;
      await writeRawSecret("secret", altered);
      resetAISettingsCacheForTests();
      expect(await loadAISettings()).toBeNull();
      expect((await loadAISettingsDraft())?.apiKey).toBe("");
    }
    // Cut short.
    await writeRawSecret("secret", secret!.slice(0, 20));
    resetAISettingsCacheForTests();
    expect(await loadAISettings()).toBeNull();
  });

  it("asks for the key again when the ciphertext for the tab was altered", async () => {
    await saveAISettings(testSettings, { rememberKey: false });
    const stored = fromBase64(sessionStorage.getItem("db-schema-viewer:ai-settings-key")!);
    stored[stored.length - 1] = stored[stored.length - 1]! ^ 1;
    sessionStorage.setItem("db-schema-viewer:ai-settings-key", toBase64(stored));
    resetAISettingsCacheForTests();
    expect(await loadAISettings()).toBeNull();
    sessionStorage.setItem("db-schema-viewer:ai-settings-key", "not base64!");
    resetAISettingsCacheForTests();
    expect(await loadAISettings()).toBeNull();
  });

  it("does not open a ciphertext under another key", async () => {
    await saveAISettings(testSettings, { rememberKey: true });
    await writeRawSecret("key", generateKey());
    resetAISettingsCacheForTests();
    expect(await loadAISettings()).toBeNull();
  });

  it("does not open a ciphertext moved from the tab's storage to the device's", async () => {
    await saveAISettings(testSettings, { rememberKey: false });
    const moved = fromBase64(sessionStorage.getItem("db-schema-viewer:ai-settings-key")!);
    localStorage.setItem(
      "db-schema-viewer:ai-settings",
      JSON.stringify({ model: "gpt-4o", providerId: "openai", rememberKey: true }),
    );
    await writeRawSecret("secret", moved);
    resetAISettingsCacheForTests();
    expect(await loadAISettings()).toBeNull();
  });

  it("opens a ciphertext made elsewhere with the stored key and the right additional data", async () => {
    await saveAISettings(testSettings, { rememberKey: true });
    const { key } = await readRawSecrets();
    const sealed = encrypt(key!, new TextEncoder().encode("sk-other"), { aad: AAD("indexeddb") });
    await writeRawSecret("secret", new Uint8Array([SECRET_FORMAT_VERSION, ...sealed]));
    resetAISettingsCacheForTests();
    expect((await loadAISettings())?.apiKey).toBe("sk-other");
    // The same ciphertext without its version byte, or under an unknown version, is refused.
    for (const stored of [sealed, new Uint8Array([1, ...sealed]), new Uint8Array([3, ...sealed])]) {
      await writeRawSecret("secret", stored);
      resetAISettingsCacheForTests();
      expect(await loadAISettings()).toBeNull();
    }
    // A label of another version does not open either.
    const other = encrypt(key!, new TextEncoder().encode("sk-other"), {
      aad: ctx("db-schema-viewer/v3/ai-key", new TextEncoder().encode("indexeddb:db-schema-viewer-secrets")),
    });
    await writeRawSecret("secret", new Uint8Array([SECRET_FORMAT_VERSION, ...other]));
    resetAISettingsCacheForTests();
    expect(await loadAISettings()).toBeNull();
  });

  it("clears the key and every ciphertext", async () => {
    await saveAISettings(testSettings, { rememberKey: true });
    await clearAISettings();
    const databases = (await indexedDB.databases()).map((db) => db.name);
    expect(databases).not.toContain("db-schema-viewer-secrets");
    expect(sessionStorage.getItem("db-schema-viewer:ai-settings-key")).toBeNull();
  });

  describe("when another tab saves another provider", () => {
    const other = { model: "claude", providerId: "anthropic", providerName: "Anthropic", providerNpm: "@ai-sdk/anthropic", providerApi: "https://api.anthropic.com/v1" };
    /** The settings are shared by the tabs; the memory and the sessionStorage are this tab's. */
    const saveInOtherTab = (settings: object) => localStorage.setItem("db-schema-viewer:ai-settings", JSON.stringify(settings));

    it.each([true, false])("does not send it the key of this tab (remembered: %s)", async (rememberKey) => {
      await saveAISettings(testSettings, { rememberKey });
      saveInOtherTab({ ...other, rememberKey });
      expect(await loadAISettings()).toBeNull();
      expect(await loadAISettingsDraft()).toMatchObject({ providerId: "anthropic", apiKey: "" });
      // Nor after a reload of this tab
      resetAISettingsCacheForTests();
      expect(await loadAISettings()).toBeNull();
      // Back to the first provider, its key is still there
      saveInOtherTab({ ...testSettings, apiKey: undefined, rememberKey });
      expect((await loadAISettings())?.apiKey).toBe("test-key-123");
    });

    it("does not send the key to another endpoint, or to the same provider at another address", async () => {
      await saveAISettings(testSettings, { rememberKey: false });
      saveInOtherTab({ ...testSettings, apiKey: undefined, customEndpoint: "https://elsewhere.example/v1", customModel: "m", rememberKey: false });
      expect((await loadAISettings())?.apiKey).toBe("");
      saveInOtherTab({ ...testSettings, apiKey: undefined, providerApi: "https://elsewhere.example/v1", rememberKey: false });
      expect(await loadAISettings()).toBeNull();
    });

    it("keeps the key when the other tab only changes the model", async () => {
      await saveAISettings(testSettings, { rememberKey: false });
      saveInOtherTab({ ...testSettings, apiKey: undefined, model: "gpt-5", rememberKey: false });
      expect(await loadAISettings()).toMatchObject({ model: "gpt-5", apiKey: "test-key-123" });
    });
  });

  it("still opens a key saved before its recipient was written beside it", async () => {
    await saveAISettings(testSettings, { rememberKey: false });
    sessionStorage.removeItem("db-schema-viewer:ai-settings-key-for");
    resetAISettingsCacheForTests();
    expect((await loadAISettings())?.apiKey).toBe("test-key-123");
  });

  it("reports settings the browser did not keep", async () => {
    expect(await saveAISettings(testSettings, { rememberKey: true })).toBe(true);
    expect(wereAISettingsKept()).toBe(true);
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    try {
      expect(await saveAISettings({ ...testSettings, model: "gpt-5" }, { rememberKey: true })).toBe(false);
      expect(wereAISettingsKept()).toBe(false);
    } finally {
      full.mockRestore();
    }
  });
});
