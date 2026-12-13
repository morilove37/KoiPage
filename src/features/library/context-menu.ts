import { currentTranslate } from "../../lib/i18n-runtime.ts";
import { GAME_STATUSES, GAME_STATUS_LABELS, isFavorite } from '../../types/game.ts';
import type { Game, GameStatus } from '../../types/game.ts';

export type GameContextActionId = 'detail' | 'files' | 'launch' | 'metadata' | 'backup'
  | 'backlog:add' | 'favorite:on' | 'favorite:off' | `status:${GameStatus}`;
export interface GameContextAction {
  id: GameContextActionId;
  label: string;
  group: 'game' | 'favorite' | 'queue' | 'status' | 'tools';
  disabled: boolean;
  checked?: boolean;
  hint?: string;
  destination?: 'launch' | 'backup' | 'saves';
}
export interface GameContextState {
  loaded: boolean;
  archived: boolean;
  process: string;
  busy: boolean;
  backupBlocked?: boolean;
  /**
   * 已在待玩队列里的游戏 id。
   *
   * 可选：菜单只关心「能不能再点一次」，拿不到队列时（待玩面板还没读过）就按
   * 「都不在队列里」处理，后端 `backlog_add` 本身幂等，最坏结果只是多一次点击。
   */
  queuedIds?: ReadonlySet<number>;
}

/** 没有队列信息时的空集合，避免每次调用都新建一个。 */
const NO_QUEUED_IDS: ReadonlySet<number> = new Set();

/** Right-click preserves selection; only an already selected target addresses the visible selection. */
export function contextMenuTargets<T extends { id: number }>(targetId: number, selected: ReadonlySet<number>, visible: readonly T[]): T[] {
  if (!visible.some(game => game.id === targetId)) return [];
  return visible.filter(game => selected.has(targetId) ? selected.has(game.id) : game.id === targetId);
}

export function isContextMenuCurrent(snapshot: { scope: string; gameIds: readonly number[] }, scope: string, visible: readonly { id: number }[]): boolean {
  if (snapshot.scope !== scope || !snapshot.gameIds.length) return false;
  const available = new Set(visible.map(game => game.id));
  return snapshot.gameIds.every(id => available.has(id));
}

/**
 * 「加入待玩队列」这一条。
 *
 * 抽成纯函数是为了让「已在队列中就不给再点」这条判定能被 `node --test` 直接
 * 覆盖：菜单只在打开时算一次动作表，用户很难在界面上复现「一部在队列、一部不在」
 * 的多选组合。
 *
 * 多选时只要有还能加的就不禁用——后端 `backlog_add` 对已在队列里的 id 是幂等的，
 * 为了部分已在队列而整条禁掉，用户得先手动剔掉那几部才能继续。
 */
export function backlogAddAction(games: readonly { id: number }[], state: GameContextState): GameContextAction {
  const queued = state.queuedIds ?? NO_QUEUED_IDS;
  const allQueued = games.length > 0 && games.every(game => queued.has(game.id));
  return {
    id: 'backlog:add',
    label: games.length === 1 ? currentTranslate("detailHeader.addToBacklog") : currentTranslate("contextMenu.addSelectedGamesToBacklog", { count: games.length }),
    group: 'queue',
    disabled: state.busy || allQueued,
    hint: allQueued ? currentTranslate("detailHeader.alreadyInBacklog") : undefined,
  };
}

