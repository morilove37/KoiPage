import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  contextMenuTargets, gameContextActions, contextMenuPosition, nextMenuIndex,
  isContextMenuKey, allowsGameContextEvent, allowsNativeContextMenu, allowsNativeFocusOnRightClick, isContextMenuCurrent, restoreFocusAfterOutsideClick,
} from '../src/features/library/context-menu.ts';

const game = (id, patch = {}) => ({ id, title: `游戏 ${id}`, favorite: 0, status: 'unplayed',
  installPath: 'E:\\Games\\Title', exePath: 'E:\\Games\\Title\\game.exe', savePath: 'E:\\Saves', ...patch });
const ready = { loaded: true, archived: false, process: 'idle', busy: false };

test('a selected target opens only the currently visible selection in display order', () => {
  assert.deepEqual(contextMenuTargets(2, new Set([99, 3, 2]), [game(1), game(2), game(3)]).map(g => g.id), [2, 3]);
  assert.deepEqual(contextMenuTargets(1, new Set([2, 3]), [game(1), game(2), game(3)]).map(g => g.id), [1]);
  assert.deepEqual(contextMenuTargets(99, new Set([99]), [game(1)]), []);
});

test('a menu snapshot closes when its target disappears or its filter and selection scope changes', () => {
  const snapshot = { scope: 'selected:2,3', gameIds: [2, 3] };
  assert.equal(isContextMenuCurrent(snapshot, 'selected:2,3', [game(2), game(3)]), true);
  assert.equal(isContextMenuCurrent(snapshot, 'selected:2,3', [game(2)]), false);
  assert.equal(isContextMenuCurrent(snapshot, 'selected:2', [game(2), game(3)]), false);
});

test('single game actions reflect favourite, status and configured backup destination', () => {
  const actions = gameContextActions([game(1, { favorite: 1, status: 'playing' })], ready);
  assert.equal(actions.find(a => a.id === 'favorite:off').disabled, false);
  assert.equal(actions.find(a => a.id === 'status:playing').checked, true);
  assert.equal(actions.find(a => a.id === 'backup').destination, 'backup');
  assert.equal(actions.find(a => a.id === 'metadata').disabled, false);
  assert.equal(actions.some(a => a.id === 'directory'), false);
});

test('archived, missing paths and starting games cannot be launched from the menu', () => {
  for (const [entry, state] of [[game(1), { ...ready, archived: true }],
    [game(1, { exePath: '  ', installPath: '' }), ready], [game(1), { ...ready, loaded: false }],
    [game(1), { ...ready, process: 'starting' }]]) {
    const actions = gameContextActions([entry], state);
    assert.equal(actions.find(a => a.id === 'launch').disabled, true);
    assert.equal(actions.find(a => a.id === 'files').disabled, false);
  }
});

test('running games open their launch panel and cannot be backed up before exit', () => {
  const actions = gameContextActions([game(1)], { ...ready, process: 'running' });
  assert.equal(actions.find(a => a.id === 'launch').destination, 'launch');
  assert.equal(actions.find(a => a.id === 'launch').disabled, false);
  assert.equal(actions.find(a => a.id === 'backup').disabled, true);
});

test('backup without a persisted save path leads to configuration instead of reporting a backup', () => {
  const actions = gameContextActions([game(1, { savePath: '  ' })], ready);
  assert.equal(actions.find(a => a.id === 'backup').destination, 'saves');
  assert.equal(actions.find(a => a.id === 'backup').disabled, false);
  const running = gameContextActions([game(1, { savePath: null })], { ...ready, process: 'running', backupBlocked: true });
  assert.equal(running.find(a => a.id === 'backup').disabled, false, 'Opening the existing setup partition performs no backup and remains available');
});

test('backup respects the existing server rule requiring every tracked game to have exited', () => {
  const actions = gameContextActions([game(1)], { ...ready, backupBlocked: true });
  assert.equal(actions.find(a => a.id === 'backup').disabled, true);
  assert.equal(actions.find(a => a.id === 'launch').disabled, false);
});

test('multi-selection exposes only batch-safe favourites, queueing and statuses and disables them while writing', () => {
  const actions = gameContextActions([game(1), game(2, { favorite: 1 })], ready);
  // 多选也提供批量安全的整理动作：编辑标签 / 删除（需二次确认），不再只有收藏、队列与状态。
  assert.deepEqual(actions.filter(a => !a.id.startsWith('status:')).map(a => a.id), ['backlog:add', 'favorite:on', 'favorite:off', 'tags:edit', 'delete']);
  assert.equal(actions.filter(a => a.id.startsWith('status:')).length, 6);
  assert.equal(gameContextActions([game(1), game(2)], { ...ready, busy: true }).every(a => a.disabled), true);
  assert.deepEqual(gameContextActions([], ready), []);
});

