/**
 * Pure helpers for the heatmap hover tooltip.
 *
 * This file intentionally has **no imports**: `node --test` loads it directly
 * with native type stripping, so anything it pulled in would have to resolve
 * outside the bundler as well. The duration wording therefore duplicates
 * `formatPlayTime` instead of importing it.
 */

export interface DayTooltip {
  title: string;
  detail: string;
  empty: boolean;
}

interface DateParts {
  year: number;
  month: number;
  day: number;
}

/**
 * Split `YYYY-MM-DD` by hand instead of going through `Date`.
 *
 * `new Date("2026-12-07")` parses as UTC midnight, so in any negative-offset
 * time zone it renders as the 6th. Reading the digits keeps the label stable
 * wherever the app runs.
 */
function parseDate(date: string): DateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // `2026-02-30` passes the range checks but is not a real day; `Date.UTC`
  // would silently roll it into March. Re-reading the digits rejects it.
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return { year, month, day };
}

/**
 * Same wording as `formatPlayTime` in `src/types/game.ts`.
 *
 * Rounded first so a 20:59.6 session still reads as 21 minutes, matching what
 * the recap panel shows for the same number.
 */
function duration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 分钟";
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
  return `${minutes} 分钟`;
}

/**
 * The two lines the hover card shows for one calendar cell.
 *
 * `null` means "nothing to show" (an empty padding cell), which the caller
 * renders as an invisible square.
 */
export function dayTooltip(
  day: { date: string; seconds: number; sessions: number } | null,
): DayTooltip | null {
  if (!day) return null;

  const parts = parseDate(day.date);
  const title = parts ? `${parts.year}年${parts.month}月${parts.day}日` : day.date;

  if (!(day.seconds > 0)) return { title, detail: "没有游玩", empty: true };

  const sessions = Math.floor(day.sessions);
  // Zero records is possible for imported history; printing 「0 次记录」 there
  // would read as a bug, so the count is simply omitted.
  const suffix = sessions > 1 ? ` · ${sessions} 次记录` : sessions === 1 ? " · 1 次记录" : "";
  return { title, detail: `游玩 ${duration(day.seconds)}${suffix}`, empty: false };
}

/**
 * Where to print the month label above the columns.
 *
 * `index` is an index into `days`; the component maps it onto a week column.
 * A month is marked once, at its first visible day, so a range that starts
 * mid-month still gets a label instead of a bare left edge.
 */
export function monthMarks(days: readonly { date: string }[]): { index: number; label: string }[] {
  const marks: { index: number; label: string }[] = [];
  const seen = new Set<string>();
  days.forEach((day, index) => {
    const parts = parseDate(day.date);
    if (!parts) return;
    const key = `${parts.year}-${parts.month}`;
    if (seen.has(key)) return;
    seen.add(key);
    marks.push({ index, label: `${parts.month}月` });
  });
  return marks;
}

/**
 * Place the tooltip above a cell, flipping below when the top edge would clip.
 *
 * `left` is clamped into `[4, container.width - tip.width - 4]` so the card
 * never hangs off either side; when the container is narrower than the card
 * the lower bound wins, which keeps the card readable instead of pushing it
 * off the left edge with a negative offset.
 */
export function tooltipPlacement(
  cell: { left: number; top: number; width: number; height: number },
  tip: { width: number; height: number },
  container: { width: number; height: number },
): { left: number; top: number } {
  const gap = 8;
  const edge = 4;

  const centered = cell.left + cell.width / 2 - tip.width / 2;
  const maxLeft = Math.max(edge, container.width - tip.width - edge);
  const left = Math.min(Math.max(centered, edge), maxLeft);

  const above = cell.top - tip.height - gap;
  const top = above < 0 ? cell.top + cell.height + gap : above;

  return { left, top };
}
