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
 *
 * 布局分三层，按「常用的先露出来」排序：
 *   1. 主行：搜索框、筛选（带已启用项数）、排序、网格／列表；
 *   2. 条件条：已启用的每个条件一枚可单独移除的 chip，标签匹配方式只在这里出现；
 *   3. 折叠面板：安装状态 / 状态 / 开发商 / 标签 / 仅收藏，以及「常用筛选」的
 *      应用、保存与管理。面板默认收起，所以打开库页不会先看到一整行空表单。
 */
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LabeledSelect, Select } from '@/components/ui/select';
import { MultiSelect } from '@/components/ui/multi-select';
import { cn } from '@/lib/utils';

import { SearchSuggestions, suggestionDomId, suggestionListboxId, useSearchSuggestions } from '@/features/search/SearchSuggestions';
import type { SearchSuggestion } from '@/features/search/suggestions';

import type { FilterPreset, LibraryFilters, SortDirection, SortKey, ViewMode } from './preferences';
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
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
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

const INSTALLATION_LABELS: Record<LibraryFilters['installation'], string> = {
  all: '全部安装状态',
  installed: '已安装',
  archived: '已卸载 / 已归档',
};

/** 条件 chip 的统一样式：可点 × 移除，键盘可达。 */
const CHIP_CLASS =
  'inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5';

/** 键盘快捷键（`/` 与 `Shift+F`）需要能直接把焦点送进搜索框、开关筛选面板。 */
export interface LibraryFilterBarHandle {
  focusSearch: () => void;
  togglePanel: () => void;
}

