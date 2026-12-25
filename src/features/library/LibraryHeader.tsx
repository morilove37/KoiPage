import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";

import { useTranslate } from "@/lib/i18n";
import { Button } from '@/components/ui/button';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import { Tooltip } from '@/components/ui/tooltip';
import { getGlassPortalTarget } from '@/components/ui/glass-theme';
import { PageHeader } from '@/components/ui/page-header';
import { cn } from '@/lib/utils';

/**
 * 库页页头。
 *
 * 只放三样东西：标题（含结果数副标题）、添加游戏、以及收进「更多」的
 * 低频动作。视图切换和筛选都下移到 {@link LibraryFilterBar} 的第二行，
 * 这样打开库页时第一屏看到的是游戏而不是一整排按钮。
 *
 * A4：页头统一由 {@link PageHeader} 渲染；「更多」菜单 Portal 到 document.body，
 * 使用 `lg-popover`（玻璃主题下为 `--glass-strong` + 强调模糊），避免被吸顶
 * 页头或滚动容器的层叠/裁剪上下文截断；外部 pointerdown、Escape、滚动与尺寸
 * 变化都会关闭或重新定位。
 */
export interface LibraryHeaderProps {
  folderPage: boolean;
  /** Overview grids (社团 / 状态 / 纯文件夹) hide every library control. */
  folderOverview: boolean;
  customFolderView: boolean;
  /** `null` while a folder has not picked its content type yet. */
  customMode: 'folders' | 'games' | 'mixed' | null;
  title: string;
  subtitle: string;
  loading: boolean;
  refreshing: boolean;
  folderBusy: boolean;
  selectMode: boolean;
  visibleCount: number;
  creditsSyncBusy?: boolean;
  creditsSyncLabel?: string;
  onAddGame: () => void;
  onShare: () => void;
  onEnterSelectMode: () => void;
  onExitSelectMode: () => void;
  onKeyboardHelp: () => void;
  onSyncCredits?: () => void;
  onReload: () => void;
}

const MENU_WIDTH = 192;
const VIEWPORT_MARGIN = 8;

/** 计算 Portal 菜单相对触发按钮的固定定位坐标（右对齐，视口不足时向左/向上翻转）。 */
export function computeAnchoredMenuPosition(
  trigger: { left: number; right: number; top: number; bottom: number; width: number },
  menuWidth: number,
  menuHeight: number,
  viewport: { width: number; height: number },
): { left: number; top: number } {
  let left = trigger.right - menuWidth;
  if (left + menuWidth > viewport.width - VIEWPORT_MARGIN) left = viewport.width - VIEWPORT_MARGIN - menuWidth;
  if (left < VIEWPORT_MARGIN) left = VIEWPORT_MARGIN;
  let top = trigger.bottom + 4;
  if (top + menuHeight > viewport.height - VIEWPORT_MARGIN) {
    const above = trigger.top - 4 - menuHeight;
    top = above >= VIEWPORT_MARGIN ? above : Math.max(VIEWPORT_MARGIN, viewport.height - VIEWPORT_MARGIN - menuHeight);
  }
  return { left: Math.round(left), top: Math.round(top) };
}

