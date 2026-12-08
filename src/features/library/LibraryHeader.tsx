import { Button } from '@/components/ui/button';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import { cn } from '@/lib/utils';

import type { ViewMode } from './preferences';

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
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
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
  viewMode,
  onViewModeChange,
  selectMode,
  visibleCount,
  onAddGame,
  onShare,
  onEnterSelectMode,
  onExitSelectMode,
  onKeyboardHelp,
  onReload,
}: LibraryHeaderProps) {
  return (
    <header className="page-header -mx-4 -mt-3 -mb-2 flex flex-wrap items-center justify-between gap-3 px-4 pt-3 pb-2">
      <div className={folderPage ? 'min-w-[180px] flex-1' : undefined}>
        <h1
          className={cn(
            'flex min-w-0 items-start gap-2 font-semibold tracking-tight',
            folderPage ? 'text-xl' : 'text-lg',
          )}
          title={title}
        >
          {folderPage ? <GeometryIcon name="folder" className="mt-1 size-5 text-primary" /> : null}
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">{title}</span>
        </h1>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </div>

      <div className="flex items-center gap-2">
        {!folderOverview ? (
          <div role="group" aria-label="游戏库视图" className="inline-grid grid-cols-2 rounded-md bg-muted p-1">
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
                  'relative row-start-1 whitespace-nowrap rounded px-3 py-1 text-xs font-medium motion-safe:transition-colors',
                  mode === 'grid' ? 'col-start-1' : 'col-start-2',
                  viewMode === mode
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {mode === 'grid' ? '网格' : '列表'}
              </button>
            ))}
          </div>
        ) : null}
        {!customFolderView || customMode === 'games' || customMode === 'mixed' ? (
          <Button onClick={onAddGame}>添加游戏</Button>
        ) : null}
        {!folderOverview ? (
          <Button variant="outline" disabled={loading} onClick={onShare}>
            分享足迹
          </Button>
        ) : null}
        {!folderOverview &&
          (selectMode ? (
            <Button variant="outline" onClick={onExitSelectMode}>
              退出多选
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={onEnterSelectMode}
              disabled={visibleCount === 0}
              title={visibleCount === 0 ? '当前没有可选的游戏' : '进入多选，可批量管理'}
            >
              多选
            </Button>
          ))}
        {!folderOverview ? (
          <Button variant="outline" onClick={onKeyboardHelp} title="查看键盘快捷键（也可以按 ? 打开）">
            键盘
          </Button>
        ) : null}
        <Button variant="outline" disabled={folderBusy} onClick={onReload} loading={loading || refreshing}>
          刷新
        </Button>
      </div>
    </header>
  );
}
