import { useTranslate, currentTranslate } from "@/lib/i18n";
/**
 * 搜索框下方的历史 / 联想下拉。
 *
 * 为什么把键盘逻辑做成 hook：真正的输入框长在 LibraryFilterBar 里，
 * 下拉组件只能拿到焦点之外的东西；把「开合 + 高亮项 + 方向键」抽成
 * useSearchSuggestions，输入框和面板才能共用同一份索引。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

import { GeometryIcon } from '@/components/ui/geometry-icon';
import { getGlassPortalTarget } from '@/components/ui/glass-theme';
import { cn } from '@/lib/utils';

import type { SearchSuggestion } from './suggestions';
import { suggestionHint } from './suggestion-hint';

/** 下拉里的一行：历史和建议共用同一种形状，方向键才能一条条走。 */
export interface SuggestionRow {
  /** 同时用作 DOM id 与 React key，必须是合法且稳定的字符串。 */
  id: string;
  value: string;
  kind: 'history' | 'developer' | 'tag';
  hint: string;
}

export interface SearchSuggestionsProps {
  open: boolean;
  rows: readonly SuggestionRow[];
  activeIndex: number;
  /** 供 aria-activedescendant 使用的 id 前缀，页面里多个搜索框也不冲突。 */
  idPrefix?: string;
  onActiveIndexChange: (index: number) => void;
  onPick: (value: string) => void;
  onForgetHistory?: (value: string) => void;
  onClearHistory?: () => void;
  /** A4：外部 pointerdown 时收起下拉（不传时使用最近打开的 useSearchSuggestions 控制器的 close）。 */
  onDismiss?: () => void;
}

export function suggestionDomId(idPrefix: string, index: number): string {
  return `${idPrefix}-option-${index}`;
}

/**
 * listbox 自身的 id。输入框的 `aria-controls` 必须指向真实存在的元素，
 * 面板关着时它不在 DOM 里，所以 id 规则要和输入框那侧共用一个函数。
 */
export function suggestionListboxId(idPrefix: string): string {
  return `${idPrefix}-listbox`;
}

/**
 * 把两组来源拼成一条扁平列表：历史在前（用户最可能想复用上次的搜索），
 * 建议在后。id 带上来源，避免开发商名和标签名相同时 key 撞车。
 */
export function buildRows(history: readonly string[], suggestions: readonly SearchSuggestion[], query: string, translate = currentTranslate): SuggestionRow[] {
  const needle = query.trim().toLowerCase();
  const historyRows: SuggestionRow[] = [];
  const seen = new Set<string>();
  for (const value of history) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    // 已经在打字了，就把明显不相关的历史收起来，只留能接上的。
    if (needle && !key.includes(needle)) continue;
    seen.add(key);
    historyRows.push({ id: `history:${key}`, value: trimmed, kind: 'history', hint: translate("searchSuggestions.history") });
  }
  const suggestionRows: SuggestionRow[] = [];
  for (const suggestion of suggestions) {
    const key = suggestion.value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    suggestionRows.push({
      id: `${suggestion.kind}:${key}`,
      value: suggestion.value,
      kind: suggestion.kind,
      // D3：说明文字在渲染期按当前语言现取，切换语言后无需重算联想。
      hint: suggestionHint(suggestion.kind, translate),
    });
  }
  return [...historyRows, ...suggestionRows];
}

export interface SearchSuggestionController {
  open: boolean;
  activeIndex: number;
  rows: SuggestionRow[];
  setOpen: (open: boolean) => void;
  setActiveIndex: (index: number) => void;
  /** 输入框 onKeyDown 直接挂这个；返回 true 表示事件已被下拉消费。 */
  handleKeyDown: (event: KeyboardEvent<HTMLInputElement>) => boolean;
  /** 选中某一行后收起面板。 */
  pick: (value: string) => void;
  close: () => void;
}

