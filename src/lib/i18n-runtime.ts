import { useCallback } from "react";
import { create } from "zustand";
// 默认语种（简体中文）随运行时同步可用，首帧及事件处理器里 currentTranslate
// 都不会显示裸 key；体积最大的英文包不在主入口，由 ensureLocale() 动态加载。
import { ZH_CN_STRINGS } from "./i18n-locale-zh-cn.ts";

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

/**
 * 一条词条：两种语言必填，英文可选单数形式。
 *
 * `DICTIONARY` 现在是一个**共享注册表**：本模块不再静态导入各语种大包，
 * 由 `i18n-locale-*.ts` 在加载后调用 {@link registerLocale} 写入同一个对象。
 * 这样：
 * - 运行时只有在真正需要某种语言时才 `import()` 那个语种模块（见 {@link ensureLocale}）；
 * - 测试与覆盖率工具从 `i18n-dictionary.ts`（聚合 barrel）拿到的仍是同一份全量对象，
 *   对它的临时增删改会立刻被 `translate()` 看到。
 */
export type DictionaryEntry = Record<Locale, string> & { enOne?: string };

export const DICTIONARY: Record<string, DictionaryEntry> = {};

export interface LocaleSource {
  strings: Record<string, string>;
  /** 英文单数形式，仅 en 使用。 */
  one?: Record<string, string>;
}

/**
 * 把一种语言的词条合并进共享注册表。重复注册是幂等的。
 * `locale` 决定写入 `zh-CN` 还是 `en` 字段，`one` 写入 `enOne`。
 */
export function registerLocale(locale: Locale, source: LocaleSource): void {
  let changed = false;
  for (const [key, value] of Object.entries(source.strings)) {
    if (typeof value !== "string") continue;
    if (!Object.prototype.hasOwnProperty.call(DICTIONARY, key)) {
      DICTIONARY[key] = { "zh-CN": "", en: "" };
    }
    if (DICTIONARY[key][locale] !== value) {
      DICTIONARY[key][locale] = value;
      changed = true;
    }
  }
  if (source.one) {
    for (const [key, value] of Object.entries(source.one)) {
      if (typeof value !== "string") continue;
      if (!Object.prototype.hasOwnProperty.call(DICTIONARY, key)) {
        DICTIONARY[key] = { "zh-CN": "", en: "" };
      }
      if (DICTIONARY[key].enOne !== value) {
        DICTIONARY[key].enOne = value;
        changed = true;
      }
    }
  }
  const activeLocale = useLocaleStore.getState().locale;
  if (changed && (locale === activeLocale || locale === DEFAULT_LOCALE)) {
    useLocaleStore.setState(state => ({ dictionaryRevision: state.dictionaryRevision + 1 }));
  }
}

/** 已加载（或正在加载）的语种模块，避免重复请求。 */
const localeLoaders: Partial<Record<Locale, () => Promise<LocaleSource>>> = {
  "zh-CN": () => import("./i18n-locale-zh-cn.ts").then(module => ({ strings: module.ZH_CN_STRINGS })),
  en: () => import("./i18n-locale-en.ts").then(module => ({ strings: module.EN_STRINGS, one: module.EN_ONE_STRINGS })),
};
const localePromises = new Map<Locale, Promise<void>>();
const loadedLocales = new Set<Locale>();

/**
 * 确保某语种的词条已注册。首次调用会动态 `import()` 对应语种 chunk；
 * 并发调用共享同一个 Promise。加载失败时 Promise 也会 reject，且不会标记为已加载，
 * 便于下一次调用重试。
 */
export function ensureLocale(locale: Locale): Promise<void> {
  if (loadedLocales.has(locale)) return Promise.resolve();
  const pending = localePromises.get(locale);
  if (pending) return pending;
  const loader = localeLoaders[locale];
  if (!loader) return Promise.resolve();
  const promise = loader()
    .then(source => {
      // 仅注册当前新加载的语种，避免重复写入已注册语种。
      registeredSources.set(locale, source);
      registerLocale(locale, source);
      loadedLocales.add(locale);
    })
    .catch(cause => {
      localePromises.delete(locale);
      throw cause;
    });
  localePromises.set(locale, promise);
  return promise;
}

/** 是否已加载指定语种（调试/测试用）。 */
export function isLocaleLoaded(locale: Locale): boolean {
  return loadedLocales.has(locale);
}

const registeredSources = new Map<Locale, LocaleSource>();

/** 仅测试用：清空加载状态（不删 DICTIONARY 中的现有词条）。 */
export function resetLocaleLoaderForTests(): void {
  loadedLocales.clear();
  localePromises.clear();
  registeredSources.clear();
}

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
  /** Bumped whenever a locale chunk finishes registering, so subscribers re-render. */
  dictionaryRevision: number;
}

export const useLocaleStore = create<LocaleState>(() => ({
  loaded: false,
  locale: DEFAULT_LOCALE,
  dictionaryRevision: 0,
}));

// 默认语种同步注册（必须在 useLocaleStore 声明之后：registerLocale 会 bump 版本）。
registeredSources.set("zh-CN", { strings: ZH_CN_STRINGS });
loadedLocales.add("zh-CN");
registerLocale("zh-CN", { strings: ZH_CN_STRINGS });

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
  const localized = entry[locale];
  const fallback = localized !== undefined && localized !== "" ? localized : entry[DEFAULT_LOCALE];
  // Only the English side has a singular form, and only when the string that
  // actually renders is the English one: a half-translated entry falls back to
  // Chinese, and dropping an English singular into a Chinese template would
  // produce "Delete 1 tag?" glued to Chinese surroundings.
  const singular = fallback === entry.en && entry.en !== "" ? entry.enOne : undefined;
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
  // 订阅注册版本：首帧语种 chunk 尚未加载时界面回退到 key / 中文，加载完成后
  // 必须让所有调用方重渲染一次，否则会停在未翻译状态；同时放进 useCallback 依赖
  // 让接收 `t` 的 React.memo 子组件也能跟着刷新。
  const dictionaryRevision = useLocaleStore(state => state.dictionaryRevision);
  return useCallback(
    (key: string, params?: Record<string, string | number>) => {
      void dictionaryRevision;
      return translate(locale, key, params);
    },
    [locale, dictionaryRevision],
  );
}

/**
 * Non-hook translation for event handlers, timers and other places a hook cannot
 * run. It reads the store at call time, so it always sees the latest language.
 */
export function currentTranslate(key: string, params?: Record<string, string | number>): string {
  return translate(useLocaleStore.getState().locale, key, params);
}
