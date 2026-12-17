import type { Game, GameStats, GameStatus } from '@/types/game';

/**
 * D1：首页不再为了统计数字和底部游戏选择条去拉全库。
 *
 * - 指标数字来自 `games_stats`（`useLibraryDataStore(s => s.stats)`），与当前
 *   已加载的分页行脱钩；
 * - 首页主视觉的选择条只保留最近游玩 / 最近添加的 Top N，其余交给游戏库页。
 *
 * 这里只放纯计算，方便 `node --test` 直接覆盖，不依赖 React 或 Tauri。
 */
export const HOME_SELECTOR_LIMIT = 30;

function timestamp(value: string | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 最近游玩优先，其次最近添加，最后按 id 倒序兜底，结果稳定可复现。 */
export function compareHomeGames(a: Game, b: Game): number {
  return timestamp(b.lastPlayedAt) - timestamp(a.lastPlayedAt)
    || timestamp(b.createdAt) - timestamp(a.createdAt)
    || b.id - a.id;
}

export function orderedHomeGames(games: readonly Game[]): Game[] {
  return [...games].sort(compareHomeGames);
}

/** 首页选择条候选池：只取有序列表的前 `limit` 项，不复制整库 DOM。 */
export function selectHomeGames(games: readonly Game[], limit: number = HOME_SELECTOR_LIMIT): Game[] {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : HOME_SELECTOR_LIMIT;
  return orderedHomeGames(games).slice(0, safeLimit);
}

export function emptyStatusCounts(): Record<GameStatus, number> {
  return { unplayed: 0, wishlist: 0, playing: 0, completed: 0, on_hold: 0, dropped: 0 };
}

/** 状态计数：优先使用后端聚合 `stats.byStatus`，未加载时退回已加载行。 */
export function statusCountsFromStats(stats: GameStats | null, games: readonly Game[]): Record<GameStatus, number> {
  const counts = emptyStatusCounts();
  if (stats) {
    for (const [status, count] of stats.byStatus) {
      if (status in counts) counts[status] = Math.max(0, Number(count) || 0);
    }
    return counts;
  }
  for (const game of games) {
    if (game.status in counts) counts[game.status] += 1;
  }
  return counts;
}

export interface HomeOverview {
  total: number;
  favorites: number;
  playTimeSeconds: number;
  completed: number;
  /** 待开始 = 未游玩 + 想玩。 */
  waiting: number;
  completionRate: number;
  counts: Record<GameStatus, number>;
}

/** 首页概览卡片 / 进度环 / 副标题共用的派生指标。 */
export function homeOverview(stats: GameStats | null, games: readonly Game[]): HomeOverview {
  const counts = statusCountsFromStats(stats, games);
  const total = stats ? Math.max(0, Number(stats.total) || 0) : games.length;
  const favorites = stats ? Math.max(0, Number(stats.favorite) || 0) : games.filter(game => game.favorite > 0).length;
  const playTimeSeconds = stats
    ? Math.max(0, Number(stats.playTimeSeconds) || 0)
    : games.reduce((sum, game) => sum + game.playTimeSeconds, 0);
  const completed = counts.completed;
  return {
    total,
    favorites,
    playTimeSeconds,
    completed,
    waiting: counts.unplayed + counts.wishlist,
    completionRate: total > 0 ? Math.round(completed / total * 100) : 0,
    counts,
  };
}
