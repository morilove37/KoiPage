/**
 * "Go to Paths and launch" from inside the launch dialog.
 *
 * The launch dialog can be opened from anywhere (home, library, the global
 * shortcut, the detail page). When the preflight blocks a launch, the user
 * needs to land on the game's 路径与启动 tab. Callers that can navigate pass
 * `onOpenPaths` to the dialog directly; for the app-level dialog a small
 * window event is used so `App` (which owns the router) can navigate without
 * the launch feature importing router hooks.
 */
export const OPEN_PATHS_EVENT = "koipage-open-paths";

export interface OpenPathsDetail {
  gameId: number;
}

/** Ask whoever renders the app shell to open `/library/:id?tab=files`. */
export function requestOpenPaths(gameId: number): void {
  window.dispatchEvent(new CustomEvent<OpenPathsDetail>(OPEN_PATHS_EVENT, { detail: { gameId } }));
}
