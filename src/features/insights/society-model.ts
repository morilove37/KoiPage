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
 */
export function sortGroups<T extends GroupActivity>(
  groups: readonly T[],
  key: "games" | "hours" | "name",
): T[] {
  const list = [...groups];
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, "zh");
  if (key === "name") return list.sort(byName);
  const primary = key === "games" ? (group: T) => group.games : (group: T) => group.seconds;
  return list.sort((a, b) => primary(b) - primary(a) || b.seconds - a.seconds || byName(a, b));
}
