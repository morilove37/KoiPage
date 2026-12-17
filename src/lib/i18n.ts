import { settingsGet, settingsSet } from "./db";
import { DEFAULT_LOCALE, LOCALE_SETTING, ensureLocale, isLocale, useLocaleStore, type Locale } from "./i18n-runtime.ts";
export * from "./i18n-runtime.ts";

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
          const locale = isLocale(value) ? value : DEFAULT_LOCALE;
          useLocaleStore.setState({ loaded: true, locale });
          void ensureLocale(locale).catch(cause => console.warn("[i18n] locale chunk:", cause));
          // 另一语种在后台预热，切换语言时无需等待网络/磁盘。
          const other: Locale = locale === "en" ? "zh-CN" : "en";
          void ensureLocale(other).catch(() => {});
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
  await ensureLocale(locale).catch(cause => console.warn("[i18n] locale chunk:", cause));
  try {
    await settingsSet(LOCALE_SETTING, locale);
  } catch (cause) {
    console.warn("[i18n] saving locale:", cause);
  }
}
