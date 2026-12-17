/**
 * 虚拟滚动的纯计算部分（不依赖 React、不碰 DOM）。
 *
 * 为什么单独抽出来：库滚动时每帧都要算一次可见区间，这段逻辑一旦和组件、
 * 事件监听混在一起就只能靠肉眼验证。抽成纯函数后可以直接用 `node --test` 跑
 * 边界情况（空库、只有一屏、正好卡在行边界、overscan 越界），
 * 而组件那边只负责「把 scrollTop 喂进来、把 padding 用出去」。
 *
 * 这里只减少 DOM 数量，不改变数据量：数据分批仍由 `use-infinite-reveal` +
 * `render-window.ts` 负责，两者叠加。
 */

export interface WindowRange {
  /** 第一个要渲染的下标（含）。 */
  start: number;
  /** 最后一个要渲染的下标（不含）。 */
  end: number;
  /** 上方占位高度，撑住滚动条，让已渲染的卡片停在正确的视觉位置。 */
  topPadding: number;
  /** 下方占位高度，同上。 */
  bottomPadding: number;
}

export interface WindowInput {
  /** 滚动容器当前的 scrollTop（像素）。 */
  scrollTop: number;
  /** 滚动容器可视高度（像素）。 */
  viewportHeight: number;
  /**
   * 单行高度估计值。
   *
   * 网格里的卡片高度是自适应的（`minmax(180px,1fr)` 决定列宽，封面 3:4，
   * 标题可能一行也可能两行），所以这里只能是估计值。估计偏差只会让滚动条
   * 长度略有出入，不会丢卡片——上下 padding 永远按同一套估计值算，
   * 内容总高度是自洽的。
   */
  itemHeight: number;
  /** 列数。1 表示列表模式；<=0 按 1 处理。 */
  columns: number;
  /** 参与滚动的条目总数。 */
  total: number;
  /** 视口外额外多渲染几行，默认 2，减少快速滚动时的白屏。 */
  overscan?: number;
  /**
   * 行与行之间的间距（像素），默认 0。
   *
   * `itemHeight` 里已经把间距算进每一行（`estimateGridRowHeight` 的返回值
   * 包含 gap），但真实内容高度是 `行数 × 卡片高 + (行数 - 1) × 间距`——最后
   * 一行下面没有间距。不扣掉这一个 gap，占位总高度就比真实内容多 12px，滚动
   * 到底部时滚动条会多出一小截空白。
   */
  rowGap?: number;
}

const DEFAULT_OVERSCAN = 2;

/**
 * 计算当前应该渲染的下标区间和上下占位高度。
 *
 * 网格模式（`columns > 1`）按行计算，返回值仍然是「条目下标」而不是行号：
 * 调用方拿 `games.slice(start, end)` 就能直接用。
 */
export function computeWindow(input: WindowInput): WindowRange {
  const total = Number.isFinite(input.total) ? Math.max(0, Math.floor(input.total)) : 0;
  const empty: WindowRange = { start: 0, end: 0, topPadding: 0, bottomPadding: 0 };
  if (total === 0) return empty;

  // 列数与行高都要有下界，否则下面会出现除以 0 或负数区间。
  // 这些值来自 `getComputedStyle` 和估算公式，量测失败的瞬间可能拿到 0。
  const columns = Number.isFinite(input.columns) ? Math.max(1, Math.floor(input.columns)) : 1;
  const itemHeight = Number.isFinite(input.itemHeight) && input.itemHeight > 0 ? input.itemHeight : 1;
  const viewportHeight =
    Number.isFinite(input.viewportHeight) && input.viewportHeight > 0 ? input.viewportHeight : 0;
  const scrollTop = Number.isFinite(input.scrollTop) ? Math.max(0, input.scrollTop) : 0;
  const overscan = Number.isFinite(input.overscan)
    ? Math.max(0, Math.floor(input.overscan ?? DEFAULT_OVERSCAN))
    : DEFAULT_OVERSCAN;

  const rowCount = Math.ceil(total / columns);

  // 视口高 0（还没量到尺寸、或容器被折叠）时仍然渲染第一屏附近的内容，
  // 否则首帧会整块空白，看起来像加载失败。
  const effectiveViewport = viewportHeight > 0 ? viewportHeight : itemHeight;

  const firstVisibleRow = Math.floor(scrollTop / itemHeight);
  // `end` 是开区间，所以最后一行用 ceil：滚到一行中间时这一行也要渲染。
  const lastVisibleRow = Math.ceil((scrollTop + effectiveViewport) / itemHeight);

  const firstRow = Math.max(0, Math.min(rowCount - 1, firstVisibleRow - overscan));
  const lastRow = Math.max(firstRow + 1, Math.min(rowCount, lastVisibleRow + overscan));

  const start = Math.min(total, firstRow * columns);
  const end = Math.min(total, lastRow * columns);

  // padding 用「行数 × 行高」而不是「条目数 × 高度」，因为网格里一行是 columns 个条目。
  const topPadding = firstRow * itemHeight;
  // `itemHeight` 已经把行间距算进去了，而最后一行下面没有间距。整段占位高度
  // 因此比真实内容多出一个 gap，滚到底部时会多出一小截空白——减掉它。
  const rowGap = Number.isFinite(input.rowGap) ? Math.max(0, input.rowGap ?? 0) : 0;
  const bottomPadding =
    lastRow >= rowCount ? 0 : Math.max(0, (rowCount - lastRow) * itemHeight - rowGap);

  return { start, end, topPadding, bottomPadding };
}

/**
 * 由容器宽度、列数和间距估算单行高度。
 *
 * 卡片结构固定：封面 3:4，下面标题 + 开发商 + 标签区约 110px（两行标题、
 * 一行元信息、一行标签）。列宽变化时封面高度跟着变，所以列数或容器宽度
 * 一变就要重算，否则 padding 会和真实布局错位得越来越远。
 */
export function estimateGridRowHeight(input: {
  containerWidth: number;
  columns: number;
  gap?: number;
  textBlockHeight?: number;
}): number {
  const gap = input.gap ?? 12;
  const columns = Math.max(1, Math.floor(input.columns || 1));
  const width = Math.max(0, input.containerWidth || 0);
  const textBlockHeight = input.textBlockHeight ?? 110;
  const cardWidth = columns > 1 ? Math.max(1, (width - gap * (columns - 1)) / columns) : width || 180;
  // 3:4 封面 + 文字区 + 行间距。
  return Math.round((cardWidth * 4) / 3) + textBlockHeight + gap;
}

/** 列表模式的固定行高（`GameRow` 是单行表格行，高度稳定）。 */
export const LIST_ROW_HEIGHT = 64;

/**
 * D2：列表模式三档密度对应的行高估算。
 *
 * 宽栏（标准）所有字段摊成独立列，单行 `LIST_ROW_HEIGHT`；中等与窄栏把开发商、
 * 评分、时长等折进标题下方的次要信息行，行高相应增加。这里只用于虚拟窗口的
 * 占位估算，真实高度仍由 `GameRow` 的布局决定。
 */
export const LIST_ROW_HEIGHTS: Record<'narrow' | 'medium' | 'wide', number> = {
  narrow: 76,
  medium: 76,
  wide: LIST_ROW_HEIGHT,
};

export function listRowHeight(density: 'narrow' | 'medium' | 'wide'): number {
  return LIST_ROW_HEIGHTS[density] ?? LIST_ROW_HEIGHT;
}
