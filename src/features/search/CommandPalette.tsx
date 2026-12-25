import { useTranslate } from "@/lib/i18n";
/**
 * Alt+K 命令面板：一个输入框搜遍全站（游戏 / 页面 / 动作）。
 *
 * 为什么自己挂 document 级 keydown：快捷键必须在任何页面上都能唤起，
 * 而这个组件挂在 App 根部、不接收焦点，只能靠全局监听。
 *
 * 用法两种都支持：
 *   - 不传 open/onClose：组件自己管开合，lead 只要 `<CommandPalette games=... />` 挂上即可。
 *   - 传 open + onClose：受控模式，由 App 决定开合（Alt+K 时回调 onOpen）。
 *
 * 性能隔离：外层壳只负责开合与快捷键；只有真正打开时才挂载内层
 * `CommandPaletteBody`，库数据订阅、行映射与 `rankItems` 全部关在内层。
 * 关闭时改收藏/标题不会让命令面板或 App 跟着重算。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent } from 'react';

import { pinyinReadyVersion, subscribePinyinReady } from '@/lib/pinyin-search';
import { mountDialogFocus } from '@/components/ui/dialog-focus';
import { useLibraryDataStore, loadAllLibraryGames } from '@/features/library/data-store';
import { cn } from '@/lib/utils';

import { Highlighted } from './Highlighted';
import { moveSelection, rankItems, PALETTE_PAGES, gameToPaletteItem, pageToPaletteItem } from './palette-model';
import type { PaletteItem } from './palette-model';
import './command-palette.css';

/** 一次最多显示 14 条结果：再多就得滚，反而挑不出来。 */
const RESULT_LIMIT = 14;

const LISTBOX_ID = 'command-palette-listbox';

function optionId(index: number): string {
  return `${LISTBOX_ID}-option-${index}`;
}

export interface PaletteGame {
  id: number;
  title: string;
  developer: string;
  /** 日文/原文标题：与译名不同时参与搜索并显示为副标题。 */
  originalTitle?: string | null;
}

export interface CommandPaletteProps {
  /** 受控开合；省略则组件自管。 */
  open?: boolean;
  onClose?: () => void;
  /** 受控模式下按下 Alt+K 且面板关着时回调。 */
  onOpen?: () => void;
  /**
   * 显式传入游戏行；省略时由内层直接订阅 `useLibraryDataStore`，
   * 这样 App 不需要在闭态下订阅库数据，也不会因库变化整树重渲染。
   */
  games?: readonly PaletteGame[];
  actions?: readonly PaletteItem[];
  /** 可选：路径到快捷键标签的映射（如 `{ "/home": "Alt+1" }`）。 */
  pageShortcuts?: Readonly<Record<string, string>>;
  onOpenGame: (id: number) => void;
  onLaunchGame?: (id: number) => void;
  onNavigate: (path: string) => void;
}

export function CommandPalette({
  open,
  onClose,
  onOpen,
  games,
  actions = [],
  pageShortcuts,
  onOpenGame,
  onLaunchGame,
  onNavigate,
}: CommandPaletteProps) {
  const [innerOpen, setInnerOpen] = useState(false);
  const returnFocus = useRef<Element | null>(null);
  const wasOpen = useRef(false);

  const controlled = open !== undefined;
  const isOpen = controlled ? (open as boolean) : innerOpen;

  if (isOpen && !wasOpen.current) {
    wasOpen.current = true;
    returnFocus.current = typeof document !== 'undefined' ? document.activeElement : null;
  } else if (!isOpen && wasOpen.current) {
    wasOpen.current = false;
  }

  const close = useCallback(() => {
    if (controlled) onClose?.();
    else setInnerOpen(false);
  }, [controlled, onClose]);

  const openPanel = useCallback(() => {
    if (controlled) onOpen?.();
    else setInnerOpen(true);
  }, [controlled, onOpen]);

  useEffect(() => {
    // App handles Alt+K in controlled mode, including before this lazy chunk has loaded.
    if (controlled) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!event.ctrlKey && !event.shiftKey && (event.altKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (isOpen) close();
        else openPanel();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [close, controlled, isOpen, openPanel]);

  return (
    <div
      data-command-palette
      data-open={isOpen ? '' : undefined}
      {...(!isOpen ? { inert: '' } : {})}
      className="fixed inset-0 z-[70] items-start justify-center bg-black/40 px-4 pt-[12vh] backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      {isOpen ? (
        <CommandPaletteBody
          games={games}
          actions={actions}
          pageShortcuts={pageShortcuts}
          onOpenGame={onOpenGame}
          onLaunchGame={onLaunchGame}
          onNavigate={onNavigate}
          onClose={close}
          returnFocus={returnFocus}
        />
      ) : null}
    </div>
  );
}

