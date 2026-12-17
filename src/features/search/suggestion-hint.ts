/**
 * 搜索联想的本地化文案。
 *
 * 联想项本身只带 `kind`（数据来源）；下拉右侧的灰色说明在渲染期按当前语言
 * 现取，而不是在生成联想时冻结成中文——这样切换语言后，已经算好的联想列表
 * 也会立刻显示新语言。
 */
import { currentTranslate } from '../../lib/i18n-runtime.ts';
import type { SearchSuggestionKind } from './suggestions.ts';

const HINT_KEYS: Record<SearchSuggestionKind, string> = {
  developer: 'searchSuggestions.developerHint',
  tag: 'searchSuggestions.tagHint',
};

/** 当前语言下的来源说明（「开发商」/「标签」）。 */
export function suggestionHint(kind: SearchSuggestionKind, translate: (key: string) => string = currentTranslate): string {
  return translate(HINT_KEYS[kind]);
}
