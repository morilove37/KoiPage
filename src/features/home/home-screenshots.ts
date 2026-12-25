/**
 * Pure helpers and shared types for the homepage Game Screenshots widget.
 * Kept free of React/Tauri imports so Node unit tests can exercise them directly.
 */

export type HomeScreenshotsMode = 'recent' | 'random';

export interface HomeScreenshotItem {
  id: number;
  gameId: number;
  gameTitle: string;
  filePath: string;
  caption: string;
  spoiler: boolean;
  createdAt: string;
}

export interface HomeScreenshotsFeed {
  total: number;
  items: HomeScreenshotItem[];
}

export const HOME_SCREENSHOTS_MODE_KEY = 'koipage.home.screenshots-mode.v1';
export const HOME_SCREENSHOTS_FETCH_LIMIT = 12;
export const HOME_SCREENSHOTS_PAGE_SIZE = 6;

export function readScreenshotsMode(raw: string | null): HomeScreenshotsMode {
  return raw === 'random' ? 'random' : 'recent';
}

export function paginateScreenshots<T>(
  items: readonly T[],
  page: number,
  pageSize = HOME_SCREENSHOTS_PAGE_SIZE,
): { page: number; pages: number; items: T[] } {
  const size = Math.max(1, Math.floor(pageSize));
  const pages = Math.max(1, Math.ceil(items.length / size));
  const clamped = Math.max(0, Math.min(Math.floor(page) || 0, pages - 1));
  const start = clamped * size;
  return {
    page: clamped,
    pages,
    items: items.slice(start, start + size),
  };
}

function timestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function pickQuickScreenshotsGame(
  games: readonly { id: number; lastPlayedAt: string | null; createdAt: string }[],
): number | null {
  if (games.length === 0) return null;
  let best = games[0];
  for (let i = 1; i < games.length; i += 1) {
    const candidate = games[i];
    const diff =
      timestamp(candidate.lastPlayedAt) - timestamp(best.lastPlayedAt)
      || timestamp(candidate.createdAt) - timestamp(best.createdAt)
      || candidate.id - best.id;
    if (diff > 0) best = candidate;
  }
  return best.id;
}
