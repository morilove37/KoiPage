const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'image', 'file', 'color', 'hidden',
]);
const EDITABLE_SELECTOR = 'input, textarea, [contenteditable="true"], [contenteditable=""]';
const GAME_CONTEXT_BLOCKED_SELECTOR =
  '[data-game-context-trigger], [data-game-context-menu], [data-society-logo-trigger], [data-society-logo-menu]';

function isElement(value: unknown): value is Element {
  return typeof Element !== 'undefined' && value instanceof Element;
}

function isNode(value: unknown): value is Node {
  return typeof Node !== 'undefined' && value instanceof Node;
}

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

/**
 * 原生右键菜单（复制/粘贴/剪切/全选）应当放行的目标。
 */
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
