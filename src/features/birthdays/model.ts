import type { BirthdayCharacter, BirthdaySyncState } from './types';

export interface BirthdayOccurrence { days: number; date: string; observed: boolean }
export interface BirthdayEntry extends BirthdayOccurrence { character: BirthdayCharacter }
const leap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const pad = (value: number) => String(value).padStart(2, '0');

/** Calendar dates, rather than elapsed milliseconds, also survive DST changes. */
export function birthdayOccurrence(month: number | null, day: number | null, now = new Date()): BirthdayOccurrence | null {
  if (month === null || day === null || !Number.isInteger(month) || !Number.isInteger(day)
    || month < 1 || month > 12 || day < 1 || day > new Date(2000, month, 0).getDate()) return null;
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  for (const year of [now.getFullYear(), now.getFullYear() + 1]) {
    const observed = month === 2 && day === 29 && !leap(year);
    const m = observed ? 3 : month;
    const d = observed ? 1 : day;
    const target = Date.UTC(year, m - 1, d);
    if (target >= today) return { days: Math.round((target - today) / 86400000), date: `${year}-${pad(m)}-${pad(d)}`, observed };
  }
  return null;
}

export function buildBirthdayEntries(characters: BirthdayCharacter[], now = new Date(), withinDays = 30): BirthdayEntry[] {
  const entries = characters.filter(c => !c.hidden).flatMap(character => {
    const next = birthdayOccurrence(character.birthdayMonth, character.birthdayDay, now);
    return next && next.days <= withinDays ? [{ character, ...next }] : [];
  });
  const favorite = (c: BirthdayCharacter) => Number(c.games.some(g => g.favorite > 0));
  const playing = (c: BirthdayCharacter) => Number(c.games.some(g => g.status === 'playing'));
  return entries.sort((a, b) => a.days - b.days || favorite(b.character) - favorite(a.character)
    || playing(b.character) - playing(a.character) || a.character.name.localeCompare(b.character.name, 'zh-CN')
    || a.character.id.localeCompare(b.character.id));
}

export function birthdayLabel(entry: BirthdayOccurrence): string {
  return entry.days === 0 ? '今天生日' : entry.days === 1 ? '明天生日' : `还有 ${entry.days} 天`;
}

export function birthdayDate(character: BirthdayCharacter): string {
  return character.birthdayMonth && character.birthdayDay ? `${character.birthdayMonth} 月 ${character.birthdayDay} 日` : '生日未知';
}

export interface BirthdayReminderPreferences { enabled: boolean; lastShownDate: string | null }
export interface BirthdayCelebration { date: string; entries: BirthdayEntry[] }

export function localBirthdayDate(now = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function parseBirthdayReminderPreferences(raw: string | null): BirthdayReminderPreferences {
  const defaults = { enabled: true, lastShownDate: null };
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults;
    const stored = value as Record<string, unknown>;
    let lastShownDate: string | null = null;
    if (typeof stored.lastShownDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(stored.lastShownDate)) {
      const parsed = new Date(`${stored.lastShownDate}T00:00:00Z`);
      if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === stored.lastShownDate) lastShownDate = stored.lastShownDate;
    }
    return { enabled: typeof stored.enabled === 'boolean' ? stored.enabled : true, lastShownDate };
  } catch { return defaults; }
}

export function planBirthdayCelebration(
  preferences: BirthdayReminderPreferences, characters: BirthdayCharacter[], now = new Date(),
): BirthdayCelebration | null {
  const date = localBirthdayDate(now);
  if (!preferences.enabled || preferences.lastShownDate === date) return null;
  const entries = buildBirthdayEntries(characters.filter(c => c.games.length > 0), now, 0);
  return entries.length > 0 ? { date, entries } : null;
}

/**
 * Window focus and visibilitychange often fire together (alt-tab back, unlocking
 * the screen). A failed sync must not hammer the metadata services on every
 * focus change, so the hook limits the background sync to one per window.
 */
