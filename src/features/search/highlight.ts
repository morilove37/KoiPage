/**
 * 搜索结果高亮区间计算（纯函数）。
 *
 * 为什么不用正则 replace：把命中段包成 <mark> 需要保留原始大小写，
 * 而且重叠命中（如 "aa" 里搜 "aa" 与 "a"）必须合并，正则做不到。
 */

export type HighlightRange = [number, number];

/**
 * 返回所有命中区间 [start, end)，大小写不敏感，重叠或相邻的区间会合并。
 * needle 为空返回空数组——调用方据此直接渲染原文。
 */
export function highlightRanges(text: string, needle: string): HighlightRange[] {
  const query = needle.trim().toLowerCase();
  if (!text || !query) return [];
  const haystack = text.toLowerCase();
  /**
   * 小写化改变码点长度时退回大小写敏感匹配。
   *
   * 区间下标是拿 `haystack` 算的，却要用它去切 `text`——土耳其语 `İ`(U+0130)
   * 小写会变成两个码点 `i̇`，之后所有区间都错位一格，高亮会盖到错字上。这种
   * 字符在 galgame 标题里极少，但错位的表现（高亮显示在无关字符上）很难查，
   * 所以宁可少高亮几个大小写不同的命中。
   */
  const comparable = haystack.length === text.length;
  const source = comparable ? haystack : text;
  const target = comparable ? query : needle.trim();
  const ranges: HighlightRange[] = [];
  let from = 0;
  while (from <= source.length - target.length) {
    const at = source.indexOf(target, from);
    if (at < 0) break;
    const last = ranges[ranges.length - 1];
    if (last && at <= last[1]) {
      // 与前一段相交（或刚好接上）：并成一段，避免出现相邻两个 <mark>。
      last[1] = Math.max(last[1], at + target.length);
    } else {
      ranges.push([at, at + target.length]);
    }
    from = at + 1;
  }
  return ranges;
}

/** 把文本切成「普通段 / 命中段」，Highlighted 用它渲染。 */
export interface HighlightSegment {
  text: string;
  matched: boolean;
}

export function splitHighlight(text: string, needle: string): HighlightSegment[] {
  const ranges = highlightRanges(text, needle);
  if (ranges.length === 0) return [{ text, matched: false }];
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), matched: false });
    segments.push({ text: text.slice(start, end), matched: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), matched: false });
  return segments;
}
