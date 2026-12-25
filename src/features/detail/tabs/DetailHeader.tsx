import { GAME_STATUS_I18N_KEYS } from "@/features/i18n/status-label";
import { useTranslate } from "@/lib/i18n";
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
import { Tooltip } from '@/components/ui/tooltip';
import { invoke } from '@/lib/logging';
import { GAME_STATUSES } from '@/types/game';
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
  shareToFriend?: { visible: boolean; disabled?: boolean; hint?: string };
  onShareToFriend?: () => void;
  onLaunch: () => void;
  /** 「带选项启动」：打开启动弹窗调整预设/环境后再启动。 */
  onLaunchOptions: () => void;
  onSelectTab: (value: string) => void;
  /** 有未保存草稿的分区名；对应 Tab 上显示小圆点。 */
  dirtyTabs?: readonly string[];
  /** 各分区的轻量计数角标（路线 / 存档 / 补丁 / 媒体）。 */
  tabCounts?: Partial<Record<string, number>>;
}


export function DetailHeader(props: DetailHeaderProps): ReactNode {
  const t = useTranslate();
  const dirtyTabs = props.dirtyTabs ?? [];
  const tabCounts = props.tabCounts ?? {};
  const TAB_ITEMS = ([
    ['info', 'library', t("detailHeader.basicInfo")],
    ['screenshots', 'image', t("detailHeader.screenshots")],
    ['guide', 'bookmark', t("detailHeader.guidesAndRelatedGames")],
    ['routes', 'chart', t("detailHeader.routeProgress")],
    ['history', 'history', t("playHistory.playHistory")],
    ['files', 'folder', t("detailHeader.pathsAndLaunch")],
    ['patches', 'tools', t("detailHeader.patches")],
    ['saves', 'clock', t("detailHeader.saveBackups")],
    ['tags', 'tags', t("nav.tags")],
    ['media', 'music', t("detailHeader.media")],
  ] as const).map(([value, icon, text]) => {
    const count = tabCounts[value];
    const dirty = dirtyTabs.includes(value);
    return {
      value,
      label: (
        <span className="inline-flex items-center gap-1">
          <GeometryIcon name={icon} className="size-4" />{text}
          {typeof count === "number" && count > 0 ? (
            <span
              className="inline-flex min-w-4 items-center justify-center rounded-full bg-muted px-1 text-[10px] font-medium leading-4 text-muted-foreground tabular-nums"
              data-tab-count={value}
              aria-label={t("detailHeader.tabCount", { count })}
            >{count}</span>
          ) : null}
          {dirty ? (
            <span
              className="inline-block size-1.5 rounded-full bg-amber-500"
              data-tab-draft-dot={value}
              title={t("gameDetail.unsavedChanges")}
              aria-label={t("gameDetail.unsavedChanges")}
            />
          ) : null}
        </span>
      ),
    };
  });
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
          <Tooltip content={t("gameDetail.goBack")} side="bottom">
            <BackButton onClick={onBack} aria-label={t("common.back")} />
          </Tooltip>
          <Link to="/library" onClick={onReturnToLibrary} className="text-xs text-muted-foreground hover:text-foreground">{t("nav.library")} </Link>
          <span className="text-xs text-muted-foreground" aria-hidden="true">/</span>
          <span className="text-xs font-medium">{t("page.detail.title")}</span>
          <button type="button" className="detail-reading" aria-pressed={props.reading} onClick={props.onToggleReading}>
            <GeometryIcon name="library" className="size-4" />{props.reading ? t("detailHeader.showCoverAndStats") : t("detailHeader.readingMode")}
          </button>
          <button
            type="button"
            className="detail-reading"
            onClick={() => {
              const overlayTab = tab === 'routes' ? 'routes' : tab === 'info' ? 'notes' : 'guide';
              void invoke('overlay_open', { gameId: game.id, tab: overlayTab }).catch(() => {});
            }}
            title={t("overlay.openHint")}
          >
            <GeometryIcon name="bookmark" className="size-4" />{t("overlay.openButton")}
          </button>
        </div>

        <DetailSummary {...props.cover} game={game} reading={props.reading} onHistory={() => onSelectTab('history')}>
            <Tooltip
              content={
                !installationLoaded ? t("disabledReason.checkingInstallStatus")
                  : archived ? t("detailHeader.markAsInstalledUnderPathsAnd")
                    : saving ? t("disabledReason.savingChanges")
                      : null
              }
              side="bottom"
            >
              <Button
                className="detail-primary min-w-[6rem]"
                loading={launching || choosingLauncher}
                disabled={!installationLoaded || archived || saving}
                onClick={onLaunch}
              >
                {!archived && !launching && !choosingLauncher && <GeometryIcon name={running ? 'clock' : needsLauncher ? 'folder' : 'play'} className="size-4" />}
                {archived ? t("detailHeader.uninstalled") : launching ? t("home.launching") : running ? t("tools.running") : needsLauncher ? t("detailHeader.chooseExecutable") : t("home.play")}
              </Button>
            </Tooltip>
            <Select
              aria-label={t("detailHeader.gameStatus")}
              className="w-24 shrink-0"
              value={game.status}
              disabled={statusSaving || saving || deleting}
              onValueChange={value => onChangeStatus(value)}
              options={GAME_STATUSES.map(status => ({ value: status, label: t(GAME_STATUS_I18N_KEYS[status]) }))}
            />
            <Button className="detail-favorite" variant="outline" aria-pressed={favorite} onClick={onToggleFavorite}>
              <GeometryIcon name="heart" className="size-4" />{favorite ? t("detailHeader.favorited") : t("detailHeader.favorite")}
            </Button>
            <Tooltip
              content={
                !installationLoaded ? t("disabledReason.checkingInstallStatus")
                  : archived ? t("detailHeader.markAsInstalledUnderPathsAnd")
                    : running ? t("disabledReason.gameAlreadyRunning")
                      : (launching || choosingLauncher) ? t("disabledReason.busyWorking")
                        : t("detailHeader.launchWithOptionsHint")
              }
              side="bottom"
            >
              <Button
                variant="outline"
                className="detail-launch-options shrink-0 px-3"
                disabled={!installationLoaded || archived || running || launching || choosingLauncher}
                onClick={props.onLaunchOptions}
                aria-label={t("detailHeader.launchWithOptions")}
              >
                <GeometryIcon name="settings" className="size-4" />
                <span className="hidden xl:inline">{t("detailHeader.launchWithOptions")}</span>
              </Button>
            </Tooltip>
            <details ref={moreActions} className="group relative z-20" onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
            }} onKeyDown={event => {
              if (event.key === 'Escape' && event.currentTarget.open) {
                event.currentTarget.open = false;
                event.currentTarget.querySelector('summary')?.focus();
              }
            }}>
              <Tooltip content={t("detailHeader.moreActions")} side="bottom">
                <summary aria-label={t("detailHeader.moreActions")} className={buttonClassName({
                  variant: 'outline',
                  size: 'icon',
                  className: 'w-10 cursor-pointer list-none rounded-full text-sm font-semibold [&::-webkit-details-marker]:hidden',
                })}>···</summary>
              </Tooltip>
              <div className="absolute right-0 top-full mt-1 grid w-36 gap-1 rounded-lg border border-border bg-background p-1.5 text-foreground shadow-lg [.glass_&]:border-glass-border [.glass_&]:bg-glass-strong [.glass_&]:shadow-glass-lg [.glass_&]:backdrop-blur-[var(--glass-blur)] [.glass_&]:backdrop-saturate-150">
                <Button size="sm" variant="ghost" className="justify-start" onClick={() => {
                  closeMoreActions();
                  onOpenMetadata();
                }}>{t("detailHeader.fetchMetadata")}</Button>
                <Tooltip
                  content={
                    !installationLoaded ? t("disabledReason.checkingInstallStatus")
                      : archived ? t("detailHeader.markAsInstalledUnderPathsAnd")
                        : running ? t("disabledReason.gameAlreadyRunning")
                          : t("detailHeader.launchWithOptionsHint")
                  }
                  side="left"
                  wrapperClassName="w-full"
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    className="w-full justify-start"
                    disabled={!installationLoaded || archived || running || launching || choosingLauncher}
                    onClick={() => {
                      closeMoreActions();
                      props.onLaunchOptions();
                    }}
                  >{t("detailHeader.launchWithOptions")}</Button>
                </Tooltip>
                <Tooltip
                  content={inBacklog ? t("disabledReason.alreadyInBacklog") : null}
                  side="left"
                  wrapperClassName="w-full"
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    className="w-full justify-start"
                    disabled={inBacklog}
                    onClick={() => {
                      closeMoreActions();
                      onAddToBacklog();
                    }}
                  >{t("detailHeader.addToBacklog")}</Button>
                </Tooltip>
                {props.shareToFriend?.visible && props.onShareToFriend ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="justify-start"
                    disabled={props.shareToFriend.disabled}
                    title={props.shareToFriend.hint}
                    onClick={() => {
                      closeMoreActions();
                      props.onShareToFriend?.();
                    }}
                  >{t("detailHeader.shareToFriend")}</Button>
                ) : null}
                <Button size="sm" variant="ghost" className="justify-start text-destructive hover:text-destructive" onClick={() => {
                  closeMoreActions();
                  onRequestDelete();
                }}>{t("detailHeader.deleteEntry")}</Button>
              </div>
            </details>
        </DetailSummary>
      </div>

      <div className="detail-navigation" data-overflow={overflowing}>
        <button type="button" className="detail-step" aria-label={t("detailHeader.scrollTabsLeft")} disabled={!edges.left} onClick={() => moveTabs(-1)}>
          <GeometryIcon name="arrow-left" />
        </button>
        <div className="detail-tabs-scroll min-w-0 flex-1 overflow-x-auto rounded-xl p-0.5" ref={tabsRef}>
          <Tabs
            className="w-max min-w-full"
            label={t("detailHeader.gameDetailsTabs")}
            value={tab}
            onValueChange={onSelectTab}
            items={TAB_ITEMS}
          />
        </div>
        <button type="button" className="detail-step" aria-label={t("detailHeader.scrollTabsRight")} disabled={!edges.right} onClick={() => moveTabs(1)}>
          <GeometryIcon name="arrow-left" className="rotate-180" />
        </button>
      </div>
    </>
  );
}