test('menu placement remains within viewport even beside bottom and right edges', () => {
  assert.deepEqual(contextMenuPosition({ x: 990, y: 790 }, { width: 260, height: 450 }, { width: 1000, height: 800 }), { left: 732, top: 342 });
  assert.deepEqual(contextMenuPosition({ x: -40, y: -5 }, { width: 260, height: 900 }, { width: 300, height: 400 }), { left: 8, top: 8 });
});

test('keyboard navigation wraps and skips disabled actions with Home and End support', () => {
  const actions = [{ disabled: true }, { disabled: false }, { disabled: true }, { disabled: false }];
  assert.equal(nextMenuIndex(actions, -1, 'ArrowDown'), 1);
  assert.equal(nextMenuIndex(actions, 3, 'ArrowDown'), 1);
  assert.equal(nextMenuIndex(actions, 1, 'ArrowUp'), 3);
  assert.equal(nextMenuIndex(actions, 3, 'Home'), 1);
  assert.equal(nextMenuIndex(actions, 1, 'End'), 3);
  assert.equal(nextMenuIndex([{ disabled: true }], 0, 'ArrowDown'), -1);
  assert.equal(isContextMenuKey({ key: 'F10', shiftKey: true }), true);
  assert.equal(isContextMenuKey({ key: 'ContextMenu', shiftKey: false }), true);
  assert.equal(isContextMenuKey({ key: 'F10', shiftKey: false }), false);
});

test('global right-click suppression allows only game triggers and custom menu surfaces', () => {
  const target = { closest: selector => selector.includes('data-game-context-trigger') ? {} : null };
  assert.equal(allowsGameContextEvent(target), true);
  assert.equal(allowsGameContextEvent({ closest: () => null }), false);
  assert.equal(allowsGameContextEvent(null), false);
  assert.equal(allowsGameContextEvent({ closest: () => null }, 'contextmenu'), false,
    'Plain surfaces still suppress the native context menu; only editable controls, selections, or game triggers opt out');
  assert.equal(allowsGameContextEvent({ closest: selector => selector.includes('data-game-context-trigger') ? {} : null }, 'contextmenu'), true);
  assert.equal(allowsGameContextEvent({ closest: selector => selector.includes('data-allow-native-context-menu') ? {} : null }, 'contextmenu'), true);
  assert.equal(allowsGameContextEvent({ closest: () => null }, 'pointerdown'), false);
});

function fakeDom() {
  class FakeNode {
    constructor(parent = null) { this.parent = parent; }
    contains(other) {
      for (let cur = other; cur; cur = cur.parent) if (cur === this) return true;
      return false;
    }
  }
  class FakeElement extends FakeNode {
    constructor(tagName, { type = null, contenteditable = null, attrs = [] } = {}, parent = null) {
      super(parent);
      this.tagName = tagName.toUpperCase();
      this.type = type;
      this.contenteditable = contenteditable;
      this.attrs = attrs;
      this.isContentEditable = contenteditable === 'true' || contenteditable === '';
      this.anchorNode = null;
    }
    getAttribute(name) {
      if (name === 'type') return this.type;
      if (name === 'contenteditable') return this.contenteditable;
      return null;
    }
    closest(selector) {
      for (let cur = this; cur; cur = cur.parent) {
        if (!(cur instanceof FakeElement)) continue;
        if (selector.includes('contenteditable') && cur.contenteditable !== null) return cur;
        if (selector.includes('input') && cur.tagName === 'INPUT') return cur;
        if (selector.includes('textarea') && cur.tagName === 'TEXTAREA') return cur;
        for (const attr of cur.attrs) {
          if (selector.split(',').some(part => part.trim() === `[${attr}]` || part.trim() === `[${attr}="true"]` || part.trim() === `[${attr}=""]`)) return cur;
        }
      }
      return null;
    }
  }
  const selection = {
    isCollapsed: true, anchorNode: null, focusNode: null, text: '',
    toString() { return this.text; },
    containsNode(node) { return this.anchorNode ? (node === this.anchorNode || this.anchorNode.contains(node) || node.contains(this.anchorNode)) : false; },
  };
  globalThis.Element = FakeElement;
  globalThis.Node = FakeNode;
  globalThis.HTMLElement = FakeElement;
  globalThis.window = { getSelection: () => selection };
  globalThis.document = { body: new FakeElement('body') };
  return { FakeElement, selection };
}

