/**
 * 设置页的分区 / 子锚点 id 为 kebab-case（与 DOM id、hash 路由一致），
 * 词典 key 必须是 dot-separated camelCase，这里统一做一次换算，避免出现 `settings-proxy` 这类不合约定的 key。
 */
export function camelSegment(id: string): string {
  return id.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

/** `settings-bangumi-sync` → `settingsUi.section.settingsBangumiSync` */
export function settingsSectionKey(id: string): string {
  return `settingsUi.section.${camelSegment(id)}`;
}

/** `settings-credits-sync` → `settingsUi.anchor.settingsCreditsSync` */
export function settingsAnchorKey(id: string): string {
  return `settingsUi.anchor.${camelSegment(id)}`;
}
