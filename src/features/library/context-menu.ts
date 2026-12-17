import { currentTranslate } from "../../lib/i18n-runtime.ts";
import { shareBlockReason } from '../friends/interaction-model.ts';
import type { ShareableBlockReason } from '../friends/types.ts';
import { GAME_STATUSES, GAME_STATUS_LABELS, isFavorite } from '../../types/game.ts';
import type { Game, GameStatus } from '../../types/game.ts';

export type GameContextActionId = 'detail' | 'files' | 'launch' | 'launchOptions' | 'metadata' | 'backup' | 'share-to-friend'
  | 'backlog:add' | 'favorite:on' | 'favorite:off' | 'folder:add' | 'folder:remove' | 'tags:edit' | 'delete'
  | `status:${GameStatus}`;
export interface GameContextAction {
  id: GameContextActionId;
  label: string;
  group: 'game' | 'favorite' | 'queue' | 'status' | 'folder' | 'organize' | 'tools';
  disabled: boolean;
  checked?: boolean;
  hint?: string;
  /** Destructive actions render in the danger colour. */
  danger?: boolean;
  destination?: 'launch' | 'backup' | 'saves';
}
export interface GameContextState {
  loaded: boolean;
  archived: boolean;
  process: string;
  busy: boolean;
  backupBlocked?: boolean;
  /** Whether the page is inside a concrete custom folder, enabling「移出当前文件夹」. */
  inFolder?: boolean;
  /** Whether at least one custom folder can receive games, enabling「添加到文件夹」. */
  hasFolders?: boolean;
  /** 好友服务是否已登录且启用；未登录时隐藏「分享给好友」。 */
  friendsSignedIn?: boolean;
  /** 单选游戏在 `game_cover:<id>` 中设置的自定义封面路径。 */
  customCoverPath?: string | null;
  /** 单选游戏是否在好友隐私设置中隐藏。 */
  hiddenFromFriends?: boolean;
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
  if (!single) return [
    backlogAddAction(games, state), ...favorites, ...statuses,
    ...organizeActions(games, state),
  ];
  const starting = state.process === 'starting';
  const running = state.process === 'running' || state.process === 'stopping';
  const launchHint = !state.loaded ? currentTranslate("contextMenu.loadingInstallationStatus") : state.archived ? currentTranslate("contextMenu.markAsInstalledUnderPathsAnd")
    : !game.exePath?.trim() ? currentTranslate("contextMenu.setAnExecutableUnderPathsAnd") : starting ? currentTranslate("contextMenu.launching") : undefined;
  const hasSave = Boolean(game.savePath?.trim());
  const backupBlocked = running || starting || state.backupBlocked;
  const shareActions: GameContextAction[] = state.friendsSignedIn
    ? (() => {
        const reason = shareBlockReason({
          vndbId: game.vndbId,
          bangumiId: game.bangumiId,
          twodfanId: game.twodfanId,
          customCoverPath: state.customCoverPath,
          hidden: state.hiddenFromFriends,
        });
        return [{
          id: 'share-to-friend',
          label: currentTranslate('contextMenu.shareToFriend'),
          group: 'tools',
          disabled: busy || Boolean(reason),
          hint: reason ? shareBlockHint(reason) : undefined,
        }];
      })()
    : [];
  return [
    { id: 'launch', label: starting ? currentTranslate("home.launching") : running ? currentTranslate("contextMenu.viewRunningGame") : currentTranslate("home.play"), group: 'game',
      disabled: busy || Boolean(launchHint), hint: launchHint, destination: 'launch' },
    { id: 'launchOptions', label: currentTranslate("detailHeader.launchWithOptions"), group: 'game',
      disabled: busy, hint: currentTranslate("detailHeader.launchWithOptionsHint") },
    { id: 'detail', label: currentTranslate("contextMenu.viewGameDetails"), group: 'game', disabled: busy },
    { id: 'files', label: currentTranslate("contextMenu.pathsAndLaunchSettings"), group: 'game', disabled: busy },
    backlogAddAction(games, state),
    ...favorites, ...statuses,
    { id: 'metadata', label: currentTranslate("contextMenu.fetchMetadata"), group: 'tools', disabled: busy },
    { id: 'backup', label: hasSave ? currentTranslate("saveBackup.backUpSavesNow") : currentTranslate("contextMenu.saveAndBackupSettings"), group: 'tools',
      disabled: busy || hasSave && Boolean(backupBlocked), destination: hasSave ? 'backup' : 'saves',
      hint: !hasSave ? currentTranslate("contextMenu.chooseAFileOrFolderUnder") : backupBlocked ? currentTranslate("contextMenu.exitAllRunningGamesNormallyBefore") : undefined },
    ...shareActions,
    ...organizeActions(games, state),
  ];
}

function shareBlockHint(reason: ShareableBlockReason): string {
  if (reason === 'custom_cover') return currentTranslate('friends.shareBlock.customCover');
  if (reason === 'hidden') return currentTranslate('friends.shareBlock.hidden');
  return currentTranslate('friends.shareBlock.customGame');
}

