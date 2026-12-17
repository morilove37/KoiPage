/**
 * i18n-dictionary — 全量词条的聚合 barrel（兼容入口）。
 *
 * 原先这里是 ~190KB 的单一 `DICTIONARY` 对象，被 `i18n-runtime.ts` 静态导入后
 * 整包进入主入口 chunk。现在词条按语种拆到 `i18n-locale-zh-cn.ts` 与
 * `i18n-locale-en.ts`，运行时 `i18n-runtime.ts` 只在需要时 `import()` 对应语种。
 *
 * 这个文件保留原来的对外形态：`DICTIONARY` 仍是 `Record<key, { "zh-CN": string; en: string; enOne?: string }>`，
 * 并且是运行时共享注册表本身（同一个对象引用）。import 本模块的副作用是把两种语言
 * 全量注册进去，因此：
 * - `tests/i18n.test.mjs`、`src/features/i18n/TranslationCoverage.tsx` 的
 *   `import { DICTIONARY } from "@/lib/i18n-dictionary"` 继续可用且是全量；
 * - 对 `DICTIONARY` 的临时增删改会被 `translate()` 立即看到。
 *
 * 注意：应用运行时代码不要静态 import 本文件（会把全量词条重新拉回主 chunk）；
 * 只有测试、覆盖率工具和需要全量词条的离线工具才使用它。
 */
import { DICTIONARY as RUNTIME_DICTIONARY, registerLocale } from "./i18n-runtime.ts";
import { ZH_CN_STRINGS } from "./i18n-locale-zh-cn.ts";
import { EN_STRINGS, EN_ONE_STRINGS } from "./i18n-locale-en.ts";

registerLocale("zh-CN", { strings: ZH_CN_STRINGS });
registerLocale("en", { strings: EN_STRINGS, one: EN_ONE_STRINGS });

export type { DictionaryEntry } from "./i18n-runtime.ts";

/** 全量词条（zh-CN + en + enOne），与运行时注册表是同一个对象。 */
export const DICTIONARY: Record<string, ReturnType<typeof makeEntry>> = RUNTIME_DICTIONARY;

function makeEntry(): { "zh-CN": string; en: string; enOne?: string } {
  return { "zh-CN": "", en: "" };
}
