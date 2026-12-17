/**
 * D3：搜索命中标签与当前激活筛选标签的高亮集合。
 *
 * 抽成纯函数以便 `node --test` 直接覆盖：命中规则与库搜索保持一致——
 * 先做本地化名称的子串匹配（不区分大小写），拉丁输入再走拼音索引。
 */
import { matchesPinyinSearch, needsSearchIndex } from '../../lib/pinyin-search.ts';

export interface HighlightTagInput {
  /** 当前激活的筛选标签（点选芯片得到的）。 */
  activeTagIds: readonly number[];
  /** 当前界面语言下的标签（id + 本地化名称）。 */
  tags: ReadonlyArray<{ id: number; name: string }>;
  /** 搜索关键词；空串表示只高亮激活标签。 */
  needle: string;
}

/**
 * 返回需要前置/高亮的标签 id：激活的标签在前（保持点选顺序），
 * 随后是名称命中当前关键词的标签（按传入顺序去重）。
 */
export function highlightedTagIds({ activeTagIds, tags, needle }: HighlightTagInput): number[] {
  const result: number[] = [];
  const seen = new Set<number>();
  for (const id of activeTagIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  const lowered = needle.trim().toLowerCase();
  if (!lowered) return result;
  const indexed = needsSearchIndex(lowered);
  for (const tag of tags) {
    if (seen.has(tag.id)) continue;
    const name = tag.name.trim();
    if (!name) continue;
    const hit = name.toLowerCase().includes(lowered) || (indexed && matchesPinyinSearch(name, lowered));
    if (!hit) continue;
    seen.add(tag.id);
    result.push(tag.id);
  }
  return result;
}
