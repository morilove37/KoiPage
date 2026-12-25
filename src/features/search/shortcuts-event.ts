export const OPEN_SHORTCUTS_EVENT = "koipage:open-shortcuts";

/** Request the shell-level global keyboard shortcuts cheatsheet dialog to open. */
export function openGlobalShortcuts(): void {
  window.dispatchEvent(new CustomEvent(OPEN_SHORTCUTS_EVENT));
}
