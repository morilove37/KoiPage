/**
 * 手动排序的纯逻辑。
 *
 * 拖拽本身在 `LibraryPage` 里做，但"把一条记录从 a 移到 b"这种下标算术最容易
 * 出错，所以抽成纯函数并单独测试：拖放事件里的 `index` 在移除源元素之后会整体
 * 前移一位，直接把两个下标塞进 `splice` 是最常见的 off-by-one 来源。
 */

/** 把 `from` 位置的元素移动到 `to` 位置，返回新数组。 */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  if (from === to) return items.slice();
  if (from < 0 || from >= items.length) return items.slice();
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  // 目标下标是在"移除之前"的坐标系里给的，所以向后移动时要减一。
  const target = Math.max(0, Math.min(next.length, to > from ? to - 1 : to));
  next.splice(target, 0, moved);
  return next;
}

/**
 * 只在"手动"排序下允许拖动。
 *
 * 按标题、评分等排序时顺序由数据决定，拖动没有可写入的位置，所以直接不响应，
 * 免得用户拖完发现没变化。
 */
export function canReorder(sortKey: string): boolean {
  return sortKey === 'manual';
}

/**
 * 把当前可见顺序写回 `sortOrder`。
 *
 * 只提交可见（未被筛选掉）的 id：如果用户正在按标签筛选后拖动，被筛掉的游戏
 * 不该被卷进来重排——它们保持原来的相对位置，后端只更新传进去的这些行。
 */
export function orderedIds(visible: readonly { id: number }[]): number[] {
  return visible.map((game) => game.id);
}