export function LibraryHeader({
  folderPage,
  folderOverview,
  customFolderView,
  customMode,
  title,
  subtitle,
  loading,
  refreshing,
  folderBusy,
  selectMode,
  visibleCount,
  creditsSyncBusy,
  creditsSyncLabel,
  onAddGame,
  onShare,
  onEnterSelectMode,
  onExitSelectMode,
  onKeyboardHelp,
  onSyncCredits,
  onReload,
}: LibraryHeaderProps) {
  const t = useTranslate();
  const canAddGame = !customFolderView || customMode === 'games' || customMode === 'mixed';
  const busy = loading || refreshing;

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const closeMenu = useCallback((restoreFocus = false) => {
    setMenuOpen(false);
    setMenuPosition(null);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const height = menuRef.current?.offsetHeight ?? 196;
    setMenuPosition(
      computeAnchoredMenuPosition(
        { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width },
        MENU_WIDTH,
        height,
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, []);

  // 打开后测量实际菜单高度并居中定位；重排完成前以 estimated 高度兜底。
  useLayoutEffect(() => {
    if (!menuOpen) return;
    updatePosition();
  }, [menuOpen, updatePosition]);

  // 外部 pointerdown 关闭；菜单或触发器内部的按下不关闭。
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      closeMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu(true);
      }
    };
    const onViewportChange = () => updatePosition();
    const onBlur = () => closeMenu();
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      if (target === document) return;
      closeMenu();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('blur', onBlur);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [menuOpen, closeMenu, updatePosition]);

  const portalTarget = typeof document !== 'undefined' ? getGlassPortalTarget() : null;
  const runAndClose = (action: () => void) => {
    closeMenu(true);
    action();
  };
  const style: CSSProperties | undefined = menuPosition
    ? { position: 'fixed', left: menuPosition.left, top: menuPosition.top, width: MENU_WIDTH, zIndex: 80 }
    : { position: 'fixed', left: 0, top: 0, width: MENU_WIDTH, zIndex: 80, visibility: 'hidden' };

  return (
    <PageHeader
      title={title}
      description={subtitle}
      icon={folderPage ? <GeometryIcon name="folder" className="size-5 shrink-0 text-primary" /> : null}
      actionsClassName="gap-2"
      actions={
        <>
          {!folderOverview ? (
            selectMode ? (
              <Button variant="outline" onClick={onExitSelectMode}>{t("libraryHeader.exitMultiSelect")} </Button>
            ) : (
              <Tooltip
                content={visibleCount === 0 ? t("libraryHeader.noGamesAvailableToSelect") : t("libraryHeader.enterMultiSelectForBulkActions")}
                side="bottom"
              >
                <Button
                  variant="outline"
                  onClick={onEnterSelectMode}
                  disabled={visibleCount === 0}
                >{t("libraryHeader.multiSelect")} </Button>
              </Tooltip>
            )
          ) : null}

          {canAddGame ? (
            <Button onClick={onAddGame}>
              <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round">
                <path d="M12 5v14M5 12h14" />
              </svg>{t("libraryEmptyState.addGame")} </Button>
          ) : null}

          <Tooltip content={t("detailHeader.moreActions")} side="bottom">
            <Button
              ref={triggerRef}
              type="button"
              variant="outline"
              size="icon"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-controls="library-header-more-menu"
              aria-label={t("detailHeader.moreActions")}
              className="w-10 rounded-xl text-sm font-semibold"
              onClick={() => {
                if (menuOpen) closeMenu();
                else {
                  setMenuOpen(true);
                  setMenuPosition(null);
                }
              }}
            >
            ···
          </Button>
          </Tooltip>
        </>
      }
    >
      {menuOpen && portalTarget ? createPortal(
        <div
          ref={menuRef}
          id="library-header-more-menu"
          role="menu"
          aria-label={t("detailHeader.moreActions")}
          data-library-header-menu=""
          className={cn(
            'lg-popover grid gap-1 rounded-lg border border-border p-1.5 shadow-lg',
          )}
          style={style}
        >
          {!folderOverview ? (
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="justify-start"
              disabled={loading}
              onClick={() => runAndClose(onShare)}
            >{t("libraryHeader.shareActivity")} </Button>
          ) : null}
          {!folderOverview ? (
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="justify-start"
              title={t("libraryHeader.keyboardShortcutsAlsoAvailableWith")}
              onClick={() => runAndClose(onKeyboardHelp)}
            >{t("libraryHeader.keyboardShortcuts")} </Button>
          ) : null}
          {!folderOverview && onSyncCredits ? (
            <Button
              size="sm"
              variant="ghost"
              role="menuitem"
              className="justify-start"
              disabled={creditsSyncBusy}
              onClick={() => runAndClose(onSyncCredits)}
            >{creditsSyncBusy && creditsSyncLabel ? creditsSyncLabel : t("libraryHeader.syncPeople")}</Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            role="menuitem"
            className="justify-start"
            disabled={folderBusy}
            loading={busy}
            onClick={() => runAndClose(onReload)}
          >{t("common.refresh")} </Button>
        </div>,
        portalTarget,
      ) : null}
    </PageHeader>
  );
}
