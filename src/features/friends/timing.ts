/**
 * The "played this session" label only shows hours and minutes, so ticking it
 * once a second wakes React (and walks every friend's timer) for nothing.
 * Thirty seconds keeps the minute counter responsive without a 1 Hz page loop.
 */
export const LIVE_ELAPSED_INTERVAL_MS = 30_000;