interface CommandPaletteBodyProps {
  games?: readonly PaletteGame[];
  actions: readonly PaletteItem[];
  pageShortcuts?: Readonly<Record<string, string>>;
  onOpenGame: (id: number) => void;
  onLaunchGame?: (id: number) => void;
  onNavigate: (path: string) => void;
  onClose: () => void;
  returnFocus: { current: Element | null };
}

/**
 * 只在面板打开时挂载的内层：库数据订阅、条目映射与排序都在这里完成。
 */
function CommandPaletteBody({
  games,
  actions,
  pageShortcuts,
  onOpenGame,
  onLaunchGame,
  onNavigate,
  onClose,
  returnFocus,
}: CommandPaletteBodyProps) {
  const t = useTranslate();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // 只有内层订阅库；显式传入 games 时不订阅（仍保留 hook 调用顺序稳定）。
  const storeGames = useLibraryDataStore((state) => state.games);
  const hasMore = useLibraryDataStore((state) => state.nextCursor !== null);
  const loadError = useLibraryDataStore((state) => state.error);

  useEffect(() => {
    // 打开期间若库尚未分页拉全，后台补齐，随机/搜索能覆盖整个库。
    if (games === undefined && hasMore && !loadError) void loadAllLibraryGames();
  }, [games, hasMore, loadError]);

  /**
   * Tab 不该跑到面板背后去。
   *
   * 面板是 `fixed inset-0` 的遮罩，但遮罩不构成键盘边界：不拦的话 Tab 会落到
   * 后面的库卡片上，用户在「命令面板」里按 Tab 却听见别的页面的按钮。复用
   * 对话框那套栈式焦点管理，Esc 也交给它统一处理。
   */
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const restore = returnFocus.current ?? document.activeElement;
    return mountDialogFocus(panel, onClose, restore);
  }, [onClose, returnFocus]);

  const rows = useMemo<readonly PaletteGame[]>(
    () => games ?? storeGames.map((game) => ({
      id: game.id,
      title: game.title,
      developer: game.developer ?? '',
      originalTitle: game.originalTitle ?? null,
    })),
    [games, storeGames],
  );

  const items = useMemo<PaletteItem[]>(() => {
    /**
     * 全量参与排序：第 51 部之后的游戏也必须搜得到。条目只在 games 或回调
     * 变化时建一次，空查询的 rankItems 只切前 `limit` 条。
     */
    const gameItems = rows.map((game) => gameToPaletteItem(game, onOpenGame, onLaunchGame, t));
    const pageItems = PALETTE_PAGES.map((page) => pageToPaletteItem(page, onNavigate, pageShortcuts?.[page.path]));
    // 空查询时页面与快捷动作排在游戏前：刚打开面板，切页面或触发动作的概率更高。
    return [...pageItems, ...actions, ...gameItems];
  }, [actions, rows, onLaunchGame, onNavigate, onOpenGame, pageShortcuts, t]);

  const pinyinReady = useSyncExternalStore(subscribePinyinReady, pinyinReadyVersion, () => 0);
  const results = useMemo(() => {
    void pinyinReady;
    return rankItems(items, query, RESULT_LIMIT);
  }, [items, query, pinyinReady]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  /**
   * 结果变短时把高亮拉回范围内，避免 `activeIndex` 指向不存在的下标导致回车失效。
   */
  useEffect(() => {
    setActiveIndex((current) => (current >= results.length ? 0 : current));
  }, [results.length]);

  // 方向键/Home/End 移动高亮时，保证高亮项始终在列表视口内可见。
  useEffect(() => {
    if (activeIndex < 0) return;
    const option = document.getElementById(optionId(activeIndex));
    if (option && typeof option.scrollIntoView === 'function') {
      option.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, results.length, query]);

  const run = useCallback(
    (item: PaletteItem | undefined, secondary = false) => {
      if (!item) return;
      onClose();
      if (secondary && item.secondaryRun) item.secondaryRun();
      else item.run();
    },
    [onClose],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((current) => moveSelection(current, 1, results.length));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((current) => moveSelection(current, -1, results.length));
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(results.length > 0 ? 0 : -1);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(results.length > 0 ? results.length - 1 : -1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      // 夹一次而不是直接取 `results[activeIndex]`：下标与结果列表在极端时序下
      // 可能差一拍，取到 undefined 会让回车静默失效。
      run(results[Math.min(activeIndex, results.length - 1)], event.shiftKey);
    }
  };

  const activeItem = results[activeIndex];

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal
      aria-label={t("app.commandPalette")}
      tabIndex={-1}
      data-command-palette-panel
      className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-2xl outline-none"
    >
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t("commandPalette.searchGamesPagesOrActions")}
        aria-label={t("commandPalette.commandPaletteSearch")}
        role="combobox"
        aria-expanded={results.length > 0}
        aria-controls={results.length > 0 ? LISTBOX_ID : undefined}
        aria-autocomplete="list"
        aria-activedescendant={activeIndex >= 0 && activeIndex < results.length ? optionId(activeIndex) : undefined}
        className="w-full border-b border-border bg-transparent px-4 py-3 text-sm outline-none placeholder:text-muted-foreground"
      />
      <div
        id={LISTBOX_ID}
        role="listbox"
        aria-label={t("commandPalette.commandResults")}
        className="h-[min(20rem,60vh)] overflow-y-auto overscroll-contain [scrollbar-gutter:stable] p-1"
      >
        {results.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">{t("commandPalette.noMatches")}</p>
        ) : (
          results.map((item, index) => (
            <button
              key={item.id}
              id={optionId(index)}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={(event) => run(item, event.shiftKey)}
              className={cn(
                'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm motion-safe:transition-colors motion-safe:duration-120',
                index === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
              )}
            >
              <span className="shrink-0 rounded border border-border px-1 text-[10px] text-muted-foreground">
                {item.kind === 'game' ? t("player.library") : item.kind === 'page' ? t("commandPalette.page") : t("commandPalette.action")}
              </span>
              <span className="truncate"><Highlighted text={item.label} needle={query} /></span>
              {item.hint ? (
                <span className={cn("ml-auto shrink-0 truncate text-[11px] text-muted-foreground", item.shortcut ? "max-w-[35%]" : "max-w-[45%]")}>
                  {item.hint}
                </span>
              ) : null}
              {item.shortcut ? (
                <kbd
                  className={cn(
                    "shrink-0 rounded border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] leading-tight text-muted-foreground",
                    item.hint ? "ml-2" : "ml-auto",
                  )}
                >
                  {item.shortcut}
                </kbd>
              ) : null}
            </button>
          ))
        )}
      </div>
      <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
        <span>{t("commandPalette.select")}</span>
        <span>{t("commandPalette.enterRun")}</span>
        {activeItem?.secondaryHint ? <span>{activeItem.secondaryHint}</span> : null}
        <span>{t("commandPalette.escClose")}</span>
      </div>
    </div>
  );
}
