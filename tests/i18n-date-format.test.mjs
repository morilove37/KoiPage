import assert from "node:assert/strict";
import test from "node:test";
// F2：英文词条改为运行时按需加载；只依赖 i18n-runtime 的纯函数测试需要引入
// 聚合 barrel 让两种语言同步注册（应用内由 i18n.ts 的 ensureLocale 负责）。
import "../src/lib/i18n-dictionary.ts";
import { useLocaleStore, translate } from "../src/lib/i18n-runtime.ts";
import { formatDateTime, formatLocalDate, formatLocalTime } from "../src/lib/date-format.ts";
import { buildPlayTimeSummary, formatPlayDuration } from "../src/features/home/play-time.ts";
import { snapshotDate } from "../src/features/save-backups/model.ts";

test("date and time labels follow a live language change without changing local dates", () => {
  const date = new Date(2026, 11, 13, 17, 23, 45);
  const original = useLocaleStore.getState().locale;
  try {
    for (const locale of ["zh-CN", "en", "zh-CN"]) {
      useLocaleStore.setState({ locale });
      const long = { month: "long", day: "numeric", weekday: "short" };
      assert.equal(formatLocalDate(date, long), date.toLocaleDateString(locale, long));
      assert.equal(formatLocalTime(date), date.toLocaleTimeString(locale));
      assert.equal(formatDateTime(date), date.toLocaleString(locale));
      assert.equal(snapshotDate(date.toISOString()), date.toLocaleString(locale, { hour12: false }));
      assert.equal(snapshotDate("invalid"), "invalid");
      const { week } = buildPlayTimeSummary([], date);
      for (const bucket of week.buckets) {
        assert.equal(bucket.label, new Date(bucket.start).toLocaleDateString(locale, { weekday: "short" }));
      }
      assert.equal(formatPlayDuration(3660), locale === "en" ? "1 hour 1 minute" : "1 小时 1 分钟");
    }
  } finally {
    useLocaleStore.setState({ locale: original });
  }
});

test("common dialog counts distinguish one from zero and many", () => {
  for (const count of [0, 1, 2]) {
    assert.equal(translate("en", "saveBackup.fileCount", { count }), count + (count === 1 ? " file" : " files"));
    assert.equal(translate("zh-CN", "saveBackup.fileCount", { count }), count + " 个文件");
  }
});
