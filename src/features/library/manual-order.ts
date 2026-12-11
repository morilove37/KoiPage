/**
 * 手动排序的纯逻辑。
 *
 * 拖拽本身在 `useManualOrder` 里做，但"把一条记录从 a 移到 b"这种下标算术最容易
 * 出错，所以抽成纯函数并单独测试：拖放事件里的 `index` 在移除源元素之后会整体
 * 前移一位，直接把两个下标塞进 `splice` 是最常见的 off-by-one 来源。
 */

/** 把 `from` 位置的元素移动到 `to` 位置，返回新数组。 */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  return moveToIndex(items, from, insertionIndex(items.length, from, to));
}

function moveToIndex<T>(items: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= items.length) return items.slice();
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

function insertionIndex(length: number, from: number, before: number): number {
  // 移除源卡片后，它右边的插入位置向前一格。
  return Math.max(0, Math.min(length - 1, before > from ? before - 1 : before));
}

/** 卡片松手后占据的格子，同时用于拖动时的空位预览。 */
export function dropIndex(length: number, from: number, target: number, after: boolean): number {
  const before = target < 0 || target >= length ? length : target + Number(after);
  return insertionIndex(length, from, before);
}

/** 源卡与落点之间的卡片各让出一格，其他卡片保持原位。 */
export function projectedIndex(index: number, from: number, to: number): number {
  if (index === from) return to;
  if (from < index && index <= to) return index - 1;
  if (to <= index && index < from) return index + 1;
  return index;
}

/**
 * 把 `from` 放到 `targetIndex` 那一格的「前面」或「后面」。
 *
 * 拖放时拿到的是"松手时指针压在哪一格、压在该格的前半还是后半"，而不是一个
 * 现成的目标下标——这两种坐标系的换算只差一个 `+1`，但一旦写反，用户会发现
 * 卡片总是落在鼠标的另一侧。所以换算单独成函数并测试。
 */
export function moveToSlot<T>(
  items: readonly T[],
  from: number,
  targetIndex: number,
  after: boolean,
): T[] {
  return moveToIndex(items, from, dropIndex(items.length, from, targetIndex, after));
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
