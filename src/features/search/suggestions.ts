/**
 * 搜索联想的数据层（纯函数，不碰 React）。
 *
 * 为什么单独拆出来：建议列表要跟着输入实时重算，
 * 把它写成纯函数才能脱离 DOM 直接测，也方便将来换数据源。
 */
import { matchesPinyinSearch, needsSearchIndex } from '@/lib/pinyin-search';
import { suggestionHint } from './suggestion-hint';

export type SearchSuggestionKind = 'developer' | 'tag';

export interface SearchSuggestion {
  /** 点选后写进搜索框的文本。 */
  value: string;
  kind: SearchSuggestionKind;
  /**
   * 下拉右侧的灰色说明，让用户知道这条是从开发商还是标签里来的。
   *
   * 可选：旧调用方仍会拿到生成时的当前语言文本；下拉组件优先按 kind
   * 在渲染期现取（见 suggestionHint），切换语言后立即更新。
   */
  hint?: string;
}

export interface SuggestionSources {
  developers: readonly string[];
  tagNames: readonly string[];
}

/** 每组最多 5 条：两组加起来 10 条，下拉刚好一屏不滚动。 */
export const SUGGESTION_GROUP_LIMIT = 5;

function collect(candidates: readonly string[], query: string, kind: SearchSuggestionKind, limit: number): SearchSuggestion[] {
  const lowered = query.trim().toLowerCase();
  const indexed = needsSearchIndex(lowered);
  const seen = new Set<string>();
  const exact: SearchSuggestion[] = [];
  const prefix: SearchSuggestion[] = [];
  const contains: SearchSuggestion[] = [];
  for (const raw of candidates) {
    const value = raw.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    const startsWith = key.startsWith(lowered);
    const hit = startsWith || key.includes(lowered) || (indexed && matchesPinyinSearch(value, lowered));
    if (!hit) continue;
    seen.add(key);
    const row: SearchSuggestion = { value, kind, hint: suggestionHint(kind) };
    // 前缀命中排在最前：打 `asa` 时想找的是 `ASa Project`，不是某个恰好含
    // `asa` 的英文长标签。完全相等再往前一档。
    if (key === lowered) exact.push(row);
    else if (startsWith) prefix.push(row);
    else contains.push(row);
  }
  return [...exact, ...prefix, ...contains].slice(0, limit);
}

/**
 * 生成建议：开发商在前（命中面更宽，通常就是用户想要的），标签在后。
 * 空查询不给建议——刚点开输入框就弹一堆开发商没有意义，只显示历史。
 */
export function buildSuggestions(
  sources: SuggestionSources,
  query: string,
  limit: number = SUGGESTION_GROUP_LIMIT,
): SearchSuggestion[] {
  const needle = query.trim();
  if (!needle) return [];
  return [
    ...collect(sources.developers, needle, 'developer', limit),
    ...collect(sources.tagNames, needle, 'tag', limit),
  ];
}
