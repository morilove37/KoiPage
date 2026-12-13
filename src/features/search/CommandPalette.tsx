import { useTranslate } from "@/lib/i18n";
/**
 * Ctrl+K 命令面板：一个输入框搜遍全站（游戏 / 页面 / 动作）。
 *
 * 为什么自己挂 document 级 keydown：快捷键必须在任何页面上都能唤起，
 * 而这个组件挂在 App 根部、不接收焦点，只能靠全局监听。
 *
 * 用法两种都支持：
 *   - 不传 open/onClose：组件自己管开合，lead 只要 `<CommandPalette games=... />` 挂上即可。
 *   - 传 open + onClose：受控模式，由 App 决定开合（Ctrl+K 时回调 onOpen）。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';

import { mountDialogFocus } from '@/components/ui/dialog-focus';
import { cn } from '@/lib/utils';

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
}

export interface CommandPaletteProps {
  /** 受控开合；省略则组件自管。 */
  open?: boolean;
  onClose?: () => void;
  /** 受控模式下按下 Ctrl+K 且面板关着时回调。 */
  onOpen?: () => void;
  games: readonly PaletteGame[];
  actions?: readonly PaletteItem[];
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
  onOpenGame,
  onLaunchGame,
  onNavigate,
}: CommandPaletteProps) {
  const t = useTranslate();
  const [innerOpen, setInnerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const returnFocus = useRef<Element | null>(null);

  const controlled = open !== undefined;
  const isOpen = controlled ? open : innerOpen;

  const close = useCallback(() => {
    if (controlled) onClose?.();
    else setInnerOpen(false);
  }, [controlled, onClose]);

  const openPanel = useCallback(() => {
    if (controlled) onOpen?.();
    else setInnerOpen(true);
  }, [controlled, onOpen]);

  // 每次打开都清空上次的输入，否则下次唤起会看到上一次的残留结果。
  // 顺带记下「打开前焦点在哪」，关闭时还回去——受控模式下快捷键由 App 监听，
  // 这里没有别的地方能拿到那一刻的 `document.activeElement`。
  useLayoutEffect(() => {
    if (!isOpen) return;
    returnFocus.current = document.activeElement;
    setQuery('');
    setActiveIndex(0);
  }, [isOpen]);

  /**
   * Tab 不该跑到面板背后去。
   *
   * 面板是 `fixed inset-0` 的遮罩，但遮罩不构成键盘边界：不拦的话 Tab 会落到
   * 后面的库卡片上，用户在「命令面板」里按 Tab 却听见别的页面的按钮。复用
   * 对话框那套栈式焦点管理，Esc 也交给它统一处理。
   */
  useLayoutEffect(() => {
    if (!isOpen) return;
    const panel = panelRef.current;
    if (!panel) return;
    const restore = returnFocus.current ?? document.activeElement;
    return mountDialogFocus(panel, close, restore);
  }, [close, isOpen]);

  useEffect(() => {
    // App handles Ctrl+K in controlled mode, including before this lazy chunk has loaded.
    if (controlled) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (isOpen) close();
        else openPanel();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [close, controlled, isOpen, openPanel]);

  const items = useMemo<PaletteItem[]>(() => {
    /**
     * 全量参与排序。
     *
     * 原来固定 `games.slice(0, 50)`，第 51 部之后的游戏在命令面板里永远搜
     * 不到——库越大越明显，而「面板搜不到」是最难察觉的那类 bug。这里改成
     * 全量：条目只在 `games` 变化时建一次（`rankItems` 空查询本来就只切前
     * `limit` 条），几千部的库也就多几千个闭包，不影响输入响应。
     */
    const gameItems = games.map((game) => gameToPaletteItem(game, onOpenGame, onLaunchGame, t));
    const pageItems = PALETTE_PAGES.map((page) => pageToPaletteItem(page, onNavigate));
    // 空查询时页面与快捷动作排在游戏前：刚打开面板，切页面或触发动作的概率更高。
    return [...pageItems, ...actions, ...gameItems];
  }, [actions, games, onLaunchGame, onNavigate, onOpenGame, t]);

  const results = useMemo(() => rankItems(items, query, RESULT_LIMIT), [items, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  /**
   * 结果变短时把高亮拉回范围内。
   *
   * 从 `asa`（12 条）继续敲到 `asax`（0 条）再退格回来，`activeIndex` 可能停在
   * 一个已经不存在的下标上，回车就会「没反应」——用户以为面板坏了。
   */
  useEffect(() => {
    setActiveIndex((current) => (current >= results.length ? 0 : current));
  }, [results.length]);

  const run = useCallback(
    (item: PaletteItem | undefined, secondary = false) => {
      if (!item) return;
      close();
      if (secondary && item.secondaryRun) item.secondaryRun();
      else item.run();
    },
    [close],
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
      data-command-palette
      data-open={isOpen ? '' : undefined}
      {...(!isOpen ? { inert: '' } : {})}
      className="fixed inset-0 z-[70] items-start justify-center bg-black/40 px-4 pt-[12vh] backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={panelRef}
        role={isOpen ? 'dialog' : undefined}
        aria-modal={isOpen || undefined}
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
          className="max-h-80 overflow-y-auto overscroll-contain p-1"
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
                <span className="truncate">{item.label}</span>
                {item.hint ? <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{item.hint}</span> : null}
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
    </div>
  );
}
