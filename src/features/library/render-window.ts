/**
 * 一批放行多少条给渲染层。
 *
 * 这里是「数据分批」，和 `virtual-window.ts` 的「DOM 虚拟化」是两层不同的东西：
 * 分批控制有多少条进入渲染数组，虚拟化控制这个数组里真正挂载多少个卡片节点。
 * 批大小保持 120 是因为它刚好比一屏（4 列 × 约 5 行）多出几屏的余量，用户连续
 * 滚动时不会撞上「还没放行」的空白；再大就会让首批 DOM 数量重新堆起来。
 */
export const LIBRARY_RENDER_BATCH = 120;

/** Keep full-result filtering/selection separate from the mounted UI batch. */
export function libraryRenderCount(total: number, requested = LIBRARY_RENDER_BATCH): number {
  const count = Number.isFinite(requested) && requested > 0 ? Math.max(LIBRARY_RENDER_BATCH, Math.floor(requested)) : LIBRARY_RENDER_BATCH;
  return Math.min(Math.max(0, total), count);
}

/** Extend by whole batches so items after the focus target are ready too. */
export function libraryRenderCountForFocus(total: number, current: number, focusIndex: number): number {
  const throughTarget = Math.ceil((focusIndex + 1) / LIBRARY_RENDER_BATCH) * LIBRARY_RENDER_BATCH;
  return libraryRenderCount(total, Math.max(current, throughTarget));
}
