import { useMemo } from "react";

import { DICTIONARY } from "@/lib/i18n-dictionary";
import { useTranslate } from "@/lib/i18n";

// 约 730 条原词条加扫描得到的约 3300 个不同中文字符串，扣除部分数据和重复项。
// 仅估算界面翻译进度，包含尚未迁移的页面。
const ESTIMATED_TOTAL_STRINGS = 3800;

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
