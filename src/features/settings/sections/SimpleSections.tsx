/**
 * 设置页里那些「卡片外壳 + 独立面板」的段落，以及整段懒加载的段落入口。
 *
 * 所有重面板（诊断取数、日志、备份、同步、AI、路径去重……）都用
 * `React.lazy` 拆成独立 chunk，并包在 `DeferredPanel` 里：卡片外壳和锚点 id
 * 立即渲染（侧栏滚动联动 / 深链 / 搜索跳转照常工作），面板正文要等它滚入
 * 视口、用户点「立即加载」、或锚点导航请求定位到该段时才挂载并发起 IPC。
 * 整段懒加载的段落用 `fallbackId` 让占位卡直接带上段落 id。
 */

import { Suspense, lazy } from 'react';

import { useTranslate } from '@/lib/i18n';
import { DeferredPanel, SettingsPanelSkeleton } from '../lazy-panel';
import { Section } from './SettingsPrimitives';

const ProxySettings = lazy(() => import('../ProxySettings').then(module => ({ default: module.ProxySettings })));
const PathRepairPanel = lazy(() => import('../PathRepairPanel').then(module => ({ default: module.PathRepairPanel })));
const MaintenanceSettings = lazy(() =>
  import('../MaintenanceSettings').then(module => ({ default: module.MaintenanceSettings })),
);
const HotkeySettingsPanel = lazy(() =>
  import('../HotkeySettingsPanel').then(module => ({ default: module.HotkeySettingsPanel })),
);
const WebDavSyncPanel = lazy(() =>
  import('../WebDavSyncPanel').then(module => ({ default: module.WebDavSyncPanel })),
);
const AiSettings = lazy(() => import('@/features/ai/AiSettings').then(module => ({ default: module.AiSettings })));
const BangumiSyncSettings = lazy(() =>
  import('@/features/bangumi-sync/BangumiSyncSettings').then(module => ({ default: module.BangumiSyncSettings })),
);
const DataSectionChunk = lazy(() => import('./DataSection').then(module => ({ default: module.DataSection })));
const FeedbackSectionChunk = lazy(() =>
  import('./FeedbackSection').then(module => ({ default: module.FeedbackSection })),
);
const AboutSectionChunk = lazy(() => import('./AboutSection').then(module => ({ default: module.AboutSection })));
const AccountDeletionChunk = lazy(() =>
  import('./AccountDeletionSection').then(module => ({ default: module.AccountDeletionSection })),
);
const SupportSectionChunk = lazy(() => import('../SupportSection').then(module => ({ default: module.SupportSection })));

export function ProxySection() {
  const t = useTranslate();
  return (
    <Section
      id="settings-proxy"
      title={t('settingsUi.section.settingsProxy')}
      description={t('settingsUi.sectionDesc.proxy')}
    >
      <DeferredPanel label={t('settingsUi.deferred.loadPanel')} anchors={['settings-proxy']}>
        <ProxySettings />
      </DeferredPanel>
    </Section>
  );
}

export function AiSection() {
  const t = useTranslate();
  return (
    <Section id="settings-ai" title={t('settingsUi.section.settingsAi')} description={t('settingsUi.sectionDesc.ai')}>
      <DeferredPanel label={t('settingsUi.deferred.loadPanel')} anchors={['settings-ai']}>
        <AiSettings />
      </DeferredPanel>
    </Section>
  );
}

export function BangumiSyncSection() {
  const t = useTranslate();
  return (
    <Section
      id="settings-bangumi-sync"
      title={t('settingsUi.section.settingsBangumiSync')}
      description={t('settingsUi.sectionDesc.bangumi')}
    >
      <DeferredPanel label={t('settingsUi.deferred.loadPanel')} anchors={['settings-bangumi-sync']}>
        <BangumiSyncSettings />
      </DeferredPanel>
    </Section>
  );
}

export function WebDavSyncSection() {
  const t = useTranslate();
  return (
    <Section
      id="settings-webdav"
      title={t('settingsUi.section.settingsWebdav')}
      description={t('settingsUi.sectionDesc.webdav')}
    >
      <DeferredPanel label={t('settingsUi.deferred.loadPanel')} anchors={['settings-webdav']}>
        <WebDavSyncPanel />
      </DeferredPanel>
    </Section>
  );
}

