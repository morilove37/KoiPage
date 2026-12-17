/**
 * F1：启动体验相关的持久化偏好。
 *
 * 沿用 SQLite `settings` 表（与 `glass_pane_opacity` 等键同一存储），而不是
 * localStorage：设置页的开关与启动时读取的必须是同一处数据。缺省、空串、
 * 非法值一律视为关闭，已有库不受影响（新键，不与旧键冲突）。
 *
 * 本模块故意不依赖 `./db`，方便单测与启动早期使用：设置页写入走 `settingsSet`，
 * 启动读取走 `settingsGetAll` 的 snapshot（由 `parseStartupPreferences` 解析）。
 */

/** 「跳过开场动画 / 极速启动」设置键。值 `'1'` 为开启，其余为关闭。 */
export const STARTUP_SKIP_THEATER_KEY = 'startup_skip_theater';

export interface StartupPreferences {
  /** 开启时不再播放开场剧场，React 挂载完成后立刻揭示应用。 */
  skipTheater: boolean;
}

export const DEFAULT_STARTUP_PREFERENCES: Readonly<StartupPreferences> = { skipTheater: false };

/** 解析设置行原始值：只有明确的真值才开启。 */
export function parseStartupPreferences(skipTheaterValue: string | null | undefined): StartupPreferences {
  const raw = typeof skipTheaterValue === 'string' ? skipTheaterValue.trim().toLowerCase() : '';
  return { skipTheater: raw === '1' || raw === 'true' };
}

/** 从 `settings_get_all` 的 Map 形态快照读取（不依赖 settings-snapshot 的导入）。 */
export function startupPreferencesFromSnapshot(snapshot: ReadonlyMap<string, string | null> | null | undefined): StartupPreferences {
  return parseStartupPreferences(snapshot?.get(STARTUP_SKIP_THEATER_KEY));
}

export function serializeStartupPreferences(preferences: StartupPreferences): string {
  return preferences.skipTheater ? '1' : '0';
}
