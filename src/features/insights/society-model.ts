/**
 * Pure helpers for the developer (society) gallery on the insights page.
 *
 * Kept free of imports — like `insights-model.ts` — so `node --test` can load
 * this file directly with no bundler, no aliases and no DOM.
 */

/**
 * Minimal structural shape of a society roll-up.
 *
 * `GroupSummary` in `./api` satisfies these, but importing it would drag the
 * IPC layer into the test runner, so the fields are declared locally.
 */
export interface GroupActivity {
  name: string;
  games: number;
  seconds: number;
  /**
   * Mean community rating (0–10 scale, as shown with one decimal).
   *
   * `undefined` keeps older callers and fixtures working; both it and `null`
   * mean "unrated" and are listed after every rated society.
   */
  averageRating?: number | null;
}

/** The two counters the completion bar needs. */
export interface GroupCounts {
  games: number;
  completed: number;
}

const LATIN_START = /^[A-Za-z]/;
/** `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, optionally with a trailing time part. */
const YEAR = /^(\d{4})(?:-\d{1,2}(?:-\d{1,2}(?:[T ].*)?)?)?$/;

/**
 * A two-character badge for a society without artwork.
 *
 * Latin names use the initials of the first two words (`Yuzusoft` → `YU`,
 * `Neko Nyan` → `NN`); a single word uses its first two letters. Japanese and
 * Chinese names use their first two characters, which is what the logos look
 * like anyway. `Array.from` is used everywhere so an emoji or an astral-plane
 * kanji is never sliced in half.
 */
export function initials(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") return "?";

  if (LATIN_START.test(trimmed)) {
    const words = trimmed.split(/\s+/).filter(Boolean);
    const letters = words.length > 1
      ? words.slice(0, 2).map((word) => Array.from(word)[0] ?? "")
      : Array.from(words[0] ?? "").slice(0, 2);
    return Array.from(letters.join("").toUpperCase()).slice(0, 2).join("");
  }

  return Array.from(trimmed).slice(0, 2).join("");
}

/**
 * Finished share of a society's catalogue as a 0–1 fraction.
 *
 * `completed` can drift past `games` when a game is deleted or its status is
 * flipped, so it is clamped instead of producing a 120 % bar.
 */
export function completionRate(group: GroupCounts): number {
  const games = Number.isFinite(group.games) ? group.games : 0;
  if (!(games > 0)) return 0;
  const completed = Math.min(games, Math.max(0, Number.isFinite(group.completed) ? group.completed : 0));
  return completed / games;
}

/** Pull a four-digit year out of `YYYY-MM-DD` or `YYYY`; `null` otherwise. */
function parseYear(value: string | null): number | null {
  if (!value) return null;
  const match = YEAR.exec(value.trim());
  return match ? Number(match[1]) : null;
}

/**
 * The release window of a society, e.g. `2012–2021` (en dash), `2019` when
 * both ends land in the same year, or `null` when nothing parses.
 */
export function releaseSpan(first: string | null, last: string | null): string | null {
  const start = parseYear(first);
  const end = parseYear(last);
  if (first && first.trim() !== "" && start === null) return null;
  if (last && last.trim() !== "" && end === null) return null;
  if (start === null && end === null) return null;
  if (start === null) return String(end);
  if (end === null) return String(start);
  return start === end ? String(start) : `${start}\u2013${end}`;
}

/**
 * A sorted copy of `groups`; the input array is never touched.
 *
 * Every key falls back to play time and then to the name, so equal counts keep
 * a stable, human-sensible order instead of whatever the backend returned.
 *
 * `rating` ranks by mean score, highest first. Unrated societies (`null`,
 * `undefined`, NaN) always sink to the bottom instead of being read as 0 and
 * mixing with genuinely low-rated ones; rated ties fall through to play time
 * and then to the name.
 */
export function sortGroups<T extends GroupActivity>(
  groups: readonly T[],
  key: "games" | "hours" | "rating" | "name",
): T[] {
  const list = [...groups];
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, "zh");
  if (key === "name") return list.sort(byName);
  if (key === "rating") {
    const rating = (group: T): number => {
      const value = group.averageRating;
      return typeof value === "number" && Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
    };
    return list.sort((a, b) => {
      const ra = rating(a);
      const rb = rating(b);
      if (ra !== rb) return rb > ra ? 1 : -1;
      return b.seconds - a.seconds || byName(a, b);
    });
  }
  const primary = key === "games" ? (group: T) => group.games : (group: T) => group.seconds;
  return list.sort((a, b) => primary(b) - primary(a) || b.seconds - a.seconds || byName(a, b));
}

/**
 * Case- and width-insensitive search over society names.
 *
 * The query is split on whitespace into terms and every term must appear in
 * the name (in any order), so `"key a"` finds `"Key Animation"`. Full-width
 * Latin letters and katakana from a Japanese IME are folded with NFKC before
 * comparing, otherwise `ＳＡＧＡ` would not match `Saga`. An empty / whitespace
 * query returns a copy of the whole list; the input array is never mutated and
 * the original order is preserved.
 */
export function searchGroups<T extends { name: string }>(groups: readonly T[], query: string): T[] {
  const fold = (value: string): string => value.normalize("NFKC").toLocaleLowerCase();
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...groups];
  return groups.filter((group) => {
    const name = fold(group.name);
    return terms.every((term) => name.includes(term));
  });
}

/** Number of rated societies in a filtered list; the rest have no score. */
export function ratedCount(groups: readonly GroupActivity[]): number {
  return groups.filter((group) => typeof group.averageRating === "number" && Number.isFinite(group.averageRating)).length;
}

/** How many rows of `groups` one page shows; kept next to the sorting helpers so
 * the UI and its tests agree on the page size. */
export const SOCIETY_PAGE_SIZE = 18;

/**
 * Slice one page of a sorted list and report what is left.
 *
 * Negative / fractional limits are coerced to a safe integer; a list shorter
 * than the limit reports `remaining: 0` instead of a negative count.
 */
export function galleryPage<T>(sorted: readonly T[], limit: number): { visible: T[]; remaining: number } {
  const size = Math.max(0, Math.floor(Number.isFinite(limit) ? limit : 0));
  const visible = sorted.slice(0, size);
  return { visible, remaining: Math.max(0, sorted.length - visible.length) };
}