/**
 * 输入框与下拉共用的状态机。`suggestions` 为空时依然会开面板——
 * 只看历史也是有效场景（用户想复用上次的搜索词）。
 */
export function useSearchSuggestions(
  query: string,
  history: readonly string[],
  suggestions: readonly SearchSuggestion[],
  onPick: (value: string) => void,
): SearchSuggestionController {
  const [open, setOpenState] = useState(false);
  const [activeIndex, setActiveIndexState] = useState(-1);
  /**
   * 用户刚按 Esc 收起的标记。
   *
   * 搜索历史是异步读回来的：按 Esc 收起面板的那一刻 `rows` 可能还是旧值，等
   * 设置读回来 `rows.length` 一变，下面那条「能匹配就展开」的 effect 又会把面板
   * 弹回来——用户按了 Esc 却看见面板重新出现。所以收起时置位，下一次搜索词变化
   * 才清掉。
   */
  const dismissed = useRef(false);

  const t = useTranslate();
  const rows = useMemo(() => buildRows(history, suggestions, query, t), [history, suggestions, query, t]);

  const close = useCallback(() => {
    dismissed.current = true;
    setOpenState(false);
    setActiveIndexState(-1);
  }, []);

  const setOpen = useCallback((next: boolean) => {
    if (next) dismissed.current = false;
    else dismissed.current = true;
    setOpenState(next);
    if (!next) setActiveIndexState(-1);
  }, []);

  const setActiveIndex = useCallback((index: number) => {
    setActiveIndexState(index);
  }, []);

  const pick = useCallback(
    (value: string) => {
      onPick(value);
      close();
    },
    [close, onPick],
  );

  /**
   * 行内容变了就把高亮收回。
   *
   * 依赖不能只是 `rows.length`：输入 `asa` → `asax` 时行数可能不变（都是 5 条
   * 建议），但第 3 条已经不是原来那家开发商，高亮会停在一条用户没选过的条目上，
   * 直接回车就会打开错的东西。用 id 串做键，内容变了一定重新算。
   */
  const rowKey = rows.map((row) => row.id).join('\u0000');
  useEffect(() => {
    setActiveIndexState(-1);
  }, [rowKey]);

  /**
   * 打字时也要开面板。
   *
   * 输入框只在 `onFocus` 里开面板，而用户「先点输入框、再输入」时那一次聚焦
   * 发生在搜索词还是空的时候——那时历史和建议都还没有，面板不会开，之后输
   * 入再多也弹不出来，等于联想功能只在「切走再点回来」时才生效。这里补一条：
   * 只要当前输入能匹配出内容就自动展开。
   *
   * 「用户刚按 Esc 收起」和「用户又改了词」这两件事必须分开判断，所以清标记
   * 和开面板写进同一个 effect：分成两个 effect 时，先跑的那个读到的是上一轮
   * 的 `dismissed`（还是 true），它直接 return，而后面那个只清标记不开面板，
   * 于是 Esc 之后再输入一个字面板就再也不出来了。
   */
  const lastQuery = useRef(query);
  useEffect(() => {
    if (lastQuery.current !== query) {
      lastQuery.current = query;
      dismissed.current = false;
    }
    if (dismissed.current) return;
    if (query.trim() && rows.length > 0) setOpenState(true);
  }, [query, rows.length]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>): boolean => {
      if (event.key === 'Escape') {
        if (!open) return false;
        event.preventDefault();
        close();
        return true;
      }
      if (!open || rows.length === 0) return false;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndexState((current) => (current + 1) % rows.length);
        return true;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndexState((current) => (current <= 0 ? rows.length - 1 : current - 1));
        return true;
      }
      if (event.key === 'Enter' && activeIndex >= 0 && activeIndex < rows.length) {
        event.preventDefault();
        pick(rows[activeIndex].value);
        return true;
      }
      return false;
    },
    [activeIndex, close, open, pick, rows],
  );

  // 订阅下拉的 Portal 通过这里在外部 pointerdown 时调用最近的控制器收起面板。
  useEffect(() => {
    if (!open) return;
    activeSuggestionCloser = close;
    return () => {
      if (activeSuggestionCloser === close) activeSuggestionCloser = null;
    };
  }, [open, close]);

  return { open, activeIndex, rows, setOpen, setActiveIndex, handleKeyDown, pick, close };
}