export const FOCUS_SYNC_COOLDOWN_MS = 60_000;

/** `lastAtMs <= 0` means this mount has not synced yet; clock skew counts as cooling down. */
export function canFocusSync(lastAtMs: number, nowMs: number, cooldownMs = FOCUS_SYNC_COOLDOWN_MS): boolean {
  if (!Number.isFinite(nowMs) || !Number.isFinite(lastAtMs)) return true;
  if (!Number.isFinite(cooldownMs) || cooldownMs <= 0) return true;
  if (lastAtMs <= 0) return true;
  return nowMs - lastAtMs >= cooldownMs;
}

/**
 * The dialog observer only needs to run while a greeting could still be pending
 * or is on screen: reminders enabled, someone has a birthday today, and today
 * has not been dismissed (or is being presented right now).
 */
export function shouldObserveBirthdayDialogs(input: {
  loading: boolean; enabled: boolean; hasToday: boolean; lastShownDate: string | null; activeDate: string | null; day: string;
}): boolean {
  if (input.loading || !input.enabled || !input.hasToday) return false;
  return input.lastShownDate !== input.day || input.activeDate === input.day;
}

export type BirthdayListScope = 'all' | 'favorite' | 'incomplete' | 'hidden';
export const BIRTHDAY_LIST_SCOPES: readonly BirthdayListScope[] = ['all', 'favorite', 'incomplete', 'hidden'];

const hasFavoriteWork = (c: BirthdayCharacter) => c.games.some(g => g.favorite > 0);
const hasKnownBirthday = (c: BirthdayCharacter) => {
  const month = c.birthdayMonth, day = c.birthdayDay;
  return month !== null && day !== null && Number.isInteger(month) && Number.isInteger(day)
    && month >= 1 && month <= 12 && day >= 1 && day <= new Date(2000, month, 0).getDate();
};

/**
 * Filter the birthday directory. `all` keeps the original ordering (next
 * birthday first, then missing birthdays); `favorite` narrows that list to
 * characters with a favorited work; `incomplete` lists characters whose
 * birthday still needs to be filled in; `hidden` only shows hidden characters.
 */
export function filterBirthdayList(
  characters: readonly BirthdayCharacter[], now: Date, options: { scope?: BirthdayListScope; search?: string } = {},
): BirthdayCharacter[] {
  const scope = options.scope ?? 'all';
  let candidates: BirthdayCharacter[];
  if (scope === 'hidden') {
    candidates = characters.filter(c => c.hidden);
  } else {
    const visible = characters.filter(c => !c.hidden);
    const known = buildBirthdayEntries(visible, now, Infinity).map(e => e.character);
    const unknown = visible.filter(c => !hasKnownBirthday(c));
    candidates = scope === 'incomplete' ? unknown
      : scope === 'favorite' ? [...known, ...unknown].filter(hasFavoriteWork)
        : [...known, ...unknown];
  }
  const needle = (options.search ?? '').trim().toLocaleLowerCase();
  if (!needle) return candidates;
  return candidates.filter(c => [c.name, c.originalName, ...c.games.map(g => g.title)]
    .some(v => v?.toLocaleLowerCase().includes(needle)));
}

export function birthdayListCounts(characters: readonly BirthdayCharacter[]): Record<BirthdayListScope, number> {
  let hidden = 0, favorite = 0, incomplete = 0, all = 0;
  for (const c of characters) {
    if (c.hidden) { hidden++; continue; }
    all++;
    if (hasFavoriteWork(c)) favorite++;
    if (!hasKnownBirthday(c)) incomplete++;
  }
  return { all, favorite, incomplete, hidden };
}

/** Works whose last sync failed; retrying them re-runs the forced sync pass. */
export function failedBirthdaySync(sync: readonly BirthdaySyncState[]): BirthdaySyncState[] {
  return sync.filter(s => s.status === 'error');
}
