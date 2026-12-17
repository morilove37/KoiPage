/**
 * D4：Shift 连选的纯函数部分 —— 从锚点到目标（含两端）在可见顺序里的全部 id。
 *
 * 抽成独立模块是为了能脱离 React 直接测：越界、锚点不在可见列表、同点重复
 * 点击这些边界在界面上很难手动复现。锚点或目标不在可见集合里时返回空数组，
 * 调用方据此退回普通单击语义。
 */
export function rangeSelectedIds(visibleIds: readonly number[], anchorId: number | null, targetId: number): number[] {
  if (anchorId === null) return [];
  const from = visibleIds.indexOf(anchorId);
  const to = visibleIds.indexOf(targetId);
  if (from < 0 || to < 0) return [];
  const [start, end] = from <= to ? [from, to] : [to, from];
  return visibleIds.slice(start, end + 1);
}
