import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button, buttonClassName } from '@/components/ui/button';
import { CoverImage } from '@/components/ui/cover-image';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import { useToast } from '@/components/Toast';
import { useTranslate } from '@/lib/i18n';
import { formatDateTime } from '@/lib/date-format';
import { formatRating } from '@/lib/rating';
import { metadataDetail, metadataDetailByIds } from '@/lib/db';
import type { GameInput, MetadataDetail } from '@/lib/db';
import { useStatusLabel } from '@/features/i18n/status-label';
import { errorMessage } from '@/features/io/io';
import { createGameFromMetadata } from '@/features/metadata/create-game';
import { FIELD_ORDER, hasFieldData, titleFor } from '@/features/metadata/fields';
import { loadCoverPreferences } from '@/features/covers/store';

const MetadataDialog = lazy(() => import('@/features/metadata/MetadataDialog'));
import { ensureLibraryData, refreshLibraryData, upsertCachedGame, useLibraryDataStore } from '@/features/library/data-store';
import * as api from './api';
import type { ReportReason } from './api';
import { FriendAvatar } from './FriendAvatar';
import { ReportDialog } from './ReportDialog';
import { libraryCoverSource } from './model';
import { phraseLabel, SHARE_REPLY_CODES } from './phrases';
import type { PhraseCode } from './phrases';
import {
  unreadForFriend,
  isAskForRecommendation,
  matchLocalGame,
  validBangumiId,
  validVndbId,
} from './interaction-model';
import type { useInteractions } from './useInteractions';
import type { ShareDialogFriend } from './ShareToFriendDialog';
import type { FriendInteraction, InteractionKind } from './types';

export interface InteractPanelProps {
  friends: readonly ShareDialogFriend[];
  peerId: string | null;
  onSelect: (id: string | null) => void;
  interact: ReturnType<typeof useInteractions>;
  onOpenShare: (options?: {
    kind?: InteractionKind;
    lockedFriend?: ShareDialogFriend;
  }) => void;
}

interface ReportTarget {
  interactionId: string;
  senderId: string;
  username: string;
  nickname: string;
  gameKey: string;
}

interface PendingBangumiImport {
  draft: GameInput;
  initialQuery: string;
}

function formatStamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : formatDateTime(date, {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function InteractionCover({
  coverUrl,
  localGame,
  title,
  placeholder,
}: {
  coverUrl: string | null;
  localGame: { id: number; coverPath: string | null } | null;
  title: string;
  placeholder: string;
}) {
  const [failed, setFailed] = useState(false);
  const remote = libraryCoverSource(coverUrl);
  useEffect(() => setFailed(false), [remote]);

  if (localGame?.coverPath) {
    return (
      <CoverImage
        path={localGame.coverPath}
        gameId={localGame.id}
        alt={title}
        thumbnail
        className="size-full object-cover"
        fallbackClassName="px-2 text-center text-[11px] leading-relaxed text-muted-foreground"
        fallbackText={placeholder}
      />
    );
  }
  if (remote && !failed) {
    return (
      <img
        src={remote}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="size-full object-cover"
      />
    );
  }
  return <span aria-hidden="true" className="px-2 text-center text-[11px] leading-relaxed text-muted-foreground">{placeholder}</span>;
}

export function InteractPanel({ interact, friends, peerId, onSelect, onOpenShare }: InteractPanelProps) {
  const t = useTranslate();
  const statusLabel = useStatusLabel();
  const toast = useToast();
  const { inbox, loading, error, unread, receiveInteractions } = interact;

  const localGames = useLibraryDataStore(s => s.games);
  const [expandedReplies, setExpandedReplies] = useState<Record<string, boolean>>({});
  const [replyBusy, setReplyBusy] = useState<Record<string, boolean>>({});
  const [addingIds, setAddingIds] = useState<Record<string, boolean>>({});
  const [wishlistedIds, setWishlistedIds] = useState<Record<string, boolean>>({});
  const [bangumiDraft, setBangumiDraft] = useState<PendingBangumiImport | null>(null);
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);
  const [reporting, setReporting] = useState(false);

  useEffect(() => {
    void ensureLibraryData();
    void loadCoverPreferences().catch(() => {});
  }, []);

  const log = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const [older, setOlder] = useState<FriendInteraction[]>([]);
  const [fetching, setFetching] = useState(false);
  const [readAttempt, setReadAttempt] = useState<string>();
  const [searched, setSearched] = useState('');
  const history = new Map<string, FriendInteraction[]>();
  const peers = new Map<string, ShareDialogFriend>();
  const seen = new Set<string>();
  for (const item of [...(inbox?.items ?? []), ...older]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const peer = item.direction === 'received' ? item.sender : item.recipient;
    if (!peers.has(peer.id)) peers.set(peer.id, peer);
    if (!history.has(peer.id)) history.set(peer.id, []);
    history.get(peer.id)!.push(item);
  }
  for (const friend of friends) peers.set(friend.id, friend);
  const active = peerId ? peers.get(peerId) : undefined;
  const lines = history.get(active?.id ?? '') ?? [];
  const hasMore = seen.size <= 10000 && seen.size < (inbox?.total ?? 0);
  const unreadFor = (id: string) => unreadForFriend(inbox, id, receiveInteractions);

  // Keep the page boundary intact when a new message pushes a line off page one.
  useEffect(() => {
    if (!inbox) {
      setOlder([]);
      return;
    }
    setOlder(previous => {
      if (!previous.length || !inbox.hasMore) return [];
      const head = new Set(inbox.items.map(item => item.id));
      return [...inbox.items, ...previous.filter(item => !head.has(item.id))].slice(0, inbox.total);
    });
  }, [inbox]);

  const loadOlder = useCallback(async () => {
    setFetching(true);
    try {
      const page = await api.friendsInteract('list', null, null, 'all', seen.size);
      setOlder(previous => [...(previous.length ? previous : inbox?.items ?? []), ...page.items]);
    } catch (cause) {
      toast(errorMessage(cause), { tone: 'error' });
    } finally {
      setFetching(false);
    }
  }, [inbox, seen.size, toast]);

  const searchKey = active && !lines.length && hasMore ? active.id + '/' + seen.size : '';
  useEffect(() => {
    if (!searchKey || loading || fetching || searched === searchKey) return;
    setSearched(searchKey);
    void loadOlder();
  }, [searchKey, loading, fetching, searched, loadOlder]);

  const latest = lines[0];

  // Account for the tabs, service notices and window resizing.
  useLayoutEffect(() => {
    const el = log.current;
    const chat = el?.parentElement;
    if (!el || !chat) return;
    const fit = () => {
      const height = window.innerHeight - chat.getBoundingClientRect().top - 24;
      chat.style.height = Math.max(200, Math.floor(height)) + 'px';
      if (followLatest.current && latest) el.scrollTop = el.scrollHeight;
    };
    fit();
    const observer = new ResizeObserver(fit);
    for (const sibling of Array.from(chat.parentElement?.children ?? [])) {
      if (sibling !== chat) observer.observe(sibling);
    }
    window.addEventListener('resize', fit);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [active?.id, error, receiveInteractions, latest]);

  const pending = active && inbox?.unreadByFriend[active.id] ? active.id + '/' + latest?.id : '';
  useEffect(() => {
    if (!pending) {
      setReadAttempt(undefined);
      return;
    }
    if (!active || !latest || loading || pending === readAttempt) return;
    setReadAttempt(pending);
    void interact.readFriend(active.id);
  }, [active, latest, pending, loading, readAttempt, interact]);

  useLayoutEffect(() => {
    followLatest.current = true;
  }, [peerId]);
  useLayoutEffect(() => {
    const el = log.current;
    if (el && (followLatest.current || latest?.direction === 'sent')) el.scrollTop = el.scrollHeight;
  }, [peerId, latest?.id, latest?.direction]);

  const olderButton = hasMore && (
    <Button variant="outline" size="sm" disabled={loading || fetching} loading={fetching} onClick={() => void loadOlder()}>
      {t('friends.interact.older')}
    </Button>
  );

  async function sendQuickReply(item: FriendInteraction, code: PhraseCode) {
    if (replyBusy[item.id]) return;
    setReplyBusy(current => ({ ...current, [item.id]: true }));
    try {
      await api.friendsInteractSend({
        target: item.sender.id,
        kind: 'phrase',
        phraseCode: code,
      });
      toast(t('friends.interact.replySent'));
      setExpandedReplies(current => ({ ...current, [item.id]: false }));
      await interact.refresh();
    } catch (cause) {
      toast(t('friends.interact.sendFailed', { error: errorMessage(cause) }), { tone: 'error' });
    } finally {
      setReplyBusy(current => ({ ...current, [item.id]: false }));
    }
  }

  async function addToWishlist(item: FriendInteraction) {
    const game = item.game;
    if (!game || addingIds[item.id]) return;
    const hasVndb = validVndbId(game.vndbId);
    const hasBangumi = validBangumiId(game.bangumiId);
    if (!hasVndb && !hasBangumi) {
      toast(t('friends.interact.addFailed', { error: t('friends.shareBlock.customGame') }), { tone: 'error' });
      return;
    }

    setAddingIds(current => ({ ...current, [item.id]: true }));
    try {
      let detail: MetadataDetail;
      if (hasVndb) {
        detail = await metadataDetailByIds({ vndbId: game.vndbId }, false);
      } else {
        try {
          detail = await metadataDetail('bangumi', game.bangumiId!, false);
        } catch {
          // 仅 Bangumi ID 且直接解析失败时，打开预填的导入确认弹窗供用户确认入库
          setBangumiDraft({
            initialQuery: game.title,
            draft: {
              title: game.title,
              originalTitle: game.originalTitle,
              developer: game.developer,
              status: 'wishlist',
              archived: true,
              installPath: '',
              exePath: null,
              coverPath: null,
              vndbId: null,
              bangumiId: game.bangumiId,
            },
          });
          toast(t('friends.interact.addBangumiOnly'));
          return;
        }
      }

      const resolvedTitle = titleFor(detail, 'zh') || detail.title || game.title;
      const draft: GameInput = {
        title: resolvedTitle,
        installPath: '',
        exePath: null,
        coverPath: null,
        status: 'wishlist',
        archived: true,
        vndbId: detail.vndbId ?? (hasVndb ? game.vndbId : null),
        bangumiId: detail.bangumiId ?? (hasBangumi ? game.bangumiId : null),
      };
      const fields = FIELD_ORDER.filter(field => hasFieldData(detail, field));
      const { game: created } = await createGameFromMetadata(
        draft,
        detail,
        fields,
        Boolean(detail.coverUrl?.trim()),
      );
      upsertCachedGame(created);
      void refreshLibraryData();
      setWishlistedIds(current => ({ ...current, [item.id]: true }));
      setExpandedReplies(current => ({ ...current, [item.id]: true }));
      toast(t('friends.interact.addedToWishlist', { title: created.title }));
    } catch (cause) {
      toast(t('friends.interact.addFailed', { error: errorMessage(cause) }), { tone: 'error' });
    } finally {
      setAddingIds(current => ({ ...current, [item.id]: false }));
    }
  }

  async function submitReport(input: { reason: ReportReason; detail: string }) {
    if (!reportTarget || reporting) return;
    setReporting(true);
    try {
      const result = await api.friendsReport({
        target: reportTarget.senderId,
        gameKey: reportTarget.gameKey,
        reason: input.reason,
        detail: input.detail || null,
        interactionId: reportTarget.interactionId,
      });
      setReportTarget(null);
      toast(result.duplicate ? t('friends.reportDuplicate') : t('friends.reportSubmitted'));
    } catch (cause) {
      toast(errorMessage(cause), { tone: 'error' });
    } finally {
      setReporting(false);
    }
  }

  return (
    <section aria-label={t('friends.interact.title')} className="friends-interact space-y-4">
      {!active && <div className="friends-interact-topbar">
        <div>
          <h2 className="text-xl font-semibold">{t('friends.interact.title')}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{t('friends.interact.subtitle')}</p>
        </div>
        <div className="friends-interact-actions">
          <span className="text-xs tabular-nums text-muted-foreground">
            {t('friends.interact.unreadCount', { count: unread })}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={loading || !inbox?.unread}
            onClick={() => void interact.readAll()}
          >
            <GeometryIcon name="check" className="size-3.5" />
            {t('friends.interact.markAllRead')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={loading}
            loading={loading}
            onClick={() => void interact.refresh()}
          >
            {t('friends.interact.refresh')}
          </Button>
          <Button size="sm" onClick={() => onOpenShare()}>
            <GeometryIcon name="friends" className="size-4" />
            {t('friends.interact.quickSend')}
          </Button>
        </div>
      </div>}

      {!receiveInteractions ? (
        <div role="status" className="rounded-xl border border-border bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground">
          {t('friends.interact.silenced')}
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="mailroom-error">
          {t('friends.interact.error', { error })}
        </div>
      ) : null}

      {!active ? (
        <div className="chat-list">
          {[...peers.values()].sort((a,b) => Number(!!unreadFor(b.id)) - Number(!!unreadFor(a.id))).map(peer => {
            const last = history.get(peer.id)?.[0];
            return <button type="button" key={peer.id} onClick={() => onSelect(peer.id)}>
              <FriendAvatar user={peer} />
              <span className="min-w-0 flex-1">
                <strong className="block truncate">{peer.nickname}</strong>
                <span className="block truncate text-sm text-muted-foreground">
                  {last ? <>{last.direction === 'sent' && t('friends.interact.me') + ' · '}
                    {last.game?.title || phraseLabel(last.phraseCode, t)}</> : '@' + peer.username}
                </span>
              </span>
              {last && <time className="text-xs text-muted-foreground">{formatStamp(last.createdAt)}</time>}
              {!!unreadFor(peer.id) && <Badge>{unreadFor(peer.id)}</Badge>}
              <span aria-hidden="true">›</span>
            </button>;
          })}
          {!peers.size && <p className="friends-empty">{loading ? t('friends.interact.loading') : t('friends.share.noFriends')}</p>}
        </div>
      ) : (
        <div className="friend-chat">
          <div className="chat-bar">
            <Button size="sm" variant="ghost" onClick={() => onSelect(null)}>‹ {t('friends.interact.title')}</Button>
            <Link className="truncate font-semibold" to={`/friends/${encodeURIComponent(active.id)}`}>{active.nickname}</Link>
            <Button size="sm" variant="ghost" loading={loading} onClick={() => void interact.refresh()}>{t('friends.interact.refresh')}</Button>
          </div>
          <div className="chat-log" ref={log} role="log" aria-label={active.nickname}
            onScroll={({currentTarget: el}) => {
              followLatest.current = el.scrollHeight - el.clientHeight - el.scrollTop < 48;
            }}>
          {hasMore && <div className="text-center">{olderButton}</div>}
          {!lines.length && <p className="py-12 text-center text-sm text-muted-foreground">
            {loading || fetching || hasMore ? t('friends.interact.loading') : t('friends.interact.emptyBody')}
          </p>}
          {[...lines].reverse().map(item => {
            const received = item.direction === 'received';
            const askRec = isAskForRecommendation(item);
            const phraseText = phraseLabel(item.phraseCode, t);
            const game = item.game;
            const matchedLocal = game ? matchLocalGame(game, localGames) : null;
            const fullLocal = matchedLocal ? localGames.find(row => row.id === matchedLocal.id) ?? null : null;
            const repliesOpen = Boolean(expandedReplies[item.id]);
            const sendingReply = Boolean(replyBusy[item.id]);
            const adding = Boolean(addingIds[item.id]);
            const justWishlisted = Boolean(wishlistedIds[item.id]);

            return (
              <article key={item.id} className="chat-message" data-side={item.direction}>
                <FriendAvatar user={item.sender} />
                <div className="chat-body">
                  <time dateTime={item.createdAt}>{formatStamp(item.createdAt)}</time>
                  <div className="chat-bubble">
                {item.kind === 'phrase' ? (
                  <div className="space-y-3">
                    <p className="chat-line text-foreground">
                      {phraseText}
                    </p>
                    {received ? (
                      <div className="flex flex-wrap items-center gap-2">
                        {askRec ? (
                          <Button
                            size="sm"
                            onClick={() => {
                              onOpenShare({ kind: 'game_share', lockedFriend: item.sender });
                            }}
                          >
                            {t('friends.interact.pushGame')}
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="outline"
                          aria-expanded={repliesOpen}
                          onClick={() => {
                            setExpandedReplies(current => ({ ...current, [item.id]: !current[item.id] }));
                          }}
                        >
                          {repliesOpen ? t('friends.interact.collapseReplies') : t('friends.interact.quickReply')}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : game ? (
                  <div className="space-y-3">
                    {phraseText ? (
                      <p className="chat-line font-medium text-foreground">
                        “{phraseText}”
                      </p>
                    ) : null}
                    <div className="friends-interact-game">
                      <div className="relative flex h-32 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
                        <InteractionCover
                          coverUrl={game.coverUrl}
                          localGame={fullLocal ? { id: fullLocal.id, coverPath: fullLocal.coverPath } : null}
                          title={game.title}
                          placeholder={t('friends.interact.noCover')}
                        />
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="break-words text-base font-semibold leading-snug">{game.title}</h3>
                          {matchedLocal ? <Badge variant="secondary">{t('friends.interact.inLibrary')}</Badge> : null}
                        </div>
                        {game.originalTitle && game.originalTitle !== game.title ? (
                          <p className="truncate text-xs text-muted-foreground">
                            {t('friends.interact.originalTitle')}: {game.originalTitle}
                          </p>
                        ) : null}
                        {game.developer ? (
                          <p className="truncate text-xs text-muted-foreground">
                            {t('friends.interact.developer')}: {game.developer}
                          </p>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          <span>
                            {t('friends.interact.status')}: <strong className="font-medium text-foreground">{statusLabel(game.status)}</strong>
                          </span>
                          <span>
                            {t('friends.interact.rating')}:{' '}
                            <strong className="font-medium tabular-nums text-foreground">
                              {game.rating === null ? t('friends.unrated') : `${formatRating(game.rating)} / 10`}
                            </strong>
                          </span>
                        </div>
                        {received ? (
                          <div className="mt-auto flex flex-wrap items-center gap-2 pt-1.5">
                            {matchedLocal ? (
                              <Link
                                to={`/library/${matchedLocal.id}`}
                                className={buttonClassName({ variant: 'default', size: 'sm' })}
                              >
                                {t('friends.interact.viewDetail')}
                              </Link>
                            ) : (
                              <Button
                                size="sm"
                                loading={adding}
                                disabled={adding}
                                onClick={() => void addToWishlist(item)}
                              >
                                {adding ? t('friends.interact.adding') : t('friends.interact.addToWishlist')}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              aria-expanded={repliesOpen}
                              onClick={() => {
                                setExpandedReplies(current => ({ ...current, [item.id]: !current[item.id] }));
                              }}
                            >
                              {repliesOpen ? t('friends.interact.collapseReplies') : t('friends.interact.quickReply')}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-muted-foreground hover:text-destructive"
                              onClick={() => setReportTarget({
                                interactionId: item.id,
                                senderId: item.sender.id,
                                username: item.sender.username,
                                nickname: item.sender.nickname,
                                gameKey: game.key,
                              })}
                            >
                              {t('friends.interact.report')}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ) : null}

                {received && repliesOpen ? (
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5">
                    <span className="mr-1 text-[11px] text-muted-foreground">{t('friends.interact.expandReplies')}:</span>
                    {SHARE_REPLY_CODES.map(code => (
                      <Button
                        key={code}
                        size="sm"
                        variant={justWishlisted && code === 'reply_wishlisted' ? 'default' : 'outline'}
                        disabled={sendingReply}
                        onClick={() => void sendQuickReply(item, code)}
                      >
                        {phraseLabel(code, t)}
                      </Button>
                    ))}
                  </div>
                ) : null}
                  </div>
                </div>
              </article>
            );
          })}
          </div>
          <div className="chat-tools">
            <Button size="sm" variant="outline" onClick={() => onOpenShare({kind:'phrase',lockedFriend:active})}>{t('friends.share.modePhrase')}</Button>
            <Button size="sm" onClick={() => onOpenShare({kind:'game_share',lockedFriend:active})}>{t('friends.share.modeGame')}</Button>
          </div>
        </div>
      )}
      {!active && olderButton}

      {bangumiDraft ? (
        <Suspense fallback={null}>
          <MetadataDialog
            open
            draft={bangumiDraft.draft}
            installPath=""
            initialQuery={bangumiDraft.initialQuery}
            autoSearchOnOpen
            onClose={() => setBangumiDraft(null)}
            onCreated={created => {
              upsertCachedGame(created);
              void refreshLibraryData();
              toast(t('friends.interact.addedToWishlist', { title: created.title }));
            }}
          />
        </Suspense>
      ) : null}

      <ReportDialog
        open={Boolean(reportTarget)}
        busy={reporting}
        defaultReason="cover"
        target={reportTarget ? { username: reportTarget.username, nickname: reportTarget.nickname } : null}
        onClose={() => setReportTarget(null)}
        onSubmit={input => void submitReport(input)}
      />
    </section>
  );
}
export default InteractPanel;
