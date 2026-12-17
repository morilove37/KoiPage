/**
 * Sub-anchors inside merged settings cards.
 *
 * Several settings cards now host more than one former section (基本偏好 holds
 * language/startup/window/birthdays, 备份与数据 holds auto-backup and collection
 * import, …). The sidebar still searches at card granularity, but when a query
 * matches a specific item inside a card the nav scrolls straight to that item
 * and briefly rings it, so the user does not have to scan the whole card.
 *
 * Pure data + matching only; safe to import from `node --test`.
 */

import { matchesPinyinSearch } from '../../lib/pinyin-search.ts';
import type { SettingsSectionId } from './section-search.ts';

export interface SettingsSubAnchor {
  /** DOM id of the block inside the merged card. */
  id: string;
  section: SettingsSectionId;
  label: string;
  keywords: string;
}

export const SETTINGS_SUB_ANCHORS: ReadonlyArray<SettingsSubAnchor> = [
  { id: 'settings-language', section: 'settings-general', label: '界面语言', keywords: '语言 界面语言 简体中文 English language' },
  { id: 'settings-startup', section: 'settings-general', label: '启动体验', keywords: '启动 极速启动 跳过开场动画 开场动画 启动速度 startup' },
  { id: 'settings-solo-privacy', section: 'settings-general', label: '单人模式与安全打码', keywords: '纯本地 隐藏好友 侧边栏 安全模式 打码 模糊 伪装标题 solo sfw privacy' },
  { id: 'settings-play-timing', section: 'settings-general', label: '挂机与前台计时', keywords: '挂机 AFK 暂停计时 前台计时 计时保护 idle foreground timing' },
  { id: 'settings-window', section: 'settings-general', label: '窗口关闭行为', keywords: '窗口 关闭 托盘 最小化 退出 close window' },
  { id: 'settings-birthdays', section: 'settings-general', label: '角色生日提醒', keywords: '角色生日 生日 提醒 birthday' },
  { id: 'settings-localization', section: 'settings-metadata', label: '标签离线汉化', keywords: '资料汉化 标签离线汉化 标签汉化 离线汉化 本地词典 翻译 localization' },
  { id: 'settings-credits-sync', section: 'settings-metadata', label: '人物同步', keywords: '人物同步 全库人物同步 人物 声优 主创 资料焕新 credits' },
  { id: 'settings-disk-cleanup', section: 'settings-paths', label: '磁盘占用与归档清盘', keywords: '磁盘 体积 空间清理 归档清盘 卸载 备份存档 disk cleanup archive' },
  { id: 'settings-auto-backup', section: 'settings-data', label: '每日自动备份', keywords: '每日自动备份 自动备份 保留份数 backup' },
  { id: 'settings-collection-import', section: 'settings-data', label: '从账号收藏一键导入', keywords: '收藏导入 账号收藏导入 Bangumi 收藏 VNDB 导入 标题搜索 collection import' },
  { id: 'settings-logs', section: 'settings-maintenance', label: '运行日志与诊断包', keywords: '运行日志 日志 诊断包 导出日志 打开日志目录 logs diagnostics' },
  { id: 'settings-announcements', section: 'settings-about', label: '应用与版本公告', keywords: '公告 应用与版本公告 版本公告 通知 announcements' },
];

/** Sub-anchors of `sectionId` matching `query`; literal matches rank before pinyin. */
export function findMatchedSubAnchors(sectionId: SettingsSectionId, query: string): SettingsSubAnchor[] {
  const terms = query.trim().toLowerCase().split(/\s+/);
  if (!terms[0]) return [];
  const direct: SettingsSubAnchor[] = [];
  const phonetic: SettingsSubAnchor[] = [];
  for (const anchor of SETTINGS_SUB_ANCHORS) {
    if (anchor.section !== sectionId) continue;
    const names = [anchor.label, ...anchor.keywords.split(' ')];
    const literal = (term: string) => names.some(name => name.toLowerCase().includes(term));
    if (terms.every(literal)) direct.push(anchor);
    else if (terms.every(term => literal(term) || names.some(name => matchesPinyinSearch(name, term)))) {
      phonetic.push(anchor);
    }
  }
  return [...direct, ...phonetic];
}

/**
 * Where a search result click should land: the first matching sub-anchor when
 * one exists, otherwise the section card itself.
 */
export function resolveSettingsSearchTarget(
  sectionId: SettingsSectionId,
  query: string,
): { sectionId: SettingsSectionId; anchorId: string; subAnchor: SettingsSubAnchor | null } {
  const subAnchor = findMatchedSubAnchors(sectionId, query)[0] ?? null;
  return { sectionId, anchorId: subAnchor?.id ?? sectionId, subAnchor };
}
