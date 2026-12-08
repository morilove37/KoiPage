/**
 * 设置页里「只有外壳 + 一个现成组件」的那些段：语言、代理、AI、Bangumi 同步、
 * 生日、路径修复、日志、维护、快捷键、公告。
 *
 * 它们本身没有状态，值不值得各自一个文件？不值得——但也没必要留在主文件里，
 * 否则主文件的 import 区会堆二十多行、正文被十行样板包一层 `Section` 撑开。
 * 合成一个文件后，主页面只剩「谁排在谁上面」这一件事。
 */

import { LanguageSettings } from '../LanguageSettings';
import { ProxySettings } from '../ProxySettings';
import { PathRepairPanel } from '../PathRepairPanel';
import { LogSettings } from '../LogSettings';
import { MaintenanceSettings } from '../MaintenanceSettings';
import { HotkeySettingsPanel } from '../HotkeySettingsPanel';
import { AiSettings } from '@/features/ai/AiSettings';
import { BangumiSyncSettings } from '@/features/bangumi-sync/BangumiSyncSettings';
import { BirthdayReminderSettings } from '@/features/birthdays/BirthdayReminderSettings';
import { AnnouncementSettings } from '@/features/announcements/AnnouncementSettings';
import { SupportSection } from '../SupportSection';

import { Section } from './SettingsPrimitives';

export function LanguageSection() {
  return (
    <Section id="settings-language" title="语言">
      <LanguageSettings />
    </Section>
  );
}

export function ProxySection() {
  return (
    <Section id="settings-proxy" title="网络代理">
      <ProxySettings />
    </Section>
  );
}

export function AiSection() {
  return (
    <Section id="settings-ai" title="AI 助手"><AiSettings /></Section>
  );
}

export function BangumiSyncSection() {
  return (
    <Section id="settings-bangumi-sync" title="Bangumi 双向同步"><BangumiSyncSettings /></Section>
  );
}

export function BirthdaySection() {
  return (
    <Section id="settings-birthdays" title="角色生日">
      <BirthdayReminderSettings />
    </Section>
  );
}

export function PathsSection() {
  return (
    <Section id="settings-paths" title="游戏路径">
      <PathRepairPanel />
    </Section>
  );
}

export function LogsSection() {
  return (
    <Section id="settings-logs" title="日志">
      <LogSettings />
    </Section>
  );
}

export function MaintenanceSection() {
  return (
    <Section id="settings-maintenance" title="维护">
      <MaintenanceSettings />
    </Section>
  );
}

export function HotkeySection() {
  return (
    <Section id="settings-hotkey" title="全局快捷键">
      <HotkeySettingsPanel />
    </Section>
  );
}

export function AnnouncementsSection() {
  return (
    <Section id="settings-announcements" title="公告">
      <AnnouncementSettings />
    </Section>
  );
}

export function SupportCard() {
  return <SupportSection />;
}
