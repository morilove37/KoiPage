/**
 * Keyboard rules for the settings search shortcut.
 *
 * Pure and DOM-type-free so the edge cases (typing in a field, IME
 * composition, modifier chords, an open dialog) are covered by `node --test`.
 */

export interface SettingsShortcutEvent {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  /** Shift is allowed: on many layouts `/` itself is typed with Shift. */
  shiftKey?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  repeat?: boolean;
}

export interface SettingsShortcutTarget {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

const EDITABLE_TAG_NAMES = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/** Elements/overlays where pressing `/` must keep its normal behaviour. */
export const SETTINGS_SHORTCUT_BLOCKING_SELECTOR =
  '[contenteditable="true"], [contenteditable=""], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';

export function isEditableSettingsTarget(target: SettingsShortcutTarget | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (target.tagName && EDITABLE_TAG_NAMES.has(target.tagName.toUpperCase())) return true;
  if (typeof target.closest === 'function') {
    try {
      if (target.closest(SETTINGS_SHORTCUT_BLOCKING_SELECTOR)) return true;
    } catch {
      // A detached or exotic target must never break the shortcut handler.
    }
  }
  return false;
}

/** Should this keydown focus the settings search box? */
export function shouldFocusSettingsSearch(
  event: SettingsShortcutEvent,
  target: SettingsShortcutTarget | null | undefined,
): boolean {
  if (event.defaultPrevented || event.isComposing || event.repeat) return false;
  if (event.key !== '/') return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  return !isEditableSettingsTarget(target);
}
