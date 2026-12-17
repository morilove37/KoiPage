import type { MediaKind } from "./model";

/**
 * Identity fallback when the caller does not pass a translator.
 *
 * This module stays a pure state helper that plain `node --test` loads directly:
 * it does not import the i18n runtime (zustand, react, locale chunks) and it
 * keeps no built-in copy of any language, because a hard-coded table would not
 * follow a language switch. Every label is an i18n key; the panel passes its
 * `useTranslate()` at call time, and a caller that forgets one sees the key
 * itself instead of silently Chinese text in an English UI.
 */
function identityTranslate(key: string): string {
  return key;
}

/**
 * What the play area at the top of the media panel should show.
 *
 * The panel used to render one shape for every situation, so a slow read, an
 * empty game and a game whose only PV is a web link all looked like the same
 * disabled "播放" button. The states below are mutually exclusive on purpose:
 * exactly one of them is true, which is what makes "what can I play right now,
 * and if nothing, what do I do next" answerable at a glance.
 */
export type PlayAreaMode =
  /** The media list is still being read. */
  | "loading"
  /** The read failed; nothing is known about the contents yet. */
  | "error"
  /** The list was read and this kind has nothing at all. */
  | "empty"
  /** There is media, but none of it plays inside the app (links / missing files). */
  | "external"
  /** There is media that plays here, so the primary action is "play". */
  | "local";

export interface PlayAreaFacts {
  loading: boolean;
  /** A read failure, as opposed to an action failure (import, relink, open). */
  failed: boolean;
  kind: MediaKind;
  /** PV entries, of any source. */
  pvTotal: number;
  /** PV entries that play in-app (local files, direct video URLs). */
  pvPlayable: number;
  /** Soundtrack entries, of any source. */
  ostTotal: number;
  /** Soundtrack entries that play in-app (local audio files). */
  ostPlayable: number;
}

/**
 * Pick the state for the play area.
 *
 * Loading and failure win over content: while the read is in flight the panel
 * has no idea whether the game is empty, and claiming "暂无素材" (or offering to
 * scan the folder) before knowing would be a lie the user acts on.
 */
export function playAreaMode(facts: PlayAreaFacts): PlayAreaMode {
  if (facts.loading) return "loading";
  if (facts.failed) return "error";
  const total = facts.kind === "ost" ? facts.ostTotal : facts.pvTotal;
  if (total <= 0) return "empty";
  const playable = facts.kind === "ost" ? facts.ostPlayable : facts.pvPlayable;
  return playable > 0 ? "local" : "external";
}

/**
 * The single label for the primary action.
 *
 * `null` means "no button": the panel shows an explanation instead, because a
 * disabled button reads as a temporary problem rather than as "this media only
 * plays in a browser / its file is missing".
 */
export function playAreaActionLabel(
  mode: PlayAreaMode,
  kind: MediaKind,
  options: { soundtrackActive: boolean; playing: boolean },
  translate: (key: string, params?: Record<string, string | number>) => string = identityTranslate,
): string | null {
  if (mode !== "local" && mode !== "external") return null;
  /* A queue from this game is already loaded: pause/resume is the honest action
     even if the listed entries no longer look playable (the files were moved
     after the queue started), because the audio is demonstrably running. */
  if (kind === "ost" && options.soundtrackActive) return options.playing ? translate("player.pause") : translate("gameMedia.resumePlayback");
  if (kind === "ost") return mode === "external" ? null : translate("gameMedia.playSoundtrack");
  return mode === "external" ? translate("gameMedia.openPvLink") : translate("gameMedia.playPv");
}
