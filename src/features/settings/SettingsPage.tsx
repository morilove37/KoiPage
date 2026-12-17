/**
 * 设置页 — `/settings`。
 *
 * 这里只保留「布局 + 段落顺序」。每一段自己的取数、写入与错误处理都在
 * `./sections/` 下的独立文件里，理由有两条：
 *
 *   1. 1300 行的单文件里，改一个下拉框要先在十几个 section 之间定位；
 *   2. 某一段的后端命令失败时，只需要读那一个文件，而不是整页。
 *
 * 段落顺序即视觉顺序，不要随手调换：`SettingsSectionNav` 的锚点跳转依赖
 * 这些 `id` 存在（id 定义在各 section 内部，与 nav 里的字面量一一对应）。
 *
 * 加载策略：较重的段落正文（路径检查、同步、备份数据、维护诊断、反馈、
 * 关于、账号注销……）在各自的 section 文件里用 `React.lazy` + `DeferredPanel`
 * 按需挂载：滚入视口、点击「立即加载」或锚点导航命中时才会取数。外层
 * `Section` 与它的 id 始终在 DOM 里，所以侧栏锚点、深链与搜索跳转照常工作。
 *
 * The locale tool ("转区工具") and the Magpie window-scaling tool live on the
 * dedicated 实用工具 page (`/tools`), not here.
 *
 * Data access goes through `@/lib/db` (which awaits the connection and
 * migrations) and `@/features/io/io` (launcher commands). Command failures
 * reject with a **plain string**, so every `catch` uses `errorMessage`.
 */

import { useTranslate } from '@/lib/i18n';
import { useState } from 'react';
import { useAppStore } from '@/store/app';

import { SettingsSectionNav } from './SettingsSectionNav';
import { GeneralSection } from './sections/GeneralSection';
import { ScanRootsSection } from './sections/ScanRootsSection';
import { ThemeSection } from './sections/ThemeSection';
import { MetadataSection } from './sections/MetadataSection';
import {
  AccountSection,
  AboutSection,
  BackupDataSection,
  FeedbackSection,
  MaintenanceSection,
  PathsSection,
  ServicesSections,
  SupportCard,
} from './sections/SimpleSections';

export default function SettingsPage() {
  const t = useTranslate();
  const [showHelp, setShowHelp] = useState(() => {
    try { return localStorage.getItem('koipage.settings.showHelp') === '1'; }
    catch { return false; }
  });
  const soloMode = useAppStore((state) => state.soloMode);
  return (
    <div data-settings-help={showHelp} className="flex max-w-7xl items-start gap-6 p-6">
      <aside className="sticky top-6 z-10 flex max-h-[calc(100dvh-4.5rem)] w-40 shrink-0 flex-col">
        <button type="button" aria-pressed={showHelp}
          className="mb-3 flex shrink-0 items-center justify-between rounded-xl bg-muted/50 px-3 py-2 text-sm hover:bg-muted"
          onClick={() => {
            setShowHelp(!showHelp);
            try { localStorage.setItem('koipage.settings.showHelp', showHelp ? '0' : '1'); }
            catch { /* Keep the in-memory choice when storage is unavailable. */ }
          }}>
          {t('settingsUi.page.showHelp')}
          <span aria-hidden="true" className={showHelp ? 'text-primary' : 'text-muted-foreground'}>{showHelp ? '−' : '+'}</span>
        </button>
        <SettingsSectionNav />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <header className="page-header section-page-header -mt-6 -mb-2 pt-6 pb-2">
          <h1 className="text-xl font-semibold">{t('settingsUi.page.title')}</h1>
        </header>

        <GeneralSection />
        <ThemeSection />

        <ServicesSections group="hotkey" />

        <ScanRootsSection />
        <MetadataSection />
        <PathsSection />

        <ServicesSections group="services" />

        <BackupDataSection />
        <MaintenanceSection />

        <FeedbackSection />
        <AboutSection />
        <SupportCard />
        {!soloMode ? <AccountSection /> : null}
      </div>
    </div>
  );
}
