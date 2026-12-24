"use client";

import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  type ReactNode,
} from "react";
import { en } from "./translations/en";
import { fr } from "./translations/fr";
import { de } from "./translations/de";
import { it } from "./translations/it";
import { es } from "./translations/es";
import { zh } from "./translations/zh";
import { ja } from "./translations/ja";
import { ru } from "./translations/ru";

export type Locale = "en" | "fr" | "de" | "it" | "es" | "zh" | "ja" | "ru";

const STORAGE_KEY = "db-schema-viewer-locale";

const allTranslations: Record<Locale, Record<string, string>> = { en, fr, de, it, es, zh, ja, ru };

let globalLocale: Locale = "en";

function isLocale(value: string | null): value is Locale {
  return value !== null && Object.hasOwn(allTranslations, value);
}

/** `?lang=fr` in the address, as the French page links here: the language of this visit, never saved. */
function askedLang(): Locale | null {
  const asked = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("lang");
  return isLocale(asked) ? asked : null;
}

/** Takes `?lang=` out of the address: a language picked here wins over it, after a reload too. */
function forgetAskedLang(): void {
  const url = new URL(location.href);
  if (!url.searchParams.has("lang")) return;
  url.searchParams.delete("lang");
  history.replaceState(history.state, "", url);
}

/** The language the address asks for, else the one picked on this device, else English: the browser's own is not followed. */
function startLocale(): Locale {
  if (typeof window === "undefined") return "en";
  const asked = askedLang();
  if (asked) return asked;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isLocale(stored)) return stored;
  } catch {}
  return "en";
}

function translate(
  locale: Locale,
  key: string,
  params?: Record<string, string | number>,
): string {
  const str = allTranslations[locale]?.[key] ?? allTranslations.en[key] ?? key;
  if (!params) return str;
  // One pass with a replacer function: values are inserted literally ("$&" in a
  // table name stays as is) and placeholders inside a value are never expanded.
  return str.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    return value === undefined ? placeholder : String(value);
  });
}

export function setGlobalLocale(locale: Locale) {
  globalLocale = locale;
}

export function getLocale(): Locale {
  return globalLocale;
}

export function t(
  key: string,
  params?: Record<string, string | number>,
): string {
  return translate(globalLocale, key, params);
}

interface I18nContextType {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextType | null>(null);

export function useTranslation() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useTranslation must be used within I18nProvider");
  return ctx;
}

// Read once at module level to avoid flash of wrong language
const initialLocale: Locale = typeof window !== "undefined" ? startLocale() : "en";
globalLocale = initialLocale;

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback((newLocale: Locale) => {
    forgetAskedLang();
    setLocaleState(newLocale);
    setGlobalLocale(newLocale);
    try {
      localStorage.setItem(STORAGE_KEY, newLocale);
    } catch {}
  }, []);

  const tFn = useCallback(
    (key: string, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  return (
    <I18nContext.Provider value={{ locale, setLocale, t: tFn }}>
      {children}
    </I18nContext.Provider>
  );
}