/**
 * D4：整理类动作（文件夹 / 快速编辑标签 / 删除），单选与多选共用。
 *
 * 文件夹相关项只在确有可用文件夹（或身处具体文件夹）时出现，避免在没有
 * 自定义文件夹的库里摆一个点了没反应的入口。删除永远带二次确认，菜单只
 * 负责把请求交回页面。
 */
function organizeActions(games: readonly Game[], state: GameContextState): GameContextAction[] {
  const single = games.length === 1;
  const busy = state.busy;
  const actions: GameContextAction[] = [
    { id: 'tags:edit', label: currentTranslate("library.editTags"), group: 'organize', disabled: busy },
  ];
  if (state.hasFolders) actions.push({ id: 'folder:add', label: currentTranslate("library.addToFolderEllipsis"), group: 'organize', disabled: busy });
  if (state.inFolder) actions.push({ id: 'folder:remove', label: currentTranslate("library.removeFromCurrentFolder"), group: 'organize', disabled: busy });
  actions.push({
    id: 'delete',
    label: single ? currentTranslate("library.deleteGame") : currentTranslate("library.deleteSelectedGames", { count: games.length }),
    group: 'organize', disabled: busy, danger: true,
  });
  return actions;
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

/**
 * 原生右键菜单（复制/粘贴/剪切/全选）应当放行的目标：
 * - 可编辑文本控件：input（排除勾选/单选/滑块/按钮/颜色/文件等非文本类型）、textarea、
 *   contenteditable="true" / ""（以及直接带 isContentEditable 的元素）；
 * - 或者当前页面存在非空文本选区（用户划词后右键复制），且选区锚点位于该元素内或正文上。
 *
 * 仅用于 `contextmenu` 事件；右键 pointer 事件仍走遮罩隔离逻辑，避免误关弹窗。
 */
const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'image', 'file', 'color', 'hidden',
]);
const EDITABLE_SELECTOR = 'input, textarea, [contenteditable="true"], [contenteditable=""]';

function isEditableElement(node: unknown): node is Element {
  if (!isElement(node)) return false;
  const target = node.closest(EDITABLE_SELECTOR);
  if (!isElement(target)) return false;
  if (target.tagName === 'INPUT') {
    const type = (target.getAttribute('type') ?? 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  if (target.tagName === 'TEXTAREA') return true;
  if (target instanceof HTMLElement && target.isContentEditable === false && target.getAttribute('contenteditable') === null) {
    return false;
  }
  return true;
}

const GAME_CONTEXT_BLOCKED_SELECTOR =
  '[data-game-context-trigger], [data-game-context-menu], [data-society-logo-trigger], [data-society-logo-menu]';

function hasTextSelectionWithin(target: unknown): boolean {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return false;
  if (isElement(target) && Boolean(target.closest(GAME_CONTEXT_BLOCKED_SELECTOR))) return false;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.toString().trim().length === 0) return false;
  if (!isNode(target)) return false;
  const anchor = selection.anchorNode;
  if (anchor && (anchor === target || target.contains(anchor))) return true;
  const focus = selection.focusNode;
  if (focus && (focus === target || target.contains(focus))) return true;
  try {
    return selection.containsNode(target, true);
  } catch {
    return false;
  }
}

function isElement(value: unknown): value is Element {
  return typeof Element !== 'undefined' && value instanceof Element;
}

function isNode(value: unknown): value is Node {
  return typeof Node !== 'undefined' && value instanceof Node;
}

export function allowsNativeContextMenu(target: Element | null): boolean {
  if (!target) return false;
  if (isEditableElement(target)) return true;
  return hasTextSelectionWithin(target);
}

/**
 * 右键按在未聚焦的文本输入控件（input/textarea/contenteditable）上时，
 * 放行 pointerdown/mousedown，让 WebView2 在弹出原生菜单前先落焦点和光标。
 */
export function allowsNativeFocusOnRightClick(target: Element | null): boolean {
  return isEditableElement(target);
}

/**
 * `contextmenu` 事件是否放行（不 preventDefault / 不阻断）：
 * 原生文本控件或划词选区放行；游戏卡片/行与社团徽标的自定义菜单触发器也放行，
 * 让页面组件自己处理；其余（弹窗遮罩、普通背景）保持屏蔽。
 */
export function allowsGameContextEvent(target: { closest?: (selector: string) => unknown } | null, eventType = 'pointerdown'): boolean {
  if (eventType === 'contextmenu') {
    return allowsNativeContextMenu(isElement(target) ? target : null)
      || Boolean(target?.closest?.('[data-game-context-trigger], [data-game-context-menu], [data-society-logo-trigger], [data-society-logo-menu], [data-allow-native-context-menu]'));
  }
  return Boolean(target?.closest?.('[data-game-context-trigger], [data-game-context-menu], [data-society-logo-trigger], [data-society-logo-menu]'));
}

export function restoreFocusAfterOutsideClick(target: { closest?: (selector: string) => unknown } | null, button: number): boolean {
  return button === 2 || !target?.closest?.('a[href],button,input,select,textarea,[contenteditable="true"],[tabindex]:not([tabindex="-1"])');
}
