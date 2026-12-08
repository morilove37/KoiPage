/**
 * 库页筛选工具栏。
 *
 * 本组件是纯展示层：不发 IPC、不读 settings。搜索历史与联想的「数据」
 * 全部由调用方（LibraryPage）通过下面几个 props 注入：
 *
 *   history?: string[]                        —— 搜索历史，最新的排最前；下拉里显示在「历史」组
 *   suggestions?: SearchSuggestion[]          —— 联想条目（开发商 / 标签），由调用方算好
 *   onPickSuggestion?: (value: string) => void —— 点选或回车确认某条历史 / 联想时回调，
 *                                                调用方应把它写进搜索词并记入历史
 *   onSubmitSearch?: (value: string) => void  —— 用户在搜索框里按回车且未选中下拉项时回调，
 *                                                用来把当前关键词记入历史
 *   onForgetHistory?: (value: string) => void —— 删除单条历史
 *   onClearHistory?: () => void               —— 清空历史
 *
 * 上面五个全部可选：不传就退化成原来的裸输入框，不会报错。
 */
import { useCallback, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LabeledSelect } from '@/components/ui/select';
import { MultiSelect } from '@/components/ui/multi-select';

import { SearchSuggestions, suggestionDomId, suggestionListboxId, useSearchSuggestions } from '@/features/search/SearchSuggestions';
import type { SearchSuggestion } from '@/features/search/suggestions';

import type { FilterPreset, LibraryFilters, SortDirection, SortKey } from './preferences';
import type { TagMatchMode } from './tag-filter';
import { SORT_OPTIONS, STATUS_OPTIONS } from './library-sort';

export interface LibraryFilterBarProps {
  folderPage: boolean;
  /** A status folder locks the status filter to its single value. */
  lockedStatus: string | null;
  search: string;
  installation: LibraryFilters['installation'];
  statuses: string[];
  developerNames: string[];
  developerOptions: ReadonlyArray<{ value: string; label: string }>;
  activeTagIds: number[];
  tagMode: TagMatchMode;
  tagOptions: ReadonlyArray<{ value: string; label: string; hint: string }>;
  tagName: (tagId: number) => string;
  sortKey: SortKey;
  sortDirection: SortDirection;
  favoriteOnly: boolean;
  hasFilters: boolean;
  manualSaving: boolean;
  presets: ReadonlyArray<FilterPreset>;
  onSearchChange: (value: string) => void;
  onInstallationChange: (value: LibraryFilters['installation']) => void;
  onStatusesChange: (values: string[]) => void;
  onDevelopersChange: (values: string[]) => void;
  onActiveTagIdsChange: (value: number[] | ((current: number[]) => number[])) => void;
  onTagModeChange: (mode: TagMatchMode) => void;
  onToggleTag: (tagId: number) => void;
  onSortChange: (key: SortKey, direction?: SortDirection) => void;
  onResetManualOrder: () => void;
  onFavoriteOnlyChange: (value: boolean | ((current: boolean) => boolean)) => void;
  onResetFilters: () => void;
  onSavePreset: (name: string) => void;
  onDeletePreset: (name: string) => void;
  onApplyPreset: (filters: LibraryFilters) => void;
  /** 搜索历史（最新在前），不传则下拉只显示建议组。 */
  history?: string[];
  /** 联想条目，由调用方用 buildSuggestions() 算好。 */
  suggestions?: SearchSuggestion[];
  onPickSuggestion?: (value: string) => void;
  onSubmitSearch?: (value: string) => void;
  onForgetHistory?: (value: string) => void;
  onClearHistory?: () => void;
}

/** 空数组常量：默认值必须是稳定引用，否则每次渲染都会重算联想。 */
const EMPTY_HISTORY: string[] = [];
const EMPTY_SUGGESTIONS: SearchSuggestion[] = [];

/** 搜索框与其下拉共用的 DOM id 前缀，输入框的 aria-* 要指向它。 */
const SEARCH_ID_PREFIX = 'library-search';