const SEARCH_PORTAL_GAP = 4;
const SEARCH_VIEWPORT_MARGIN = 8;
/** 当前打开的下拉控制器（供 Portal 下拉在外部点击 / Escape 时收起输入框状态）。 */
let activeSuggestionCloser: (() => void) | null = null;

/** 计算 Portal 下拉的固定定位矩形（与输入框容器同宽；底部不足时向上翻转）。 */
export function computeSuggestionPortalRect(
  anchor: { left: number; right: number; bottom: number; top: number; width: number },
  contentHeight: number,
  viewport: { width: number; height: number },
): { left: number; top: number; width: number; maxHeight: number; placement: 'below' | 'above' } {
  const margin = SEARCH_VIEWPORT_MARGIN;
  const width = Math.max(180, Math.min(anchor.width, viewport.width - margin * 2));
  let left = anchor.left;
  if (left + width > viewport.width - margin) left = viewport.width - margin - width;
  if (left < margin) left = margin;
  const spaceBelow = viewport.height - anchor.bottom - SEARCH_PORTAL_GAP - margin;
  const spaceAbove = anchor.top - SEARCH_PORTAL_GAP - margin;
  const placeAbove = spaceBelow < Math.min(contentHeight, 220) && spaceAbove > spaceBelow;
  const available = Math.max(96, placeAbove ? spaceAbove : spaceBelow);
  const maxHeight = Math.min(288, available);
  const height = Math.min(contentHeight, maxHeight);
  const top = placeAbove
    ? Math.max(margin, anchor.top - SEARCH_PORTAL_GAP - height)
    : Math.min(anchor.bottom + SEARCH_PORTAL_GAP, Math.max(margin, viewport.height - margin - height));
  return { left: Math.round(left), top: Math.round(top), width: Math.round(width), maxHeight: Math.round(maxHeight), placement: placeAbove ? 'above' : 'below' };
}

