import { useTranslate } from "@/lib/i18n";
import { cn } from '@/lib/utils';
import { useAppStore } from '@/store/app';
import { useStatusLabel } from '@/features/i18n/status-label';
import type { GameStatus } from '@/types/game';

import type { useLibraryPageState } from "./useLibraryPageState";

const STATUS_DOTS: Record<GameStatus, string> = {
  unplayed: 'bg-slate-400',
  wishlist: 'bg-pink-400',
  playing: 'bg-sky-400',
  completed: 'bg-emerald-400',
  on_hold: 'bg-amber-400',
  dropped: 'bg-rose-400',
};

export function LibraryQuickFilters({ state }: { state: ReturnType<typeof useLibraryPageState> }) {
  const t = useTranslate();
  // D3：状态名在渲染期按当前语言取，切换语言后快捷筛选条立即刷新。
  const statusLabelOf = useStatusLabel();
  const {
    folderPage, folderTab, activeStatus, stats, setLibraryFilters, favoriteOnly, statuses,
    animateResults, setFavoriteOnly, setStatuses,
  } = state;
  if (!stats) return null;
  const statusLocked = Boolean(folderPage && folderTab === 'status' && activeStatus);
  const allActive = !favoriteOnly && (statusLocked || statuses.length === 0);
  const pillBase = 'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
  const pillInactive = 'border-border/60 bg-muted/40 text-muted-foreground hover:border-border hover:bg-muted/75 hover:text-foreground';
  const pillActive = 'border-primary/45 bg-primary/12 font-medium text-primary';
  return (
    <div role="group" aria-label={t("libraryQuickFilters.quickFilterByStatus")} className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        aria-pressed={allActive}
        className={cn(pillBase, allActive ? pillActive : pillInactive)}
        onClick={() => {
          const current = useAppStore.getState().library.filters;
          animateResults(() => setLibraryFilters({
            ...current,
            favoriteOnly: false,
            ...(statusLocked ? {} : { status: [] }),
          }));
        }}
      >
        <span>{t("common.all")}</span>
        <span className="tabular-nums opacity-75">{stats.total}</span>
      </button>
      {stats.favorite > 0 || favoriteOnly ? (
        <button
          type="button"
          aria-pressed={favoriteOnly}
          className={cn(pillBase, favoriteOnly ? pillActive : pillInactive)}
          onClick={() => setFavoriteOnly(current => !current)}
        >
          <span aria-hidden="true" className="text-amber-500">★</span>
          <span>{t("detailHeader.favorite")}</span>
          <span className="tabular-nums opacity-75">{stats.favorite}</span>
        </button>
      ) : null}
      {stats.byStatus
        .filter(([key, count]) => count > 0 || statuses.includes(key))
        .map(([key, count]) => {
          const active = statuses.includes(key);
          return (
            <button
              key={key}
              type="button"
              disabled={statusLocked}
              aria-pressed={active}
              className={cn(
                pillBase,
                active ? pillActive : pillInactive,
                statusLocked && 'cursor-default opacity-65',
              )}
              onClick={() => setStatuses(
                active ? statuses.filter(item => item !== key) : [...statuses, key],
              )}
            >
              <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', STATUS_DOTS[key])} />
              <span>{statusLabelOf(key)}</span>
              <span className="tabular-nums opacity-75">{count}</span>
            </button>
          );
        })}
    </div>
  );
}