export function LibraryFilterBar({
  folderPage,
  lockedStatus,
  search,
  installation,
  statuses,
  developerNames,
  developerOptions,
  activeTagIds,
  tagMode,
  tagOptions,
  tagName,
  sortKey,
  sortDirection,
  favoriteOnly,
  hasFilters,
  manualSaving,
  presets,
  onSearchChange,
  onInstallationChange,
  onStatusesChange,
  onDevelopersChange,
  onActiveTagIdsChange,
  onTagModeChange,
  onToggleTag,
  onSortChange,
  onResetManualOrder,
  onFavoriteOnlyChange,
  onResetFilters,
  onSavePreset,
  onDeletePreset,
  onApplyPreset,
  history = EMPTY_HISTORY,
  suggestions = EMPTY_SUGGESTIONS,
  onPickSuggestion,
  onSubmitSearch,
  onForgetHistory,
  onClearHistory,
}: LibraryFilterBarProps) {
  const [presetName, setPresetName] = useState('');

  const handlePick = useCallback(
    (value: string) => {
      onSearchChange(value);
      onPickSuggestion?.(value);
    },
    [onPickSuggestion, onSearchChange],
  );

  const dropdown = useSearchSuggestions(search, history, suggestions, handlePick);
  const hasDropdownData = history.length > 0 || suggestions.length > 0;

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-card px-3 py-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="relative flex min-w-48 flex-1 flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">搜索</span>
          <Input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            onFocus={() => {
              if (hasDropdownData) dropdown.setOpen(true);
            }}
            onBlur={dropdown.close}
            onKeyDown={(event) => {
              if (dropdown.handleKeyDown(event)) return;
              // 没选中下拉项时回车 = 认可当前关键词，交给上层记入历史。
              if (event.key === 'Enter') onSubmitSearch?.(search);
            }}
            placeholder="标题 / 原名 / 开发商 / 标签 / 笔记"
            role="combobox"
            aria-expanded={dropdown.open && dropdown.rows.length > 0}
            aria-controls={
              // 面板在 `rows.length === 0` 时不渲染，`aria-controls` 就不能指向
              // 一个不存在的 id——屏幕阅读器会认为关联元素丢了。
              dropdown.open && dropdown.rows.length > 0 ? suggestionListboxId(SEARCH_ID_PREFIX) : undefined
            }
            aria-autocomplete="list"
            aria-activedescendant={
              dropdown.activeIndex >= 0 ? suggestionDomId(SEARCH_ID_PREFIX, dropdown.activeIndex) : undefined
            }
          />
          <SearchSuggestions
            open={dropdown.open}
            rows={dropdown.rows}
            activeIndex={dropdown.activeIndex}
            idPrefix={SEARCH_ID_PREFIX}
            onActiveIndexChange={dropdown.setActiveIndex}
            onPick={handlePick}
            onForgetHistory={onForgetHistory}
            onClearHistory={onClearHistory}
          />
        </div>

        <LabeledSelect
          label="安装状态"
          className="w-36 gap-1"
          value={installation}
          onValueChange={onInstallationChange}
          options={[
            { value: 'all', label: '全部安装状态' },
            { value: 'installed', label: '已安装' },
            { value: 'archived', label: '已卸载 / 已归档' },
          ]}
        />

        {/* 状态：文件夹的状态分栏已经锁定了单一状态，那里保留旧的单选；
            库页本体则用多选，允许一次勾选多个状态。 */}
        {folderPage && lockedStatus ? (
          <LabeledSelect
            label="状态"
            className="w-32 gap-1"
            value={lockedStatus}
            disabled
            onValueChange={(value) => onStatusesChange(value ? [value] : [])}
            options={[...STATUS_OPTIONS, ...(lockedStatus === 'waiting' ? [{ value: 'waiting', label: '待开始' }] : [])]}
          />
        ) : (
          <MultiSelect
            label="状态"
            className="w-32"
            allLabel="全部状态"
            values={statuses}
            onValuesChange={onStatusesChange}
            options={STATUS_OPTIONS.slice(1).map((option) => ({ value: option.value, label: option.label }))}
          />
        )}

        <MultiSelect
          label="开发商"
          className="w-40"
          allLabel="全部开发商"
          values={developerNames}
          onValuesChange={onDevelopersChange}
          options={developerOptions}
        />

        <MultiSelect
          label="标签"
          className="w-44"
          allLabel="全部标签"
          searchable
          values={activeTagIds.map(String)}
          onValuesChange={(next) => onActiveTagIdsChange(next.map(Number))}
          options={tagOptions}
        />

        <LabeledSelect
          label="排序"
          className="w-32 gap-1"
          value={sortKey}
          onValueChange={(next) => onSortChange(next)}
          options={SORT_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
        />

        {sortKey === 'manual' ? (
          <Button
            variant="outline"
            onClick={onResetManualOrder}
            disabled={manualSaving}
            title="清除所有手动位置，恢复按标题排序"
          >
            重置排序
          </Button>
        ) : (
          <Button
            variant="outline"
            onClick={() => onSortChange(sortKey, sortDirection === 'asc' ? 'desc' : 'asc')}
            title="切换升降序"
          >
            {sortDirection === 'asc' ? '升序 ↑' : '降序 ↓'}
          </Button>
        )}

        <Button
          variant={favoriteOnly ? 'default' : 'outline'}
          onClick={() => onFavoriteOnlyChange((current) => !current)}
          aria-pressed={favoriteOnly}
        >
          ★ 仅收藏
        </Button>

        {hasFilters ? (
          <Button variant="ghost" onClick={onResetFilters}>
            清除筛选
          </Button>
        ) : null}
      </div>

      {/* Active tag chips: the dropdown compresses to "已选 N 项", so this
          strip is the only place the selection is actually readable — and
          each chip is one click away from being removed. ----------------- */}
      {activeTagIds.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => onTagModeChange(tagMode === 'all' ? 'any' : 'all')}
            title="切换标签匹配方式"
            className="text-muted-foreground underline-offset-2 hover:text-primary hover:underline"
          >
            {tagMode === 'all' ? '同时包含' : '任一标签'}
          </button>
          {activeTagIds.map((tagId) => {
            const name = tagName(tagId);
            return (
              <span
                key={tagId}
                className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5"
              >
                {name}
                <button
                  type="button"
                  aria-label={`移除标签 ${name}`}
                  onClick={() => onToggleTag(tagId)}
                  className="text-muted-foreground hover:text-destructive"
                >
                  ×
                </button>
              </span>
            );
          })}
          <button
            type="button"
            onClick={() => onActiveTagIdsChange([])}
            className="text-muted-foreground underline-offset-2 hover:text-primary hover:underline"
          >
            清空
          </button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="w-36"
          aria-label="筛选名称"
          placeholder="常用筛选名称"
          maxLength={40}
          value={presetName}
          onChange={(event) => setPresetName(event.target.value)}
        />
        <Button
          variant="outline"
          disabled={!presetName.trim()}
          onClick={() => {
            onSavePreset(presetName);
            setPresetName('');
          }}
        >
          保存筛选
        </Button>
        {presets.map((preset) => (
          <span key={preset.name} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs">
            <button type="button" className="hover:text-primary" onClick={() => onApplyPreset(preset.filters)}>
              {preset.name}
            </button>
            <button
              type="button"
              className="text-muted-foreground hover:text-destructive"
              aria-label={`删除筛选 ${preset.name}`}
              onClick={() => onDeletePreset(preset.name)}
            >
              ×
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}