test('allowsNativeContextMenu passes editable text controls, selections, and plain elements stay blocked', () => {
  const { FakeElement, selection } = fakeDom();
  try {
    const root = new FakeElement('div', {}, globalThis.document.body);
    const input = (type, attrs = []) => new FakeElement('input', { type, attrs }, root);
    const textarea = new FakeElement('textarea', {}, root);
    const editable = new FakeElement('div', { contenteditable: 'true' }, root);
    assert.equal(allowsNativeContextMenu(textarea), true);
    assert.equal(allowsNativeFocusOnRightClick(textarea), true);
    assert.equal(allowsNativeFocusOnRightClick(input('text')), true);
    assert.equal(allowsNativeFocusOnRightClick(input('checkbox')), false);
    assert.equal(allowsNativeContextMenu(editable), true);
    assert.equal(allowsNativeContextMenu(input('text')), true);
    assert.equal(allowsNativeContextMenu(input(null)), true);
    for (const type of ['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'image', 'file', 'color', 'hidden']) {
      assert.equal(allowsNativeContextMenu(input(type)), false, `${type} is not a text control`);
    }
    assert.equal(allowsNativeContextMenu(root), false);
    assert.equal(allowsNativeContextMenu(null), false);

    // A real text selection opts in only for the selected node / ancestor, never unrelated siblings or game triggers.
    const anchor = new FakeElement('p', {}, root);
    const unrelated = new FakeElement('span', {}, root);
    const gameCard = new FakeElement('div', { attrs: ['data-game-context-trigger'] }, anchor);
    selection.isCollapsed = false;
    selection.text = '可复制的标题';
    selection.anchorNode = anchor;
    selection.focusNode = anchor;
    assert.equal(allowsNativeContextMenu(anchor), true);
    assert.equal(allowsGameContextEvent(root, 'contextmenu'), true);
    assert.equal(allowsNativeContextMenu(unrelated), false);
    assert.equal(allowsNativeContextMenu(gameCard), false);
    // Empty / collapsed selections do not.
    selection.text = '   ';
    assert.equal(allowsNativeContextMenu(anchor), false);
    selection.isCollapsed = true;
    assert.equal(allowsNativeContextMenu(anchor), false);
    // Right-click pointer events still stay masked on plain surfaces.
    assert.equal(allowsGameContextEvent(textarea, 'pointerdown'), false);
  } finally {
    delete globalThis.Element; delete globalThis.Node; delete globalThis.HTMLElement; delete globalThis.window; delete globalThis.document;
  }
});

test('outside blank clicks restore the trigger while a clicked input or button keeps its focus', () => {
  assert.equal(restoreFocusAfterOutsideClick({ closest: () => null }, 0), true);
  assert.equal(restoreFocusAfterOutsideClick({ closest: () => ({}) }, 0), false);
  assert.equal(restoreFocusAfterOutsideClick({ closest: () => ({}) }, 2), true);
});

test('share-to-friend is hidden when signed out and enforces scheme B block hints when signed in', () => {
  const shareable = game(1, { vndbId: 'v18000', bangumiId: null, twodfanId: null });
  assert.equal(gameContextActions([shareable], { ...ready, friendsSignedIn: false }).some(a => a.id === 'share-to-friend'), false);
  assert.equal(gameContextActions([shareable], ready).some(a => a.id === 'share-to-friend'), false);

  // 多选不展示单作分享项
  assert.equal(
    gameContextActions([shareable, game(2, { vndbId: 'v12' })], { ...ready, friendsSignedIn: true }).some(a => a.id === 'share-to-friend'),
    false,
  );

  const allowed = gameContextActions([shareable], { ...ready, friendsSignedIn: true }).find(a => a.id === 'share-to-friend');
  assert.equal(allowed?.disabled, false);
  assert.equal(allowed?.hint, undefined);

  const customGame = game(2, { vndbId: null, bangumiId: null, twodfanId: '999' });
  const customAction = gameContextActions([customGame], { ...ready, friendsSignedIn: true }).find(a => a.id === 'share-to-friend');
  assert.equal(customAction?.disabled, true);
  assert.match(customAction?.hint ?? '', /自定义游戏|public library ID/i);

  const customCoverAction = gameContextActions([shareable], {
    ...ready,
    friendsSignedIn: true,
    customCoverPath: 'E:/custom/cover.png',
    hiddenFromFriends: true,
  }).find(a => a.id === 'share-to-friend');
  assert.equal(customCoverAction?.disabled, true);
  assert.match(customCoverAction?.hint ?? '', /自定义封面|custom cover/i);

  const hiddenAction = gameContextActions([shareable], {
    ...ready,
    friendsSignedIn: true,
    hiddenFromFriends: true,
  }).find(a => a.id === 'share-to-friend');
  assert.equal(hiddenAction?.disabled, true);
  assert.match(hiddenAction?.hint ?? '', /隐藏|Hidden/i);
});
