import type { AISettings } from "db-schema-toolkit/ai";
import { isConfigured, toLanguageCode, type SettingsStorage } from "llm-connect";
import { createSecretStore } from "./secret-store";

export type { AISettings } from "db-schema-toolkit/ai";

/**
 * AI settings storage.
 *
 * Non-secret settings live in localStorage. The API key is never stored in
 * clear text: it is encrypted with XChaCha20-Poly1305 via pqbox, under a
 * random 256-bit key kept in IndexedDB (see `secret-store.ts`). When
 * "remember" is on, the ciphertext goes to IndexedDB; otherwise to
 * sessionStorage, so the key survives a reload and is gone with the tab.
 *
 * The settings are shared by every tab, the key of a session or in memory is not: a tab could
 * send its key to the provider another tab had just saved. So the key goes with its recipient,
 * and is only read for settings that name the same one.
 *
 * Code running on this origin (an XSS, or another project page at the old
 * address, maxgfr.github.io) can read the key and the ciphertext together; the
 * Content-Security-Policy is what protects against injected script.
 *
 * Every name carries the app's name: the old address is one origin for all
 * the account's project pages, so their storage there is shared.
 */

export interface StoredAISettings extends AISettings {
  rememberKey: boolean;
}

interface SaveOptions {
  rememberKey: boolean;
}

const SETTINGS_KEY = "db-schema-viewer:ai-settings";
const DB_NAME = "db-schema-viewer-secrets";
const SESSION_KEY = "db-schema-viewer:ai-settings-key";

const STRING_FIELDS = [
  "model",
  "providerId",
  "providerName",
  "providerNpm",
  "providerApi",
  "customEndpoint",
  "customModel",
  "language",
] as const;

const secrets = createSecretStore({ dbName: DB_NAME, sessionKey: SESSION_KEY });
/** The key as last saved or decrypted, and who it is for; null until read once. */
let memoryKey: { apiKey: string; recipient: string } | null = null;
/** Whether the last save was kept by the browser. */
let lastSaveKept = true;

/** Drops the decrypted key kept in memory, as a page reload would. */
export function resetAISettingsCacheForTests(): void {
  memoryKey = null;
  lastSaveKept = true;
}

function readItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function removeItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing to clean up
  }
}

/** The saved preferences without the key: string fields only, `model` always set. Null when none. */
function readPrefs(): StoredAISettings | null {
  const raw = readItem(SETTINGS_KEY);
  if (raw === null) return null;
  let prefs: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) prefs = parsed as Record<string, unknown>;
  } catch {
    // Corrupted preferences: start from the defaults
  }
  const settings: Record<string, unknown> = { apiKey: "", model: "" };
  for (const field of STRING_FIELDS) {
    const value = prefs[field];
    if (typeof value === "string" && value) settings[field] = value;
  }
  settings.rememberKey = prefs.rememberKey === true;
  return settings as unknown as StoredAISettings;
}

/** Who receives the key: the endpoint, or the provider's package and address. As llm-connect picks them. */
function recipientOf({ customEndpoint, providerId, providerNpm, providerApi }: AISettings): string {
  const url = (value?: string) => (value ?? "").trim().replace(/\/+$/, "");
  const endpoint = url(customEndpoint);
  return endpoint ? `endpoint ${endpoint}` : `provider ${providerId ?? ""} ${providerNpm ?? ""} ${url(providerApi)}`;
}

/* ---------- API ---------- */

/** Saves the settings; false when the browser did not keep them (storage full or blocked). */
export async function saveAISettings(settings: AISettings, { rememberKey }: SaveOptions): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const language = settings.language ? toLanguageCode(settings.language) : undefined;
  const { apiKey, ...prefs } = { ...settings, language };
  const stored = writeItem(SETTINGS_KEY, JSON.stringify({ ...prefs, rememberKey }));
  const recipient = recipientOf(settings);
  memoryKey = { apiKey, recipient };
  const keyKept = await secrets.write(apiKey, rememberKey, recipient);
  lastSaveKept = stored && keyKept;
  return lastSaveKept;
}

/** Whether the last save was kept; when false the settings only last for this page. */
export function wereAISettingsKept(): boolean {
  return lastSaveKept;
}

/** Saved settings even when the key is missing, so the settings form can be prefilled. */
export async function loadAISettingsDraft(): Promise<StoredAISettings | null> {
  if (typeof window === "undefined") return null;
  const prefs = readPrefs();
  if (!prefs) return null;
  const recipient = recipientOf(prefs);
  if (memoryKey?.recipient === recipient) return withLanguageCode({ ...prefs, apiKey: memoryKey.apiKey });
  const apiKey = await secrets.read(prefs.rememberKey, recipient);
  // Not kept when there is none: another tab may still be writing it
  if (apiKey) memoryKey = { apiKey, recipient };
  return withLanguageCode({ ...prefs, apiKey });
}

/** Saved settings that can call a model: a key, or a custom endpoint with its model. */
export async function loadAISettings(): Promise<StoredAISettings | null> {
  const draft = await loadAISettingsDraft();
  return draft && isConfigured(draft) ? draft : null;
}

// Versions before 2.1 stored the language by name ("French")
function withLanguageCode(saved: StoredAISettings): StoredAISettings {
  return saved.language ? { ...saved, language: toLanguageCode(saved.language) } : saved;
}

export async function clearAISettings(): Promise<void> {
  if (typeof window === "undefined") return;
  memoryKey = null;
  removeItem(SETTINGS_KEY);
  await secrets.destroy();
}

/** The storage above, for llm-connect's settings store. */
export const aiSettingsStorage: SettingsStorage = {
  load: loadAISettings,
  loadDraft: loadAISettingsDraft,
  save: async (settings, options) => { await saveAISettings(settings, options); },
  clear: clearAISettings,
};
