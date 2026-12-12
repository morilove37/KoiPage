/**
 * 详情页头部：返回、标题、状态/收藏/更多操作/启动，以及分区标签条。
 *
 * 从 `GameDetailPage.tsx` 原样搬出，行为不变。这里全是纯展示 + 回调，
 * 不碰任何数据读取，因此可以把「更多操作」下拉的焦点管理（关闭后把焦点
 * 还给 summary）整块留在同一个文件里，不必在主文件里散落 ref。
 */

import { DetailSummary, type DetailCoverProps } from './DetailSummary';
import type { MouseEvent, ReactNode, RefObject } from 'react';
import { useLayoutEffect, useState } from 'react';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import { Link } from 'react-router-dom';
import { Button, buttonClassName } from '@/components/ui/button';
import { BackButton } from '@/components/ui/back-button';
import { Select } from '@/components/ui/select';
import { Tabs } from '@/components/ui/tabs';
import { GAME_STATUSES, GAME_STATUS_LABELS } from '@/types/game';
import type { GameDetail, GameStatus } from '@/types/game';

export interface DetailHeaderProps {
  game: GameDetail;
  cover: DetailCoverProps;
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
  reading: boolean;
  onToggleReading: () => void;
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

const TAB_ITEMS = ([
  ['info', 'library', '基本信息'],
  ['guide', 'bookmark', '攻略与关联'],
  ['routes', 'chart', '路线进度'],
  ['history', 'history', '游玩历史'],
  ['files', 'folder', '路径与启动'],
  ['patches', 'tools', '补丁'],
  ['saves', 'clock', '存档备份'],
  ['tags', 'tags', '标签'],
  ['media', 'music', '影音'],
] as const).map(([value, icon, text]) => ({
  value, label: <><GeometryIcon name={icon} className="size-4" />{text}</>,
}));

export function DetailHeader(props: DetailHeaderProps): ReactNode {
  const {
    game, favorite, statusSaving, saving, deleting, launching, choosingLauncher,
    running, needsLauncher, archived, installationLoaded, tab,
    moreActions, tabsRef, onBack, onReturnToLibrary, onChangeStatus, onToggleFavorite,
    onOpenMetadata, onAddToBacklog, inBacklog, onRequestDelete, onLaunch, onSelectTab,
  } = props;

  const [edges, setEdges] = useState({ left: false, right: false });
  const overflowing = edges.left || edges.right;
  useLayoutEffect(() => {
    const list = tabsRef.current;
    if (!list) return;
    const measure = () => {
      const left = list.scrollLeft > 1;
      const right = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
      setEdges(old => old.left === left && old.right === right ? old : { left, right });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    if (list.firstElementChild) observer.observe(list.firstElementChild);
    list.addEventListener('scroll', measure, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', measure);
    };
  }, [tabsRef]);

  // scrollIntoView also moves the vertical detail scroller. Reveal only the
  // part of the selected button that falls outside this horizontal strip.
  useLayoutEffect(() => {
    const strip = tabsRef.current;
    const active = strip?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!strip || !active || strip.scrollWidth <= strip.clientWidth) return;
    const bounds = strip.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left - 4;
    else if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right + 4;
  }, [tab, tabsRef, overflowing]);

  function moveTabs(direction: number) {
    const list = tabsRef.current;
    if (!list) return;
    list.scrollBy({ left: direction * list.clientWidth * .72,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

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
          <span className="text-xs text-muted-foreground" aria-hidden="true">/</span>
          <span className="text-xs font-medium">游戏详情</span>
          <button type="button" className="detail-reading" aria-pressed={props.reading} onClick={props.onToggleReading}>
            <GeometryIcon name="library" className="size-4" />{props.reading ? '显示封面与统计' : '专注阅读'}
          </button>
        </div>

        <DetailSummary {...props.cover} game={game} reading={props.reading} onHistory={() => onSelectTab('history')}>
            <Button
              className="detail-primary min-w-[6rem]"
              loading={launching || choosingLauncher}
              disabled={!installationLoaded || archived || saving}
              onClick={onLaunch}
              title={archived ? '请在「路径与启动」恢复为已安装' : undefined}
            >
              {!archived && !launching && !choosingLauncher && <GeometryIcon name={running ? 'clock' : needsLauncher ? 'folder' : 'play'} className="size-4" />}
              {archived ? '已卸载' : launching ? '启动中…' : running ? '运行中' : needsLauncher ? '选择启动文件' : '启动游戏'}
            </Button>
            <Select
              aria-label="游戏状态"
              className="w-24 shrink-0"
              value={game.status}
              disabled={statusSaving || saving || deleting}
              onValueChange={value => onChangeStatus(value)}
              options={GAME_STATUSES.map(status => ({ value: status, label: GAME_STATUS_LABELS[status] }))}
            />
            <Button className="detail-favorite" variant="outline" aria-pressed={favorite} onClick={onToggleFavorite}>
              <GeometryIcon name="heart" className="size-4" />{favorite ? '已收藏' : '收藏'}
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
        </DetailSummary>
      </div>

      <div className="detail-navigation" data-overflow={overflowing}>
        <button type="button" className="detail-step" aria-label="向左滚动分区" disabled={!edges.left} onClick={() => moveTabs(-1)}>
          <GeometryIcon name="arrow-left" />
        </button>
        <div className="detail-tabs-scroll min-w-0 flex-1 overflow-x-auto rounded-xl p-0.5" ref={tabsRef}>
          <Tabs
            className="w-max min-w-full"
            label="游戏详情分区"
            value={tab}
            onValueChange={onSelectTab}
            items={TAB_ITEMS}
          />
        </div>
        <button type="button" className="detail-step" aria-label="向右滚动分区" disabled={!edges.right} onClick={() => moveTabs(1)}>
          <GeometryIcon name="arrow-left" className="rotate-180" />
        </button>
      </div>
    </>
  );
}
