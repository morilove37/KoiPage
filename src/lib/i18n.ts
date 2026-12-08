import { useCallback } from "react";
import { create } from "zustand";
import { settingsGet, settingsSet } from "./db";
import { DICTIONARY } from "./i18n-dictionary";

/**
 * Interface-language kernel: a locale store, a lookup function and the hooks
 * that bind them to components.
 *
 * WHY NOT i18next
 * The app ships two locales and a few hundred chrome strings. i18next brings a
 * plugin system, a backend loader and a bundle of ~40 KB to do what a Map lookup
 * does; the whole feature would then depend on a library whose API changes far
 * more often than the labels do.
 *
 * WHY NO ICU / PLURAL RULES
 * Simplified Chinese has no plural inflection, and English only needs it for
 * counted nouns ("1 game" / "2 games") — none of which are in the navigation
 * chrome this phase covers. A message-format parser would be dead weight until
 * something actually needs `{count, plural, ...}`, at which point a narrow
 * `count === 1` branch is still cheaper than the parser. `{name}` substitution
 * below covers every string the shell renders.
 *
 * SCOPE
 * This module only translates UI chrome. `lib/localization.ts` is a different
 * feature — it translates VNDB/2DFan *tag names* from offline dictionaries —
 * and the two must stay separate.
 */

export type Locale = "zh-CN" | "en";

/** Settings row holding the chosen UI language. */
export const LOCALE_SETTING = "ui_locale";

/** The app is written in Chinese first, so an absent or unreadable value means Chinese. */
export const DEFAULT_LOCALE: Locale = "zh-CN";

const KNOWN_LOCALES: ReadonlySet<string> = new Set<Locale>(["zh-CN", "en"]);

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && KNOWN_LOCALES.has(value);
}

interface LocaleState {
  /** False until the stored preference has been read (or failed to). */
  loaded: boolean;
  locale: Locale;
}

export const useLocaleStore = create<LocaleState>(() => ({
  loaded: false,
  locale: DEFAULT_LOCALE,
}));

let loadingLocale: Promise<void> | null = null;
/**
 * Bumped by every write. A read that started before a write must not publish its
 * stale value afterwards — that is the bug where picking English flips back to
 * Chinese as soon as the startup read resolves. Same guard as
 * `localization.ts` uses for its own preference.
 */
let localeRevision = 0;

/**
 * Read the stored locale once; concurrent callers share the in-flight read.
 *
 * A failed read leaves the default in place and still marks the store loaded:
 * the language is a preference, not a dependency, so a missing database must not
 * hold the shell hostage.
 */
export function loadLocale(): Promise<void> {
  if (!loadingLocale) {
    const revision = localeRevision;
    loadingLocale = settingsGet(LOCALE_SETTING)
      .then(value => {
        if (revision === localeRevision) {
          useLocaleStore.setState({ loaded: true, locale: isLocale(value) ? value : DEFAULT_LOCALE });
        }
      })
      .catch(cause => {
        console.warn("[i18n] locale setting:", cause);
        if (revision === localeRevision) useLocaleStore.setState({ loaded: true });
      })
      .finally(() => {
        loadingLocale = null;
      });
  }
  return loadingLocale;
}

/**
 * Switch the interface language and persist the choice.
 *
 * The store is updated before the write and the write is allowed to fail: a
 * broken settings row must not swallow a click on the language picker, and the
 * user can simply pick again. The cost of the optimistic update is that a failed
 * save reverts on the next launch, which is a far smaller problem than a dead
 * control.
 */
export async function setLocale(locale: Locale): Promise<void> {
  localeRevision++;
  useLocaleStore.setState({ loaded: true, locale });
  try {
    await settingsSet(LOCALE_SETTING, locale);
  } catch (cause) {
    console.warn("[i18n] saving locale:", cause);
  }
}

/** `{name}` / `{count}` placeholders; deliberately not a general expression syntax. */
const PLACEHOLDER = /\{(\w+)\}/g;

/**
 * Pick the singular English form when `count` is exactly 1.
 *
 * The dictionary can carry an optional `enOne` next to `en`; without it the
 * plural form is used for every count. That covers the whole rule English needs
 * here — "1 game" / "2 games", "1 minute ago" / "2 minutes ago" — without a
 * message-format parser. Chinese has no such form, so `enOne` is English-only
 * and a missing one is never an error.
 */
function pluralize(template: string, one: string | undefined, params?: Record<string, string | number>): string {
  if (one === undefined) return template;
  // `Number(...)` rather than `=== 1`: counts reach here from `array.length` as
  // often as from a template literal, and both spellings of one must agree.
  const count = params?.count;
  return count !== undefined && Number(count) === 1 ? one : template;
}

/**
 * Look `key` up for `locale` and fill `{placeholders}`.
 *
 * A missing key returns the key itself. Rendering `nav.friends` on screen is the
 * point: it is visible, searchable and obviously wrong, whereas an empty string
 * or a thrown error would either look like a layout bug or take a page down for
 * a missing label. An unknown locale (a hand-edited settings row) falls back to
 * Chinese rather than throwing.
 */
export function translate(
  locale: Locale,
  key: string,
  params?: Record<string, string | number>,
): string {
  // `hasOwnProperty`, not a truthiness check: `DICTIONARY["constructor"]` would
  // otherwise resolve to `Object`'s own constructor and render `undefined`.
  if (!Object.prototype.hasOwnProperty.call(DICTIONARY, key)) return key;
  const entry = DICTIONARY[key];
  const fallback = entry[locale] ?? entry[DEFAULT_LOCALE];
  // Only the English side has a singular form, and only when the string that
  // actually renders is the English one: a half-translated entry falls back to
  // Chinese, and dropping an English singular into a Chinese template would
  // produce "Delete 1 tag?" glued to Chinese surroundings.
  const singular = fallback === entry.en ? entry.enOne : undefined;
  const template = pluralize(fallback, singular, params);
  if (!params) return template;
  return template.replace(PLACEHOLDER, (match, name: string) => {
    const value = params[name];
    // An unfilled placeholder stays visible instead of collapsing to "undefined".
    return value === undefined ? match : String(value);
  });
}

/**
 * Translation function bound to the current language.
 *
 * Subscribing through a selector means only the locale change re-renders the
 * component — not every unrelated store write — and the returned callback keeps
 * its identity while the language is stable, so memoized children stay memoized.
 */
export function useTranslate(): (key: string, params?: Record<string, string | number>) => string {
  const locale = useLocaleStore(state => state.locale);
  return useCallback(
    (key: string, params?: Record<string, string | number>) => translate(locale, key, params),
    [locale],
  );
}

/**
 * Non-hook translation for event handlers, timers and other places a hook cannot
 * run. It reads the store at call time, so it always sees the latest language.
 */
export function currentTranslate(key: string, params?: Record<string, string | number>): string {
  return translate(useLocaleStore.getState().locale, key, params);
}