export const LibraryFilterBar = forwardRef<LibraryFilterBarHandle, LibraryFilterBarProps>(function LibraryFilterBar({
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
  viewMode,
  onViewModeChange,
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
}: LibraryFilterBarProps, ref) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const panelId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);


  const handlePick = useCallback(
    (value: string) => {
      onSearchChange(value);
      onPickSuggestion?.(value);
    },
    [onPickSuggestion, onSearchChange],
  );

  const dropdown = useSearchSuggestions(search, history, suggestions, handlePick);
  const hasDropdownData = history.length > 0 || suggestions.length > 0;

  // 面板展开时把焦点送进去，Esc 收回按钮上——否则键盘用户按下「筛选」后
  // 还得自己 Tab 一大圈才知道面板开了。
  useEffect(() => {
    if (!panelOpen) return;
    const first = panelRef.current?.querySelector<HTMLElement>(
      'select, input, button, [tabindex]:not([tabindex="-1"])',
    );
    first?.focus();
  }, [panelOpen]);

  const closePanel = () => {
    setPanelOpen(false);
    toggleRef.current?.focus();
  };

  /**
   * 工具栏的键盘入口。
   *
   * `/` 聚焦搜索、`Shift+F` 开关筛选面板都由页面的快捷键处理器派发到这里。
   * 面板的开合状态本来就归这个组件管，页面复制一份状态只会两边走散。
   */
  useImperativeHandle(
    ref,
    () => ({
      focusSearch: () => {
        const input = searchRef.current;
        if (!input) return;
        input.focus();
        input.select();
        if (hasDropdownData) dropdown.setOpen(true);
      },
      togglePanel: () => {
        if (panelOpen) {
          setPanelOpen(false);
          toggleRef.current?.focus();
        } else {
          setPanelOpen(true);
        }
      },
    }),
    [panelOpen, hasDropdownData, dropdown],
  );

  /** 已启用条件的条数：筛选按钮上的数字，用户据此判断有没有漏掉的条件。 */
  const activeCount =
    (installation !== 'all' ? 1 : 0) +
    statuses.length +
    developerNames.length +
    activeTagIds.length +
    (favoriteOnly ? 1 : 0);

  const statusLabel = (value: string) =>
    STATUS_OPTIONS.find((option) => option.value === value)?.label ?? value;

  return (
    <div className="flex flex-col gap-2">
      {/* 主行 ---------------------------------------------------------- */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex min-w-44 flex-1 flex-col">
          <span className="sr-only">搜索</span>
          <div className="relative">
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <Input
              ref={searchRef}
              value={search}
              className="pl-9 pr-8"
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
              placeholder="搜索标题 / 原名 / 开发商 / 标签 / 笔记"
              title="随时按 / 回到这里"
              aria-label="搜索游戏"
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
            {search.length > 0 ? (
              <button
                type="button"
                aria-label="清空搜索"
                title="清空搜索"
                onClick={() => {
                  onSearchChange('');
                  searchRef.current?.focus();
                }}
                className="absolute right-2 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-full text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                ×
              </button>
            ) : (
              <kbd
                aria-hidden="true"
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-sans text-[10px] leading-none text-muted-foreground"
              >
                /
              </kbd>
            )}
          </div>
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

        <Button
          ref={toggleRef}
          variant={panelOpen || activeCount > 0 ? 'secondary' : 'outline'}
          aria-expanded={panelOpen}
          aria-controls={panelId}
          onClick={() => (panelOpen ? closePanel() : setPanelOpen(true))}
          title="展开筛选条件"
        >
          筛选
          {activeCount > 0 ? (
            <span className="rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground">
              {activeCount}
            </span>
          ) : null}
        </Button>

        <Select
          aria-label="排序"
          className="w-32 shrink-0"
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
            title={sortDirection === 'asc' ? '当前升序，点击改为降序' : '当前降序，点击改为升序'}
          >
            {sortDirection === 'asc' ? '升序 ↑' : '降序 ↓'}
          </Button>
        )}

        <div role="group" aria-label="游戏库视图" className="inline-grid shrink-0 grid-cols-2 rounded-md bg-muted p-1">
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none col-start-1 row-start-1 rounded bg-background shadow-sm motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-smooth',
              viewMode === 'list' && 'translate-x-full',
            )}
          />
          {(['grid', 'list'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onViewModeChange(mode)}
              aria-pressed={viewMode === mode}
              className={cn(
                'relative row-start-1 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded px-3 py-1 text-xs font-medium motion-safe:transition-colors',
                mode === 'grid' ? 'col-start-1' : 'col-start-2',
                viewMode === mode ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {mode === 'grid' ? (
                <svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={1.5}>
                  <rect x="2" y="2" width="5" height="5" rx="1" />
                  <rect x="9" y="2" width="5" height="5" rx="1" />
                  <rect x="2" y="9" width="5" height="5" rx="1" />
                  <rect x="9" y="9" width="5" height="5" rx="1" />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
                  <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
                </svg>
              )}
              {mode === 'grid' ? '网格' : '列表'}
            </button>
          ))}
        </div>
      </div>

      {/* 条件条 -------------------------------------------------------- */}
      {activeCount > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="已启用的筛选条件">
          {installation !== 'all' ? (
            <ConditionChip
              label={INSTALLATION_LABELS[installation]}
              onRemove={() => onInstallationChange('all')}
            />
          ) : null}
          {statuses.map((value) => (
            <ConditionChip
              key={value}
              label={statusLabel(value)}
              onRemove={() => onStatusesChange(statuses.filter((item) => item !== value))}
            />
          ))}
          {developerNames.map((value) => (
            <ConditionChip
              key={value}
              label={value}
              onRemove={() => onDevelopersChange(developerNames.filter((item) => item !== value))}
            />
          ))}
          {activeTagIds.length > 0 ? (
            <button
              type="button"
              onClick={() => onTagModeChange(tagMode === 'all' ? 'any' : 'all')}
              title="切换标签匹配方式"
              className="rounded-full border border-border px-2 py-0.5 text-muted-foreground underline-offset-2 hover:border-primary/40 hover:text-primary hover:underline"
            >
              {tagMode === 'all' ? '同时包含' : '任一标签'}
            </button>
          ) : null}
          {activeTagIds.map((tagId) => {
            const name = tagName(tagId);
            return <ConditionChip key={tagId} label={name} onRemove={() => onToggleTag(tagId)} />;
          })}
          {favoriteOnly ? (
            <ConditionChip label="仅收藏" onRemove={() => onFavoriteOnlyChange(false)} />
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={onResetFilters}
            title="清除全部筛选条件"
          >
            清除全部
          </Button>
        </div>
      ) : null}

      {/* 折叠面板 ------------------------------------------------------ */}
      {panelOpen ? (
      <div
        id={panelId}
        ref={panelRef}
        aria-label="筛选条件"
        className="flex flex-col gap-3 rounded-xl border border-border/80 bg-card/90 p-4 shadow-sm"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            closePanel();
          }
        }}
      >
        <div className="flex flex-wrap items-end gap-2">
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

        {/* 常用筛选：应用、保存当前、管理已有。常驻的表单收在这里，
            不再占掉工具栏一整行。 --------------------------------- */}
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">常用筛选</span>
            <Input
              className="w-40"
              aria-label="筛选名称"
              placeholder="给当前筛选起个名字"
              maxLength={40}
              value={presetName}
              onChange={(event) => setPresetName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || !presetName.trim()) return;
                onSavePreset(presetName);
                setPresetName('');
              }}
            />
            <Button
              variant="outline"
              disabled={!presetName.trim()}
              onClick={() => {
                onSavePreset(presetName);
                setPresetName('');
              }}
            >
              保存当前筛选
            </Button>
          </div>
          {presets.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {presets.map((preset) => (
                <span
                  key={preset.name}
                  className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs"
                >
                  <button
                    type="button"
                    className="hover:text-primary"
                    title="应用这个常用筛选"
                    onClick={() => onApplyPreset(preset.filters)}
                  >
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
          ) : (
            <p className="text-xs text-muted-foreground">还没有常用筛选。调好条件后在上面命名保存。</p>
          )}
        </div>
      </div>
      ) : null}
    </div>
  );
});

function ConditionChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className={CHIP_CLASS}>
      <span className="max-w-40 truncate" title={label}>
        {label}
      </span>
      <button
        type="button"
        aria-label={`移除条件 ${label}`}
        onClick={onRemove}
        className="text-muted-foreground hover:text-destructive"
      >
        ×
      </button>
    </span>
  );
}
