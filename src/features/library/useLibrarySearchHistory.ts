import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { pinyinReadyVersion, subscribePinyinReady } from '@/lib/pinyin-search';
import { useAppStore } from '@/store/app';
import type { LibraryFilters } from './preferences';
import { buildSuggestions } from '@/features/search/suggestions';
import { clearHistory, forgetHistory, loadHistory, recordHistory } from '@/features/search/history';

interface SearchInputs {
  search: string;
  societyFolders: readonly { name: string }[];
  tagById: ReadonlyMap<number, { name: string }>;
  animateResults: (change: () => void) => void;
  setLibraryFilters: (filters: LibraryFilters) => void;
}

export function useLibrarySearchHistory({
  search, societyFolders, tagById, animateResults, setLibraryFilters,
}: SearchInputs) {
  /**
   * 搜索历史与联想。
   *
   * 历史存在设置表里（跟着配置一起导出/迁移），所以它是异步读的：首帧先用空
   * 数组，读完再补上，下拉最多晚一帧出现，不影响搜索本身。联想完全是纯函数
   * 现算——开发商和标签本来就在手上，没必要为它再存一份索引。
   */
  const [searchHistory, setSearchHistory] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    void loadHistory().then((list) => { if (alive) setSearchHistory(list); });
    return () => { alive = false; };
  }, []);
  /**
   * 联想的开发商来源必须是**整个库**的厂商，不能是 `developerNames`——那个变量
   * 装的是「当前筛选选中的开发商」（`filters.developer`），没选筛选时是空数组，
   * 于是打字永远只有标签和历史的建议，厂商一条也出不来。这里直接用
   * `societyFolders`，它才是 `groupBySociety(games)` 的全量分组。
   */
  const pinyinReady = useSyncExternalStore(subscribePinyinReady, pinyinReadyVersion, () => 0);
  const searchSuggestions = useMemo(() => {
    void pinyinReady;
    return buildSuggestions(
      {
        developers: societyFolders.map(folder => folder.name),
        tagNames: [...tagById.values()].map(tag => tag.name),
      },
      search,
    );
  }, [societyFolders, search, tagById, pinyinReady]);
  const pickSuggestion = useCallback((value: string) => {
    // 直接读 store 而不是复用 `setSearch`：后者是每次渲染新建的闭包，列进
    // 依赖会让这个回调跟着每次渲染失效，下拉的键盘处理也就跟着重建。
    const current = useAppStore.getState().library.filters;
    animateResults(() => setLibraryFilters({ ...current, search: value }));
    void recordHistory(value).then(setSearchHistory);
  }, [animateResults, setLibraryFilters]);
  const submitSearch = useCallback((value: string) => {
    if (!value.trim()) return;
    void recordHistory(value).then(setSearchHistory);
  }, []);
  const forgetSearchHistory = useCallback((value: string) => {
    void forgetHistory(value).then(setSearchHistory);
  }, []);
  const clearSearchHistory = useCallback(() => {
    void clearHistory().then(setSearchHistory);
  }, []);
  return {
    searchHistory, searchSuggestions, pickSuggestion, submitSearch, forgetSearchHistory, clearSearchHistory,
  };
}
