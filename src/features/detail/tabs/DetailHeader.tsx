/**
 * 详情页头部：返回、标题、状态/收藏/更多操作/启动，以及分区标签条。
 *
 * 从 `GameDetailPage.tsx` 原样搬出，行为不变。这里全是纯展示 + 回调，
 * 不碰任何数据读取，因此可以把「更多操作」下拉的焦点管理（关闭后把焦点
 * 还给 summary）整块留在同一个文件里，不必在主文件里散落 ref。
 */

import type { MouseEvent, ReactNode, RefObject } from 'react';
import { Link } from 'react-router-dom';
import { Button, buttonClassName } from '@/components/ui/button';
import { BackButton } from '@/components/ui/back-button';
import { Select } from '@/components/ui/select';
import { Tabs } from '@/components/ui/tabs';
import { GAME_STATUSES, GAME_STATUS_LABELS } from '@/types/game';
import type { GameDetail, GameStatus } from '@/types/game';

export interface DetailHeaderProps {
  game: GameDetail;
  favorite: boolean;
  statusSaving: boolean;
  saving: boolean;
  deleting: boolean;
  launching: boolean;
  choosingLauncher: boolean;
  running: boolean;
  needsLauncher: boolean;
  archived: boolean;
  installationLoaded: boolean;
  tab: string;
  moreActions: RefObject<HTMLDetailsElement>;
  tabsRef: RefObject<HTMLDivElement>;
  onBack: () => void;
  onReturnToLibrary: (event: MouseEvent<HTMLAnchorElement>) => void;
  onChangeStatus: (status: GameStatus) => void;
  onToggleFavorite: () => void;
  onOpenMetadata: () => void;
  onAddToBacklog: () => void;
  /** 已在待玩队列里时这一项置灰，避免用户点了没有反应。 */
  inBacklog: boolean;
  onRequestDelete: () => void;
  onLaunch: () => void;
  onSelectTab: (value: string) => void;
}

const TAB_ITEMS = [
  { value: 'info', label: '基本信息' },
  { value: 'guide', label: '攻略与关联' },
  { value: 'routes', label: '路线进度' },
  { value: 'history', label: '游玩历史' },
  { value: 'files', label: '路径与启动' },
  { value: 'patches', label: '补丁' },
  { value: 'saves', label: '存档备份' },
  { value: 'tags', label: '标签' },
  { value: 'media', label: '影音' },
];

export function DetailHeader(props: DetailHeaderProps): ReactNode {
  const {
    game, favorite, statusSaving, saving, deleting, launching, choosingLauncher,
    running, needsLauncher, archived, installationLoaded, tab,
    moreActions, tabsRef, onBack, onReturnToLibrary, onChangeStatus, onToggleFavorite,
    onOpenMetadata, onAddToBacklog, inBacklog, onRequestDelete, onLaunch, onSelectTab,
  } = props;

  /** 关闭「更多操作」并把焦点还给 summary，键盘用户不会掉到页面顶部。 */
  const closeMoreActions = () => {
    if (!moreActions.current) return;
    moreActions.current.open = false;
    moreActions.current.querySelector('summary')?.focus();
  };

  return (
    <>
      <div className="relative z-20 flex shrink-0 flex-col gap-2" data-detail-header>
        <div className="flex shrink-0 items-center gap-2">
          <BackButton onClick={onBack} title="返回上一页" aria-label="返回" />
          <Link to="/library" onClick={onReturnToLibrary} className="text-xs text-muted-foreground hover:text-foreground">
            游戏库
          </Link>
        </div>

        <div className="detail-hero rounded-xl border border-border bg-card px-4 py-3 sm:px-5" data-detail-toolbar>
          <div className="min-w-0 space-y-1">
            <h1 className="line-clamp-2 break-words text-xl font-semibold leading-tight tracking-tight sm:text-2xl" title={game.title}>
              {game.title}
            </h1>
            {game.originalTitle && game.originalTitle !== game.title ? (
              <p className="truncate text-xs text-muted-foreground sm:text-sm" title={game.originalTitle}>{game.originalTitle}</p>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Select
              aria-label="游戏状态"
              className="w-24 shrink-0"
              value={game.status}
              disabled={statusSaving || saving || deleting}
              onValueChange={value => onChangeStatus(value)}
              options={GAME_STATUSES.map(status => ({ value: status, label: GAME_STATUS_LABELS[status] }))}
            />
            <Button variant="outline" aria-pressed={favorite} onClick={onToggleFavorite}>
              {favorite ? '★ 已收藏' : '☆ 收藏'}
            </Button>
            <details ref={moreActions} className="group relative z-20" onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
            }} onKeyDown={event => {
              if (event.key === 'Escape' && event.currentTarget.open) {
                event.currentTarget.open = false;
                event.currentTarget.querySelector('summary')?.focus();
              }
            }}>
              <summary aria-label="更多操作" title="更多操作" className={buttonClassName({
                variant: 'outline',
                size: 'icon',
                className: 'w-10 cursor-pointer list-none rounded-full text-sm font-semibold [&::-webkit-details-marker]:hidden',
              })}>···</summary>
              <div className="absolute right-0 top-full mt-1 grid w-36 gap-1 rounded-lg border border-border bg-background p-1.5 text-foreground shadow-lg [.glass_&]:border-glass-border [.glass_&]:bg-glass-strong [.glass_&]:shadow-glass-lg [.glass_&]:backdrop-blur-[var(--glass-blur)] [.glass_&]:backdrop-saturate-150">
                <Button size="sm" variant="ghost" className="justify-start" onClick={() => {
                  closeMoreActions();
                  onOpenMetadata();
                }}>联网获取资料</Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="justify-start"
                  disabled={inBacklog}
                  title={inBacklog ? '已在待玩队列中' : undefined}
                  onClick={() => {
                    closeMoreActions();
                    onAddToBacklog();
                  }}
                >加入待玩队列</Button>
                <Button size="sm" variant="ghost" className="justify-start text-destructive hover:text-destructive" onClick={() => {
                  closeMoreActions();
                  onRequestDelete();
                }}>删除条目</Button>
              </div>
            </details>
            <Button
              className="min-w-[6rem]"
              loading={launching || choosingLauncher}
              disabled={!installationLoaded || archived || saving}
              onClick={onLaunch}
              title={archived ? '请在「路径与启动」恢复为已安装' : undefined}
            >
              {archived ? '已卸载' : launching ? '启动中…' : running ? '运行中' : needsLauncher ? '选择启动文件' : '启动游戏'}
            </Button>
          </div>
        </div>
      </div>

      <div className="detail-tabs-scroll shrink-0 overflow-x-auto rounded-xl p-0.5" ref={tabsRef}>
        <Tabs
          // w-max + min-w-full：宽窗口下铺满一行，窄窗口下按文字宽度撑开由外层横向滚动，
          // 不会把「攻略与关联」这类四字标签压成两行。
          className="w-max min-w-full"
          label="游戏详情分区"
          value={tab}
          onValueChange={onSelectTab}
          items={TAB_ITEMS}
        />
      </div>
    </>
  );
}
