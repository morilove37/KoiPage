import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The i18n kernel talks to Tauri's SQLite through `./db`. Replace only that
// boundary so the store, the revision guard and the dictionary logic run under
// plain Node, and give the sibling dictionary import the extension Node's ESM
// resolver needs (Vite resolves it extensionless).
const dbModule = `
  export async function settingsGet(key) { return globalThis.i18nTestDatabase.get(key); }
  export async function settingsSet(key, value) { return globalThis.i18nTestDatabase.set(key, value); }
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.match(/\/i18n\.ts$/)) {
      if (specifier === "./db") {
        return { url: `data:text/javascript,${encodeURIComponent(dbModule)}`, shortCircuit: true };
      }
      if (specifier === "./i18n-dictionary") return nextResolve("./i18n-dictionary.ts", context);
    }
    return nextResolve(specifier, context);
  },
});

globalThis.i18nTestDatabase = { get: () => null, set: () => {} };

const i18n = await import("../src/lib/i18n.ts");
const { DICTIONARY } = await import("../src/lib/i18n-dictionary.ts");

/** Fresh module state per test: the revision guard and store are module-global. */
function createI18n({ stored = null, failWrite = false } = {}) {
  const values = new Map(stored === null ? [] : [[i18n.LOCALE_SETTING, stored]]);
  const writes = [];
  globalThis.i18nTestDatabase = {
    get: key => values.get(key) ?? null,
    set(key, value) {
      if (failWrite) throw new Error("disk unavailable");
      writes.push({ key, value });
      values.set(key, value);
    },
  };
  i18n.useLocaleStore.setState({ loaded: false, locale: i18n.DEFAULT_LOCALE });
  return { values, writes };
}

test("a known key returns the copy for the requested language", () => {
  assert.equal(i18n.translate("zh-CN", "nav.library"), "游戏库");
  assert.equal(i18n.translate("en", "nav.library"), "Library");
  assert.notEqual(i18n.translate("en", "nav.settings"), i18n.translate("zh-CN", "nav.settings"));
});

test("English picks the singular form when count is exactly one", () => {
  // Chinese has no singular, so the same lookup must not change there.
  assert.equal(i18n.translate("en", "home.countGames", { count: 1 }), "1 game");
  assert.equal(i18n.translate("en", "home.countGames", { count: 2 }), "2 games");
  assert.equal(i18n.translate("en", "home.countGames", { count: 0 }), "0 games");
  assert.equal(i18n.translate("zh-CN", "home.countGames", { count: 1 }), "1 部");
  // A count arriving as a numeric string still counts: `String(1) === "1"` is
  // false, so the comparison must not rely on coercion.
  assert.equal(i18n.translate("en", "home.countGames", { count: "1" }), "1 game");
  // Keys without `enOne` keep the plural form for every count.
  assert.equal(i18n.translate("en", "friends.pendingCount", { count: 1 }), "1 pending");
  // Multi-line entries carry their singular form too.
  assert.equal(i18n.translate("en", "friends.worksCount", { label: "X ", count: 1 }), "X : 1 game");
  assert.equal(i18n.translate("en", "friends.worksCount", { label: "X ", count: 3 }), "X : 3 games");
});

test("the singular form is English-only and matches the plural's placeholders", () => {
  const names = value => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  const offenders = [];
  for (const [key, entry] of Object.entries(DICTIONARY)) {
    if (entry.enOne === undefined) continue;
    if (typeof entry.enOne !== "string" || entry.enOne.trim().length === 0) {
      offenders.push(`${key}: blank enOne`);
      continue;
    }
    // A singular that drops `{count}` would render a sentence with no number.
    if (JSON.stringify(names(entry.enOne)) !== JSON.stringify(names(entry.en))) {
      offenders.push(`${key}: enOne placeholders [${names(entry.enOne)}] vs en [${names(entry.en)}]`);
    }
    if (/\p{Script=Han}/u.test(entry.enOne)) offenders.push(`${key}: enOne contains Chinese`);
  }
  assert.deepEqual(offenders, [], `bad singular forms:\n${offenders.join("\n")}`);
});

test("an unknown key comes back verbatim so a missing label is visible", () => {
  assert.equal(i18n.translate("zh-CN", "nav.does-not-exist"), "nav.does-not-exist");
  assert.equal(i18n.translate("en", "settings.language.missing"), "settings.language.missing");
  // Inherited object members must not leak in as "translations".
  assert.equal(i18n.translate("en", "constructor"), "constructor");
  assert.equal(i18n.translate("en", "__proto__"), "__proto__");
});

test("placeholders are replaced, including repeated and numeric ones", () => {
  const messages = {
    "test.one": { "zh-CN": "你好，{name}！", en: "Hello, {name}!" },
    "test.many": { "zh-CN": "{count} 个游戏，共 {count} 个", en: "{count} games, {count} in total" },
    "test.number": { "zh-CN": "第 {index} 项", en: "Item {index}" },
    "test.missing-param": { "zh-CN": "你好，{name}！", en: "Hello, {name}!" },
  };
  for (const [key, value] of Object.entries(messages)) DICTIONARY[key] = value;
  try {
    assert.equal(i18n.translate("en", "test.one", { name: "YG" }), "Hello, YG!");
    assert.equal(i18n.translate("zh-CN", "test.one", { name: "YG" }), "你好，YG！");
    assert.equal(i18n.translate("en", "test.many", { count: 3 }), "3 games, 3 in total");
    assert.equal(i18n.translate("en", "test.number", { index: 7 }), "Item 7");
    // An unfilled placeholder stays readable instead of rendering "undefined".
    assert.equal(i18n.translate("en", "test.missing-param", {}), "Hello, {name}!");
  } finally {
    for (const key of Object.keys(messages)) delete DICTIONARY[key];
  }
});

test("a locale missing from an entry falls back to Chinese instead of throwing", () => {
  DICTIONARY["test.zh-only"] = { "zh-CN": "只有中文" };
  try {
    assert.equal(i18n.translate("en", "test.zh-only"), "只有中文");
    assert.equal(i18n.translate("ja-JP", "nav.home"), "首页");
    assert.equal(i18n.translate(undefined, "nav.home"), "首页");
  } finally {
    delete DICTIONARY["test.zh-only"];
  }
});

test("every dictionary entry carries both languages and closes its placeholders", () => {
  const keys = Object.keys(DICTIONARY);
  assert.ok(keys.length >= 20, `expected a real dictionary, got ${keys.length} keys`);
  for (const key of keys) {
    for (const locale of ["zh-CN", "en"]) {
      const value = DICTIONARY[key]?.[locale];
      assert.equal(typeof value, "string", `${key}/${locale} is not a string`);
      assert.ok(value.trim().length > 0, `${key}/${locale} is empty`);
      assert.ok(!/[\uFFFD]/.test(value), `${key}/${locale} contains a replacement character`);
      const opened = (value.match(/\{/g) ?? []).length;
      const closed = (value.match(/\}/g) ?? []).length;
      assert.equal(opened, closed, `${key}/${locale} has unbalanced braces: ${value}`);
      for (const match of value.matchAll(/\{([^}]*)\}/g)) {
        assert.match(match[1], /^\w+$/, `${key}/${locale} has a malformed placeholder: ${match[0]}`);
      }
    }
  }
});

test("the nav keys cover every sidebar entry", () => {
  for (const key of [
    "nav.home", "nav.library", "nav.folders", "nav.player", "nav.insights",
    "nav.tools", "nav.tags", "nav.friends", "nav.settings",
  ]) {
    assert.ok(DICTIONARY[key], `${key} is missing`);
  }
  for (const key of ["common.save", "common.cancel", "common.delete", "common.confirm", "common.retry", "common.loading", "app.name"]) {
    assert.ok(DICTIONARY[key], `${key} is missing`);
  }
});

test("the stored locale loads, and an unreadable value falls back to Chinese", async () => {
  createI18n({ stored: "en" });
  await i18n.loadLocale();
  assert.equal(i18n.useLocaleStore.getState().locale, "en");
  assert.equal(i18n.useLocaleStore.getState().loaded, true);

  createI18n({ stored: "klingon" });
  await i18n.loadLocale();
  assert.equal(i18n.useLocaleStore.getState().locale, "zh-CN");

  createI18n({ stored: null });
  await i18n.loadLocale();
  assert.equal(i18n.useLocaleStore.getState().locale, "zh-CN");
  assert.equal(i18n.useLocaleStore.getState().loaded, true);
});

test("choosing a language persists it and survives a stale startup read", async () => {
  const pending = Promise.withResolvers();
  const { writes } = createI18n();
  globalThis.i18nTestDatabase.get = () => pending.promise;

  const startup = i18n.loadLocale();
  await i18n.setLocale("en");
  assert.equal(i18n.useLocaleStore.getState().locale, "en");
  assert.deepEqual(writes, [{ key: i18n.LOCALE_SETTING, value: "en" }]);

  pending.resolve("zh-CN");
  await startup;
  assert.equal(i18n.useLocaleStore.getState().locale, "en", "the startup read must not undo the click");
});

test("a failed write keeps the chosen language on screen", async context => {
  context.mock.method(console, "warn", () => {});
  createI18n({ failWrite: true });
  await i18n.setLocale("en");
  assert.equal(i18n.useLocaleStore.getState().locale, "en");
  assert.equal(i18n.currentTranslate("nav.home"), "Home");
});

test("the action, status and time vocabularies are complete", () => {
  // These three groups are the vocabulary every page pulls from. A missing entry
  // here does not fail loudly at runtime — `translate` returns the key itself —
  // so the list is asserted explicitly instead of trusting the dictionary's size.
  const required = {
    "common.": [
      "add", "remove", "rename", "copy", "paste", "import", "export", "open",
      "download", "upload", "select", "selectAll", "clear", "back", "next",
      "previous", "done", "yes", "no", "ok", "none", "all", "more", "less",
      "expand", "collapse",
    ],
    "status.": ["unplayed", "wishlist", "playing", "completed", "onHold", "dropped"],
    "time.": [
      "minute", "hour", "day", "week", "month", "year", "secondsAgo",
      "minutesAgo", "hoursAgo", "daysAgo", "never", "today", "yesterday",
    ],
  };
  for (const [prefix, names] of Object.entries(required)) {
    for (const name of names) {
      const key = prefix + name;
      assert.ok(DICTIONARY[key], `${key} is missing`);
      assert.ok(DICTIONARY[key]["zh-CN"].trim(), `${key} has no Chinese copy`);
      assert.ok(DICTIONARY[key].en.trim(), `${key} has no English copy`);
    }
  }
});

test("no English value still contains Chinese characters", () => {
  // The failure this catches: a key is added with the Chinese text pasted into
  // both fields, so the English UI silently renders Chinese. Han characters in an
  // English string are always a mistake, even for a proper noun like a game title
  // (titles are data, not chrome, and never live in the dictionary).
  const han = /[\u4e00-\u9fff]/;
  const offenders = Object.entries(DICTIONARY)
    .filter(([, entry]) => han.test(entry.en ?? ""))
    .map(([key, entry]) => `${key}: ${entry.en}`);
  assert.deepEqual(offenders, [], `English copy contains Chinese:\n${offenders.join("\n")}`);
});

test("no Chinese value is blank, and every entry has both locales", () => {
  const blank = [];
  for (const [key, entry] of Object.entries(DICTIONARY)) {
    for (const locale of ["zh-CN", "en"]) {
      const value = entry[locale];
      if (typeof value !== "string" || value.trim().length === 0) blank.push(`${key}/${locale}`);
    }
  }
  assert.deepEqual(blank, [], `entries with blank copy:\n${blank.join("\n")}`);
});

test("every key is dot-separated camelCase, never kebab-case", () => {
  // `on_hold` and `select-all` are the tempting spellings; both break the naming
  // rule the dictionary follows, and a kebab segment would also collide with the
  // `{placeholder}` regex used at lookup time.
  const pattern = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;
  const offenders = Object.keys(DICTIONARY).filter(key => !pattern.test(key));
  assert.deepEqual(offenders, [], `keys with a bad shape: ${offenders.join(", ")}`);
});

test("both locales use the same placeholders for a key", () => {
  // A translation that drops `{count}` renders a sentence with no number in it,
  // which no type checker can see. Compare the placeholder sets instead.
  const names = value => new Set([...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]));
  const mismatched = [];
  for (const [key, entry] of Object.entries(DICTIONARY)) {
    const zh = names(entry["zh-CN"] ?? "");
    const en = names(entry.en ?? "");
    const missing = [...zh].filter(name => !en.has(name));
    const extra = [...en].filter(name => !zh.has(name));
    if (missing.length || extra.length) mismatched.push(`${key}: zh-only [${missing}] en-only [${extra}]`);
  }
  assert.deepEqual(mismatched, [], `placeholder mismatch:\n${mismatched.join("\n")}`);
});

test("the dictionary covers the page skeleton, not just the sidebar", () => {
  assert.ok(Object.keys(DICTIONARY).length >= 300, `expected ~300 keys, got ${Object.keys(DICTIONARY).length}`);
  for (const key of [
    "page.home.title", "page.library.title", "page.insights.title", "page.player.title",
    "page.tools.title", "page.tags.title", "page.friends.title", "page.settings.title",
    "page.detail.title",
  ]) {
    assert.ok(DICTIONARY[key], `${key} is missing`);
  }
  for (const group of ["tags.", "friends.", "tools.", "player.", "home.", "error.", "empty.", "confirm."]) {
    const count = Object.keys(DICTIONARY).filter(key => key.startsWith(group)).length;
    assert.ok(count >= 3, `expected several ${group}* keys, got ${count}`);
  }
});

test("currentTranslate follows the store and is not a hook", () => {
  createI18n();
  assert.equal(i18n.currentTranslate("nav.home"), "首页");
  i18n.useLocaleStore.setState({ locale: "en" });
  assert.equal(i18n.currentTranslate("nav.home"), "Home");
  assert.equal(i18n.currentTranslate("missing.key"), "missing.key");
});

test("the account security warning declares that the next release deletes accounts without a bound email", () => {
  assert.equal(i18n.translate("zh-CN", "friends.emailUnboundWarningTitle"), "下次发布新版本将注销所有未绑定邮箱的账号");
  assert.match(i18n.translate("zh-CN", "friends.emailUnboundWarning"), /请立即绑定邮箱/);
  assert.ok(!i18n.translate("zh-CN", "friends.emailUnboundWarningTitle").includes("一个版本后"));
  assert.match(i18n.translate("en", "friends.emailUnboundWarningTitle"), /next release/i);
  assert.match(i18n.translate("en", "friends.emailUnboundWarningTitle"), /without a bound email/i);
  assert.match(i18n.translate("en", "friends.emailUnboundWarning"), /Bind an email now/i);
});