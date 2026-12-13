import type { GameInput, GameStatus } from '../../types/game.ts';

export interface ParsedArchivedTitles {
  titles: string[];
  duplicateInputCount: number;
}

/** Parse newline-separated game titles, trimming blanks and collapsing case-insensitive duplicates. */
export function parseArchivedTitles(raw: string): ParsedArchivedTitles {
  const seen = new Set<string>();
  const titles: string[] = [];
  let duplicateInputCount = 0;

  for (const line of raw.split(/\r?\n/)) {
    const title = line.trim();
    if (!title) continue;
    const key = title.toLocaleLowerCase();
    if (seen.has(key)) {
      duplicateInputCount += 1;
      continue;
    }
    seen.add(key);
    titles.push(title);
  }

  return { titles, duplicateInputCount };
}

/** Return input titles that match an existing title in the library (case-insensitive). */
export function findExistingTitleMatches(
  titles: readonly string[],
  existingTitles: readonly string[],
): string[] {
  const existing = new Set<string>();
  for (const title of existingTitles) {
    const normalized = title.trim().toLocaleLowerCase();
    if (normalized) existing.add(normalized);
  }
  return titles.filter((title) => existing.has(title.trim().toLocaleLowerCase()));
}

/** Build `game_create` drafts for fileless archived games. */
export function buildArchivedDrafts(titles: readonly string[], status: GameStatus): GameInput[] {
  return titles.map((title) => ({
    title,
    installPath: '',
    exePath: null,
    coverPath: null,
    status,
    archived: true,
  }));
}

/** Build a blank fileless archived draft for direct manual entry. */
export function buildEmptyArchivedDraft(status: GameStatus): GameInput {
  return {
    title: '',
    installPath: '',
    exePath: null,
    coverPath: null,
    status,
    archived: true,
  };
}
