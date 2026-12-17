/**
 * Soundtrack playback helpers that do not need an audio element.
 *
 * Kept separate from the component so the rules below can be unit-tested:
 *  - when a mark is worth resuming from / writing back,
 *  - how the saved volume is read and written,
 *  - when lyric auto-scroll yields to a manual scroll.
 */

/** Below this a saved mark just means "opened it once", so we start over. */
export const RESUME_MIN_SECONDS = 5;
/** A mark this close to the end would immediately fire `onEnded` again. */
export const RESUME_TAIL_SECONDS = 10;
/** Writes are throttled: `timeupdate` fires ~4×/s and each write is an IPC. */
export const SAVE_INTERVAL_MS = 5000;

export const SOUNDTRACK_VOLUME_KEY = "koipage.soundtrack.volume";
export const DEFAULT_SOUNDTRACK_VOLUME = 0.8;
/** After a manual lyric scroll, auto-scroll stays quiet this long. */
export const LYRIC_MANUAL_SCROLL_PAUSE_MS = 3000;

/** Clamp anything (localStorage is user-editable) into a valid media volume. */
export function clampVolume(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_SOUNDTRACK_VOLUME;
  return Math.min(1, Math.max(0, parsed));
}

/** Read the persisted volume; a missing or corrupt value falls back to 0.8. */
export function readSavedVolume(storage: Pick<Storage, "getItem"> | null | undefined): number {
  try {
    const raw = storage?.getItem(SOUNDTRACK_VOLUME_KEY);
    if (raw === null || raw === undefined || raw === "") return DEFAULT_SOUNDTRACK_VOLUME;
    return clampVolume(raw);
  } catch {
    return DEFAULT_SOUNDTRACK_VOLUME;
  }
}

/** Persist the volume; storage failures are non-fatal (private mode, quota). */
export function writeSavedVolume(storage: Pick<Storage, "setItem"> | null | undefined, value: number): void {
  try {
    storage?.setItem(SOUNDTRACK_VOLUME_KEY, String(clampVolume(value)));
  } catch {
    // Volume persistence is a convenience; never let it break playback.
  }
}

/**
 * The mark to resume from, or 0 when the saved position is too early or would
 * land inside the outro tail (resuming there just replays the ending).
 */
export function resumePosition(savedSeconds: number | null | undefined, duration: number): number {
  if (typeof savedSeconds !== "number" || !Number.isFinite(savedSeconds) || savedSeconds < RESUME_MIN_SECONDS) return 0;
  if (Number.isFinite(duration) && duration > 0 && savedSeconds >= duration - RESUME_TAIL_SECONDS) return 0;
  return savedSeconds;
}

/**
 * Whether the current playback position should be written to the database.
 * Below the resume threshold a mark carries no information ("barely started").
 */
export function shouldPersistPosition(seconds: number): boolean {
  return Number.isFinite(seconds) && seconds >= RESUME_MIN_SECONDS;
}

/**
 * Whether a throttled (non-forced) write is allowed now.
 */
export function shouldWriteNow(lastSaveAt: number, now: number, force: boolean): boolean {
  return force || now - lastSaveAt >= SAVE_INTERVAL_MS;
}

/**
 * The lyric line that should be scrolled into view: the active line, falling
 * back to the first line before the lyrics start. `-1` when there are none.
 */
export function lyricScrollTarget(currentLine: number, lineCount: number): number {
  if (lineCount <= 0) return -1;
  if (currentLine < 0) return 0;
  return Math.min(currentLine, lineCount - 1);
}

/**
 * Auto-scroll is suppressed for a short window after the user scrolls the
 * lyric list by hand, so the list does not fight the pointer.
 */
export function shouldAutoScrollLyrics(now: number, manualScrollAt: number): boolean {
  return now - manualScrollAt >= LYRIC_MANUAL_SCROLL_PAUSE_MS;
}

/**
 * Top offset (px) that centers `lineTop` inside a viewport of `viewportHeight`
 * scrolled to `containerTop`.
 */
export function centeredScrollTop(lineTop: number, lineHeight: number, viewportHeight: number): number {
  return Math.max(0, lineTop + lineHeight / 2 - viewportHeight / 2);
}
