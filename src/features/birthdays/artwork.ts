export const CELEBRATION_ARTWORK_PATH = '/birthdays/hotaru-celebrate.png';
export const CELEBRATION_ARTWORK_ALT = '水无月萤捧着草莓生日蛋糕，送上生日祝福';
export const CELEBRATION_ARTWORK_RETRY_DELAYS_MS = [250, 750, 1800, 3500] as const;

/**
 * Resolve the next candidate URL for the birthday celebration illustration.
 *
 * The initial attempt uses the canonical root-relative asset path so both
 * Tauri production bundles and normal browser caches hit directly. On retries,
 * a cache-busting query string bypasses failed responses, and `localhost` dev
 * sessions alternate with `127.0.0.1` because the desktop launcher binds Vite
 * to IPv4 while Windows resolves `localhost` to both `::1` and `127.0.0.1`.
 */
export function celebrationArtworkSrc(attempt: number, origin?: string | null): string {
  const normalized = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  if (normalized === 0) return CELEBRATION_ARTWORK_PATH;
  const query = `${CELEBRATION_ARTWORK_PATH}?retry=${normalized}`;
  if (normalized % 2 === 1 && origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === 'http:' && parsed.hostname === 'localhost') {
        const port = parsed.port ? `:${parsed.port}` : '';
        return `http://127.0.0.1${port}${query}`;
      }
    } catch {
      // Ignore malformed origins and fall back to the same-origin path.
    }
  }
  return query;
}

/** Return the backoff delay in milliseconds after a failed attempt, or null when exhausted. */
export function celebrationArtworkRetryDelay(failedAttempt: number): number | null {
  if (!Number.isInteger(failedAttempt) || failedAttempt < 0) return null;
  return CELEBRATION_ARTWORK_RETRY_DELAYS_MS[failedAttempt] ?? null;
}
