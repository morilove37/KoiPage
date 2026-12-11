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
 * The locale tool ("转区工具") and the Magpie window-scaling tool live on the
 * dedicated 实用工具 page (`/tools`), not here.
 *
 * Data access goes through `@/lib/db` (which awaits the connection and
 * migrations) and `@/features/io/io` (launcher commands). Command failures
 * reject with a **plain string**, so every `catch` uses `errorMessage`.
 */

import { SettingsSectionNav } from './SettingsSectionNav';
import { ScanRootsSection } from './sections/ScanRootsSection';
import { ThemeSection } from './sections/ThemeSection';
import { LocalizationSection } from './sections/LocalizationSection';
import { DataSection } from './sections/DataSection';
import { WindowSection } from './sections/WindowSection';
import { MetadataSection } from './sections/MetadataSection';
import { AccountDeletionSection } from './sections/AccountDeletionSection';
import { FeedbackSection } from './sections/FeedbackSection';
import { AboutSection } from './sections/AboutSection';
import {
  AiSection,
  AnnouncementsSection,
  BangumiSyncSection,
  BirthdaySection,
  HotkeySection,
  LanguageSection,
  LogsSection,
  MaintenanceSection,
  PathsSection,
  ProxySection,
  SupportCard,
} from './sections/SimpleSections';

export default function SettingsPage() {
  return (
    <div className="flex max-w-7xl items-start gap-6 p-6">
      <aside className="sticky top-6 z-10 max-h-[calc(100dvh-6rem)] w-36 shrink-0 overflow-y-auto">
        <SettingsSectionNav />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <header className="page-header section-page-header -mt-6 -mb-2 pt-6 pb-2">
          <h1 className="text-xl font-semibold">设置</h1>
        </header>

        <ScanRootsSection />
        <ThemeSection />
        <LanguageSection />
        <WindowSection />
        <LocalizationSection />
        <MetadataSection />
        <ProxySection />
        <AiSection />
        <BangumiSyncSection />
        <BirthdaySection />
        <DataSection />
        <PathsSection />
        <LogsSection />
        <MaintenanceSection />
        <HotkeySection />
        <AnnouncementsSection />
        <AccountDeletionSection />
        <FeedbackSection />
        <AboutSection />
        <SupportCard />
      </div>
    </div>
  );
}
