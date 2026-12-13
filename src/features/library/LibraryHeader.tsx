import { useTranslate } from "@/lib/i18n";
import { Button, buttonClassName } from '@/components/ui/button';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import { cn } from '@/lib/utils';

/**
 * 库页页头。
 *
 * 只放三样东西：标题（含结果数副标题）、添加游戏、以及收进「更多」的
 * 低频动作。视图切换和筛选都下移到 {@link LibraryFilterBar} 的第二行，
 * 这样打开库页时第一屏看到的是游戏而不是一整排按钮。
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
  onAddGame: () => void;
  onShare: () => void;
  onEnterSelectMode: () => void;
  onExitSelectMode: () => void;
  onKeyboardHelp: () => void;
  onReload: () => void;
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
  onAddGame,
  onShare,
  onEnterSelectMode,
  onExitSelectMode,
  onKeyboardHelp,
  onReload,
}: LibraryHeaderProps) {
  const t = useTranslate();
  const canAddGame = !customFolderView || customMode === 'games' || customMode === 'mixed';
  const busy = loading || refreshing;

  return (
    <header className="page-header -mx-6 -mt-4 -mb-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-6 pt-4 pb-3">
      <div className={cn('min-w-0', folderPage ? 'flex-1' : 'flex-1')}>
        <h1
          className="flex min-w-0 items-start gap-2 text-xl font-bold tracking-tight"
          title={title}
        >
          {folderPage ? <GeometryIcon name="folder" className="mt-1 size-5 shrink-0 text-primary" /> : null}
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">{title}</span>
        </h1>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {!folderOverview ? (
          selectMode ? (
            <Button variant="outline" onClick={onExitSelectMode}>{t("libraryHeader.exitMultiSelect")} </Button>
          ) : (
            <Button
              variant="outline"
              onClick={onEnterSelectMode}
              disabled={visibleCount === 0}
              title={visibleCount === 0 ? t("libraryHeader.noGamesAvailableToSelect") : t("libraryHeader.enterMultiSelectForBulkActions")}
            >{t("libraryHeader.multiSelect")} </Button>
          )
        ) : null}

        {canAddGame ? (
          <Button onClick={onAddGame}>
            <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>{t("libraryEmptyState.addGame")} </Button>
        ) : null}

        <details
          className="group relative z-20"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}
        >
          <summary
            aria-label={t("detailHeader.moreActions")}
            title={t("detailHeader.moreActions")}
            className={buttonClassName({
              variant: 'outline',
              size: 'icon',
              className:
                'w-10 cursor-pointer list-none rounded-xl text-sm font-semibold [&::-webkit-details-marker]:hidden',
            })}
          >
            ···
          </summary>
          <div className="absolute right-0 top-full mt-1 grid w-40 gap-1 rounded-lg border border-border bg-background p-1.5 text-foreground shadow-lg [.glass_&]:border-glass-border [.glass_&]:bg-glass-strong [.glass_&]:shadow-glass-lg [.glass_&]:backdrop-blur-[var(--glass-blur)] [.glass_&]:backdrop-saturate-150">
            {!folderOverview ? (
              <Button
                size="sm"
                variant="ghost"
                className="justify-start"
                disabled={loading}
                onClick={(event) => {
                  event.currentTarget.closest('details')?.removeAttribute('open');
                  onShare();
                }}
              >{t("libraryHeader.shareActivity")} </Button>
            ) : null}
            {!folderOverview ? (
              <Button
                size="sm"
                variant="ghost"
                className="justify-start"
                title={t("libraryHeader.keyboardShortcutsAlsoAvailableWith")}
                onClick={(event) => {
                  event.currentTarget.closest('details')?.removeAttribute('open');
                  onKeyboardHelp();
                }}
              >{t("libraryHeader.keyboardShortcuts")} </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              className="justify-start"
              disabled={folderBusy}
              loading={busy}
              onClick={(event) => {
                event.currentTarget.closest('details')?.removeAttribute('open');
                onReload();
              }}
            >{t("common.refresh")} </Button>
          </div>
        </details>
      </div>
    </header>
  );
}
