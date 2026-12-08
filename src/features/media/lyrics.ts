/**
 * LRC parsing.
 *
 * Kept as pure functions so the timing rules can be tested without an audio
 * element: every bug in a lyric view is an off-by-one in "which line is
 * current", and that is exactly what unit tests can pin down.
 */

export interface LyricLine {
  /** Seconds from the start of the track. */
  at: number;
  text: string;
}

/** `[mm:ss]`, `[mm:ss.xx]`, `[mm:ss.xxx]`, `[h:mm:ss.xx]`, optionally several per line. */
const TIME_TAG = /\[(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,3}))?\]/g;

/**
 * Metadata tags (`[ti:…]`, `[ar:…]`, `[offset:…]`) are not timestamps; the
 * digit check on the minutes field is what keeps `[ar:…]` out.
 */
function fraction(raw: string | undefined): number {
  if (!raw) return 0;
  // `.5` means half a second, `.50` too, `.500` too — pad, never parse as int.
  return Number(raw.padEnd(3, "0").slice(0, 3)) / 1000;
}

/**
 * Parses an LRC document into lines sorted by time.
 *
 * A line may carry several timestamps (`[00:12.00][01:20.00]same words`),
 * which is how repeated choruses are written, so each tag produces a line.
 * Lines without a tag — plain lyrics files, credits — are dropped rather than
 * pinned to 0, since a lyric sheet that never scrolls is worse than none.
 */
export function parseLrc(source: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const raw of source.split(/\r?\n/)) {
    TIME_TAG.lastIndex = 0;
    const stamps: number[] = [];
    let match: RegExpExecArray | null;
    let consumed = 0;
    while ((match = TIME_TAG.exec(raw)) !== null) {
      // Only leading tags count: `words [00:12.00]` is not a timestamp.
      if (match.index !== consumed) break;
      consumed = match.index + match[0].length;
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      stamps.push(minutes * 60 + seconds + fraction(match[3]));
    }
    if (stamps.length === 0) continue;
    const text = raw.slice(consumed).trim();
    for (const at of stamps) lines.push({ at, text });
  }
  return lines.sort((a, b) => a.at - b.at);
}

/**
 * Index of the line that should be highlighted at `position`, or -1 before
 * the first line starts.
 *
 * Binary search because a long track can carry a few thousand lines and this
 * runs on every `timeupdate`.
 */
export function activeLine(lines: readonly LyricLine[], position: number): number {
  if (lines.length === 0 || position < lines[0].at) return -1;
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].at <= position) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/** `[mm:ss.xx]` for the current line, for the "jump to this line" affordance. */
export function lrcStamp(seconds: number): string {
  const total = Math.max(0, seconds);
  const minutes = Math.floor(total / 60);
  const rest = total - minutes * 60;
  return "[" + String(minutes).padStart(2, "0") + ":" + rest.toFixed(2).padStart(5, "0") + "]";
}
