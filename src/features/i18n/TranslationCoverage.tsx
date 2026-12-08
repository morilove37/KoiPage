/**
 * 语言区块的覆盖率提示（C7 收尾件）。
 *
 * 挂法（设置页被别的改动占着，这里只导出组件）：
 *   import { TranslationCoverage } from "@/features/i18n/TranslationCoverage";
 *   ...
 *   <TranslationCoverage />
 * 放在 `SettingsPage` 的「语言」区块里、语言下拉框下面即可，不需要任何 props。
 *
 * 为什么用「估算总量」而不是真实总量：真正的分母是全部界面文案，而它们分散在
 * 97 个组件里、大部分还是硬编码中文，没有可靠的运行时枚举手段。写死一个约数比
 * 编一个假的精确数字诚实：用户看到的百分比本来就是「铺开进度」，不是 KPI。
 */
import { useMemo } from "react";

import { DICTIONARY } from "@/lib/i18n-dictionary";
import { useTranslate } from "@/lib/i18n";

/**
 * 估算的界面文案总量。取值依据：侧边栏 + 全部页面骨架（标题、区块标题、按钮、
 * 空态、确认框、错误提示）在中文版本里大约 800 条。每接入一批页面就往上调这个
 * 数字没有意义 —— 它是分母，不是进度条的目标；只有当整个界面都接完时才等于分子。
 */
const ESTIMATED_TOTAL_STRINGS = 800;

/** 字典里实际的 key 数量。导出给测试和报告用，避免两处各数一遍。 */
export function translatedKeyCount(): number {
  return Object.keys(DICTIONARY).length;
}

export function TranslationCoverage() {
  const t = useTranslate();
  // 字典是模块级常量，切语言时不会变，所以只在挂载时数一次。
  const translated = useMemo(translatedKeyCount, []);
  const percent = Math.round((translated / ESTIMATED_TOTAL_STRINGS) * 100);

  return (
    <div className="mt-2 space-y-1 text-xs text-muted-foreground">
      <p data-i18n-coverage={percent}>
        {t("settings.language.coverage", {
          translated,
          total: ESTIMATED_TOTAL_STRINGS,
          percent,
        })}
      </p>
      <p>{t("settings.language.coverageHint")}</p>
    </div>
  );
}
