import { invoke } from "@/lib/logging";

/** Play streaks, calendars, recaps and developer roll-ups. */

export interface Streak {
  /** Days played in a row, counting back from today (or yesterday). */
  current: number;
  best: number;
  activeDays: number;
  /** `YYYY-MM-DD` the current run started, `null` when the run is zero. */
  since: string | null;
  todaySeconds: number;
  /** 0 means no goal is set. */
  goalMinutes: number;
}

export interface CalendarDay {
  date: string;
  seconds: number;
  sessions: number;
}

export interface Recap {
  year: number;
  sessions: number;
  seconds: number;
  gamesPlayed: number;
  gamesCompleted: number;
  gamesAdded: number;
  activeDays: number;
  longestSessionSeconds: number;
  longestSessionGame: string | null;
  topGame: string | null;
  topGameSeconds: number;
  /** 1 = January. */
  busiestMonth: number | null;
  /** Twelve entries, January first. */
  months: number[];
}

export interface GroupSummary {
  name: string;
  games: number;
  completed: number;
  favorite: number;
  seconds: number;
  averageRating: number | null;
  firstRelease: string | null;
  lastRelease: string | null;
  coverPath: string | null;
}

export interface OverlapGame {
  id: number;
  title: string;
  coverPath: string | null;
  status: string;
  playTimeSeconds: number;
  /** `vndb`, `bangumi` or `title`. */
  matchedBy: string;
}

export const libraryStreak = () => invoke<Streak>("library_streak");

export const libraryCalendar = (days: number) =>
  invoke<CalendarDay[]>("library_calendar", { days });

export const libraryRecap = (year: number) => invoke<Recap>("library_recap", { year });

export const libraryGroups = () => invoke<GroupSummary[]>("library_groups");

export const playGoalSet = (minutes: number) => invoke<void>("play_goal_set", { minutes });

export const libraryOverlap = (input: {
  vndbIds?: string[];
  bangumiIds?: string[];
  titles?: string[];
}) => invoke<OverlapGame[]>("library_overlap", {
  vndbIds: input.vndbIds ?? null,
  bangumiIds: input.bangumiIds ?? null,
  titles: input.titles ?? null,
});
