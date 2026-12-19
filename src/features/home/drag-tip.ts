/** Settings key storing whether the one-time home card drag tip has ever been shown. */
export const HOME_DRAG_TIP_SEEN_KEY = "home_card_drag_tip_seen_v1";

/** Same truthy spellings accepted by other boolean flags in the settings table. */
export function isHomeDragTipSeen(value: string | null): boolean {
  return ["1", "true", "yes", "on"].includes(value?.trim().toLowerCase() ?? "");
}

export interface HomeDragTipEligibility {
  /** `null` while loading or unreadable; `true` once shown in any version. */
  seen: boolean | null;
  /** True only after the app has transitioned from a previous version to a newer one. */
  hasUpdated: boolean;
  /** True while startup update/announcement flows or another modal owns the screen. */
  blocked: boolean;
  /** True when at least one swappable group on Home currently shows 2+ cards. */
  hasDraggableCards: boolean;
}

/**
 * Show the drag hint strictly once per user on their first version update.
 * Once shown (and persisted), subsequent version updates must never show it again.
 */
export function shouldShowHomeDragTip(input: HomeDragTipEligibility): boolean {
  return input.seen === false && input.hasUpdated && !input.blocked && input.hasDraggableCards;
}