/** 路径检查 + 去重合并面板（`PathRepairPanel` 内部还挂着 `DuplicateMergePanel`）。 */
export function PathsSection() {
  const t = useTranslate();
  return (
    <Section
      id="settings-paths"
      title={t('settingsUi.section.settingsPaths')}
      description={t('settingsUi.sectionDesc.paths')}
    >
      <DeferredPanel label={t('settingsUi.deferred.loadPanel')} anchors={['settings-paths']}>
        <PathRepairPanel />
      </DeferredPanel>
    </Section>
  );
}

/**
 * 维护与诊断：数据库整理、封面缓存统计、运行日志与诊断包导出。
 * 占位卡直接带段落 id；滚入视口、点「立即加载」、或从侧栏搜「日志」点进来
 * （`requestSettingsPanelReveal('settings-logs')`）时才挂载真正的面板。
 */
export function MaintenanceSection() {
  const t = useTranslate();
  return (
    <>
      <DeferredPanel
        fallbackId="settings-maintenance"
        label={t('settingsUi.deferred.loadDiagnostics')}
        anchors={['settings-maintenance', 'settings-logs']}
      >
        <Section
          id="settings-maintenance"
          title={t('settingsUi.section.settingsMaintenance')}
          description={t('settingsUi.sectionDesc.maintenance')}
        >
          <Suspense fallback={<SettingsPanelSkeleton />}>
            <MaintenanceSettings />
          </Suspense>
        </Section>
      </DeferredPanel>
    </>
  );
}

export function HotkeySection() {
  const t = useTranslate();
  return (
    <Section
      id="settings-hotkey"
      title={t('settingsUi.section.settingsHotkey')}
      description={t('settingsUi.sectionDesc.hotkey')}
    >
      <DeferredPanel label={t('settingsUi.deferred.loadPanel')} anchors={['settings-hotkey']}>
        <HotkeySettingsPanel />
      </DeferredPanel>
    </Section>
  );
}

/**
 * 首页静态段落之外的服务类段落。
 * - `hotkey`：紧跟在外观之后（属于「常规」分组）。
 * - `services`：网络代理、AI 助手、Bangumi 同步、WebDAV 同步（属于「连接与同步」分组）。
 */
export function ServicesSections({ group }: { group: 'hotkey' | 'services' }) {
  if (group === 'hotkey') return <HotkeySection />;
  return (
    <>
      <ProxySection />
      <AiSection />
      <BangumiSyncSection />
      <WebDavSyncSection />
    </>
  );
}

/** 备份与数据（整段懒加载；数据迁移、自动备份、收藏导入都在里面）。 */
export function BackupDataSection() {
  const t = useTranslate();
  return (
    <DeferredPanel
      fallbackId="settings-data"
      label={t('settingsUi.deferred.loadPanel')}
      anchors={['settings-data', 'settings-auto-backup', 'settings-collection-import']}
    >
      <DataSectionChunk />
    </DeferredPanel>
  );
}

export function FeedbackSection() {
  const t = useTranslate();
  return (
    <DeferredPanel
      fallbackId="settings-feedback"
      label={t('settingsUi.deferred.loadPanel')}
      anchors={['settings-feedback']}
    >
      <FeedbackSectionChunk />
    </DeferredPanel>
  );
}

export function AboutSection() {
  const t = useTranslate();
  return (
    <DeferredPanel
      fallbackId="settings-about"
      label={t('settingsUi.deferred.loadPanel')}
      anchors={['settings-about', 'settings-announcements']}
    >
      <AboutSectionChunk />
    </DeferredPanel>
  );
}

export function AccountSection() {
  const t = useTranslate();
  return (
    <DeferredPanel
      fallbackId="settings-account"
      label={t('settingsUi.deferred.loadPanel')}
      anchors={['settings-account']}
    >
      <AccountDeletionChunk />
    </DeferredPanel>
  );
}

export function SupportCard() {
  return (
    <Suspense fallback={<SettingsPanelSkeleton id="settings-support" />}>
      <SupportSectionChunk />
    </Suspense>
  );
}