export function gameContextActions(games: readonly Game[], state: GameContextState): GameContextAction[] {
  if (!games.length) return [];
  const single = games.length === 1;
  const game = games[0];
  const busy = state.busy;
  const statuses: GameContextAction[] = GAME_STATUSES.map(status => ({
    id: `status:${status}`, label: `${single ? '' : currentTranslate("contextMenu.setAllTo")}${GAME_STATUS_LABELS[status]}`,
    group: 'status', disabled: busy,
    checked: games.every(game => game.status === status),
  }));
  const favorites: GameContextAction[] = single ? [{
    id: isFavorite(game) ? 'favorite:off' : 'favorite:on', label: isFavorite(game) ? currentTranslate("gameCard.removeFromFavorites") : currentTranslate("gameCard.addToFavorites"),
    group: 'favorite', disabled: busy,
  }] : [
    { id: 'favorite:on', label: currentTranslate("contextMenu.favoriteSelectedGames"), group: 'favorite', disabled: busy },
    { id: 'favorite:off', label: currentTranslate("contextMenu.removeSelectedGamesFromFavorites"), group: 'favorite', disabled: busy },
  ];
  if (!single) return [backlogAddAction(games, state), ...favorites, ...statuses];
  const starting = state.process === 'starting';
  const running = state.process === 'running' || state.process === 'stopping';
  const launchHint = !state.loaded ? currentTranslate("contextMenu.loadingInstallationStatus") : state.archived ? currentTranslate("contextMenu.markAsInstalledUnderPathsAnd")
    : !game.exePath?.trim() ? currentTranslate("contextMenu.setAnExecutableUnderPathsAnd") : starting ? currentTranslate("contextMenu.launching") : undefined;
  const hasSave = Boolean(game.savePath?.trim());
  const backupBlocked = running || starting || state.backupBlocked;
  return [
    { id: 'launch', label: starting ? currentTranslate("home.launching") : running ? currentTranslate("contextMenu.viewRunningGame") : currentTranslate("home.play"), group: 'game',
      disabled: busy || Boolean(launchHint), hint: launchHint, destination: 'launch' },
    { id: 'detail', label: currentTranslate("contextMenu.viewGameDetails"), group: 'game', disabled: busy },
    { id: 'files', label: currentTranslate("contextMenu.pathsAndLaunchSettings"), group: 'game', disabled: busy },
    backlogAddAction(games, state),
    ...favorites, ...statuses,
    { id: 'metadata', label: currentTranslate("contextMenu.fetchMetadata"), group: 'tools', disabled: busy },
    { id: 'backup', label: hasSave ? currentTranslate("saveBackup.backUpSavesNow") : currentTranslate("contextMenu.saveAndBackupSettings"), group: 'tools',
      disabled: busy || hasSave && Boolean(backupBlocked), destination: hasSave ? 'backup' : 'saves',
      hint: !hasSave ? currentTranslate("contextMenu.chooseAFileOrFolderUnder") : backupBlocked ? currentTranslate("contextMenu.exitAllRunningGamesNormallyBefore") : undefined },
  ];
}

export function contextMenuPosition(point: { x: number; y: number }, size: { width: number; height: number }, viewport: { width: number; height: number }) {
  return {
    left: Math.max(8, Math.min(point.x, viewport.width - size.width - 8)),
    top: Math.max(8, Math.min(point.y, viewport.height - size.height - 8)),
  };
}

export function nextMenuIndex(actions: readonly { disabled: boolean }[], current: number, key: string): number {
  const enabled = actions.flatMap((action, index) => action.disabled ? [] : [index]);
  if (!enabled.length) return -1;
  if (key === 'Home') return enabled[0];
  if (key === 'End') return enabled[enabled.length - 1];
  const position = enabled.indexOf(current);
  if (position < 0) return key === 'ArrowUp' ? enabled[enabled.length - 1] : enabled[0];
  return enabled[(position + (key === 'ArrowUp' ? -1 : 1) + enabled.length) % enabled.length];
}

export function isContextMenuKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey;
}

export function allowsGameContextEvent(target: { closest?: (selector: string) => unknown } | null, eventType = 'pointerdown'): boolean {
  return eventType === 'contextmenu' || Boolean(target?.closest?.('[data-game-context-trigger], [data-game-context-menu], [data-society-logo-trigger], [data-society-logo-menu]'));
}

export function restoreFocusAfterOutsideClick(target: { closest?: (selector: string) => unknown } | null, button: number): boolean {
  return button === 2 || !target?.closest?.('a[href],button,input,select,textarea,[contenteditable="true"],[tabindex]:not([tabindex="-1"])');
}