export function SearchSuggestions({
  open,
  rows,
  activeIndex,
  idPrefix = 'library-search',
  onActiveIndexChange,
  onPick,
  onForgetHistory,
  onClearHistory,
  onDismiss,
}: SearchSuggestionsProps) {
  const t = useTranslate();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<{ left: number; top: number; width: number; maxHeight: number; placement: 'below' | 'above' } | null>(null);

  // A4：Portal 到 document.body。锚点是输入框容器内与本组件相邻的零宽占位 span，
  // 通过它拿到输入框容器的左/右/下边界；输入框失去焦点不是关闭条件（点击下拉
  // 内部以 mousedown preventDefault 保持焦点），只监听外部 pointerdown。
  const reposition = useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const container = anchor.parentElement;
    if (!container) return;
    const box = container.getBoundingClientRect();
    const list = listRef.current;
    const contentHeight = list ? Math.min(list.scrollHeight, 288) : Math.min(rows.length * 36 + 12, 288);
    setRect(computeSuggestionPortalRect(
      { left: box.left, right: box.right, bottom: box.bottom, top: box.top, width: box.width },
      contentHeight,
      { width: window.innerWidth, height: window.innerHeight },
    ));
  }, [rows.length]);

  useLayoutEffect(() => {
    if (!open || rows.length === 0) return;
    reposition();
  }, [open, rows.length, reposition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (listRef.current?.contains(target)) return;
      const anchor = anchorRef.current;
      const container = anchor?.parentElement;
      if (container?.contains(target)) return;
      // 点到输入框容器之外：收起联想下拉，但不抢输入框焦点（原生 blur 已会关）。
      const closer = onDismiss ?? activeSuggestionCloser;
      closer?.();
    };
    const onViewportChange = () => reposition();
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open, onDismiss, reposition]);

  const isVisible = open && rows.length > 0;
  useEffect(() => {
    if (!isVisible) return;
    activeSuggestionCloser = onDismiss ?? activeSuggestionCloser;
    return () => {
      if (onDismiss && activeSuggestionCloser === onDismiss) activeSuggestionCloser = null;
    };
  }, [isVisible, onDismiss]);

  useEffect(() => {
    const list = listRef.current;
    const option = list?.querySelector('[aria-selected="true"]');
    if (!list || !option) return;
    const bounds = list.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    if (activeIndex === 0) list.scrollTop = 0;
    else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom + 4;
    else if (row.top < bounds.top) list.scrollTop += row.top - bounds.top - 4;
  }, [activeIndex, open, rows.length]);

  if (!isVisible) return <span ref={anchorRef} hidden aria-hidden="true" data-search-suggestions-anchor="" />;
  const portalTarget = typeof document !== 'undefined' ? getGlassPortalTarget() : null;
  if (!portalTarget) return <span ref={anchorRef} hidden aria-hidden="true" data-search-suggestions-anchor="" />;
  const hasHistory = rows.some((row) => row.kind === 'history');
  const style: CSSProperties = rect
    ? { position: 'fixed', left: rect.left, top: rect.top, width: rect.width, maxHeight: rect.maxHeight, zIndex: 80 }
    : { position: 'fixed', left: 0, top: 0, width: 0, maxHeight: '288px', zIndex: 80, visibility: 'hidden' };
  return (
    <>
      <span ref={anchorRef} hidden aria-hidden="true" data-search-suggestions-anchor="" />
      {createPortal(
        <div
          ref={listRef}
          id={suggestionListboxId(idPrefix)}
          role="listbox"
          aria-label={t("searchSuggestions.searchSuggestions")}
          data-search-suggestions-portal=""
          data-placement={rect?.placement ?? 'below'}
          style={style}
          className={cn(
            'lg-popover max-h-72 overflow-y-auto overscroll-contain rounded-xl border border-border p-1.5 text-card-foreground shadow-xl animate-fade-in',
          )}
        >
          {hasHistory ? (
            <div className="flex items-center justify-between px-2 py-1 text-[11px] text-muted-foreground">
              <span>{t("searchSuggestions.searchHistory")}</span>
              {onClearHistory ? (
                // mousedown 会先让输入框失焦，所以这里用 onMouseDown + preventDefault 兜住。
                <button
                  type="button"
                  className="rounded-md px-2 py-1 hover:bg-destructive/10 hover:text-destructive"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={onClearHistory}
                >{t("searchSuggestions.clear")} </button>
              ) : null}
            </div>
          ) : null}
          {rows.map((row, index) => (
            <div key={row.id} className="flex items-center gap-1">
              <button
                type="button"
                id={suggestionDomId(idPrefix, index)}
                role="option"
                aria-selected={index === activeIndex}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPick(row.value)}
                onMouseMove={() => onActiveIndexChange(index)}
                className={cn(
                  'flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors duration-120',
                  index === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                )}
              >
                <GeometryIcon name={row.kind === 'history' ? 'clock' : row.kind === 'tag' ? 'tags' : 'search'} className="size-4 shrink-0 text-muted-foreground" />
                <span title={row.value} className="truncate">{row.value}</span>
                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{row.hint}</span>
              </button>
              {row.kind === 'history' && onForgetHistory ? (
                <button
                  type="button"
                  aria-label={t("searchSuggestions.removeFromHistory", { count: row.value })}
                  title={t("searchSuggestions.removeThisHistoryEntry")}
                  className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onForgetHistory(row.value)}
                >
                  <GeometryIcon name="close" className="size-4" />
                </button>
              ) : null}
            </div>
          ))}
        </div>,
        portalTarget,
      )}
    </>
  );
}
