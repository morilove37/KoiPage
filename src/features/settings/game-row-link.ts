/**
 * Pure rules for clicking an issue/title row to jump to the game's detail page.
 *
 * Shared by `PathRepairPanel` and `DuplicateMergePanel` (and their tests).
 * Clicks on the row's own controls (checkbox/radio/label/button/link) keep
 * their normal behaviour so ticking a duplicate or picking a primary never
 * navigates away from the settings page.
 */

export function gameDetailPath(gameId: number): `/library/${number}` {
  return `/library/${gameId}`;
}

export function isValidGameId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export interface ClickTargetShape {
  closest?: (selector: string) => unknown;
}

/** Selectors that opt a click out of the row's "open details" behaviour. */
export const ROW_INTERACTIVE_SELECTOR =
  'a, button, input, select, textarea, label, summary, [role="button"], [role="checkbox"], [role="radio"], [data-row-action]';

/**
 * True when a row click should navigate to the game detail page: plain primary
 * clicks on non-interactive row content, with no modifier keys (Ctrl/Shift/
 * middle-click on the title `<a>` stay browser-native).
 */
export function shouldOpenGameRow(
  event: { defaultPrevented?: boolean; button?: number; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean },
  target: ClickTargetShape | null | undefined,
): boolean {
  if (event.defaultPrevented) return false;
  if ((event.button ?? 0) !== 0) return false;
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return false;
  if (target && typeof target.closest === 'function') {
    try {
      if (target.closest(ROW_INTERACTIVE_SELECTOR)) return false;
    } catch {
      // Unusual targets (text nodes in some engines) simply use the default path.
    }
  }
  return true;
}

/** Textarea guard for keyboard handlers: Enter/Space on a row opens the detail page. */
export function isRowActivationKey(event: { key: string; target?: unknown }): boolean {
  if (event.key !== 'Enter' && event.key !== ' ') return false;
  const target = event.target as { tagName?: string } | null;
  const tag = target?.tagName?.toUpperCase();
  return tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && tag !== 'BUTTON' && tag !== 'A';
}
