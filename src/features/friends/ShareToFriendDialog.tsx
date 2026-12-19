import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/Toast';
import { useTranslate } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { formatRating } from '@/lib/rating';
import { matchesPinyinSearch } from '@/lib/pinyin-search';
import { useStatusLabel } from '@/features/i18n/status-label';
import { errorMessage } from '@/features/io/io';
import * as api from './api';
import { readFriendsSnapshot } from './model';
import { clearInteractionCache } from './interaction-model';
import { phraseLabel, phrasesByCategory, phrasesByKind } from './phrases';
import type { PhraseCode } from './phrases';
import { useFriendsStore } from './store';
import { FriendAvatar } from './FriendAvatar';
import { TitleBadges } from './TitleBadge';
import type { FriendTitle, InteractionKind, ShareableBlockReason, ShareableGame } from './types';

export interface ShareDialogFriend {
  id: string;
  username: string;
  nickname: string;
  avatar: number;
  titles?: FriendTitle[];
}

export interface ShareToFriendDialogProps {
  open: boolean;
  onClose: () => void;
  initialKind?: InteractionKind;
  lockedFriend?: ShareDialogFriend | null;
  initialGameId?: number | null;
  friends?: readonly ShareDialogFriend[];
  onSent?: (kind: InteractionKind, count: number) => void;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

export function shareBlockReasonText(reason: ShareableBlockReason | null, t: Translate): string {
  if (reason === 'custom_cover') return t('friends.shareBlock.customCover');
  if (reason === 'hidden') return t('friends.shareBlock.hidden');
  return t('friends.shareBlock.customGame');
}

const MAX_PICKER_GAMES = 200;

export function ShareToFriendDialog({
  open,
  onClose,
  initialKind,
  lockedFriend = null,
  initialGameId = null,
  friends: friendsProp,
  onSent,
}: ShareToFriendDialogProps) {
  const t = useTranslate();
  const statusLabel = useStatusLabel();
  const toast = useToast();
  const accountId = useFriendsStore(s => s.status?.account?.id ?? null);

  const [kind, setKind] = useState<InteractionKind>(initialKind ?? (initialGameId ? 'game_share' : 'phrase'));
  const [selectedFriends, setSelectedFriends] = useState<string[]>([]);
  const [friendQuery, setFriendQuery] = useState('');
  const [loadedFriends, setLoadedFriends] = useState<ShareDialogFriend[]>([]);
  const [friendsLoading, setFriendsLoading] = useState(false);

  const [phraseCode, setPhraseCode] = useState<PhraseCode | null>(null);
  const [recCode, setRecCode] = useState<PhraseCode | null>(null);

  const [games, setGames] = useState<ShareableGame[]>([]);
  const [gamesLoading, setGamesLoading] = useState(false);
  const [gamesError, setGamesError] = useState('');
  const [gameQuery, setGameQuery] = useState('');
  const [showBlocked, setShowBlocked] = useState(false);
  const [selectedGameId, setSelectedGameId] = useState<number | null>(initialGameId);

  const [sending, setSending] = useState(false);
  const [submitError, setSubmitError] = useState('');

  useEffect(() => {
    if (!open) return;
    setKind(initialKind ?? (initialGameId ? 'game_share' : 'phrase'));
    setSelectedFriends(lockedFriend ? [lockedFriend.id] : []);
    setFriendQuery('');
    setPhraseCode(null);
    setRecCode(null);
    setGameQuery('');
    setShowBlocked(false);
    setSelectedGameId(initialGameId ?? null);
    setSending(false);
    setSubmitError('');
  }, [open, initialKind, lockedFriend, initialGameId]);

  // Load shareable games from Rust (authoritative custom cover / custom game / hidden check).
  useEffect(() => {
    if (!open || !accountId) {
      setGames([]);
      setGamesError('');
      setGamesLoading(false);
      return;
    }
    let alive = true;
    setGamesLoading(true);
    setGamesError('');
    void api.friendsShareableGames()
      .then(list => {
        if (!alive) return;
        setGames(list);
      })
      .catch(cause => {
        if (!alive) return;
        setGamesError(errorMessage(cause));
      })
      .finally(() => {
        if (alive) setGamesLoading(false);
      });
    return () => { alive = false; };
  }, [open, accountId]);

  // Load friend directory if caller didn't pass it (e.g. Library / Detail entry points).
  useEffect(() => {
    if (!open || lockedFriend || friendsProp !== undefined || !accountId) {
      setLoadedFriends([]);
      setFriendsLoading(false);
      return;
    }
    const cached = readFriendsSnapshot(accountId);
    if (cached) {
      setLoadedFriends(cached.friends);
      setFriendsLoading(false);
      return;
    }
    let alive = true;
    setFriendsLoading(true);
    void api.friendsSnapshot(null)
      .then(snapshot => {
        if (!alive || snapshot.unchanged) return;
        setLoadedFriends(snapshot.friends);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setFriendsLoading(false);
      });
    return () => { alive = false; };
  }, [open, lockedFriend, friendsProp, accountId]);

  const friendList = useMemo(
    () => (lockedFriend ? [lockedFriend] : friendsProp ?? loadedFriends),
    [lockedFriend, friendsProp, loadedFriends],
  );

  const filteredFriends = useMemo(() => {
    const term = friendQuery.trim().replace(/^@/, '').toLocaleLowerCase();
    if (!term) return friendList;
    return friendList.filter(friend =>
      friend.nickname.toLocaleLowerCase().includes(term)
      || friend.username.toLocaleLowerCase().includes(term),
    );
  }, [friendList, friendQuery]);

  const shareableCount = useMemo(
    () => games.filter(game => game.shareable).length,
    [games],
  );

  const filteredGames = useMemo(() => {
    const needle = gameQuery.trim();
    const lowered = needle.toLocaleLowerCase();
    return games.filter(game => {
      if (!showBlocked && !game.shareable) return false;
      if (!needle) return true;
      if (game.title.toLocaleLowerCase().includes(lowered)) return true;
      if (game.originalTitle?.toLocaleLowerCase().includes(lowered)) return true;
      if (game.developer?.toLocaleLowerCase().includes(lowered)) return true;
      if (matchesPinyinSearch(game.title, needle)) return true;
      if (game.originalTitle && matchesPinyinSearch(game.originalTitle, needle)) return true;
      return false;
    });
  }, [games, showBlocked, gameQuery]);

  const visibleGames = useMemo(() => filteredGames.slice(0, MAX_PICKER_GAMES), [filteredGames]);

  const lockedGame = useMemo(
    () => (initialGameId ? games.find(game => game.id === initialGameId) ?? null : null),
    [games, initialGameId],
  );

  const selectedGame = useMemo(
    () => (selectedGameId ? games.find(game => game.id === selectedGameId) ?? null : null),
    [games, selectedGameId],
  );

  const askPhrases = useMemo(() => phrasesByCategory('ask'), []);
  const replyPhrases = useMemo(() => phrasesByCategory('reply'), []);
  const pingPhrases = useMemo(() => phrasesByCategory('ping'), []);
  const recPhrases = useMemo(() => phrasesByKind('game_share'), []);

  const toggleFriend = (id: string) => {
    setSubmitError('');
    setSelectedFriends(current => (
      current.includes(id) ? current.filter(item => item !== id) : [...current, id]
    ));
  };

  const lockedGameBlocked = Boolean(initialGameId && !gamesLoading && (!lockedGame || !lockedGame.shareable));
  const submitDisabled = sending || !accountId || (kind === 'game_share' && (gamesLoading || lockedGameBlocked));

  async function handleSubmit() {
    if (sending) return;
    setSubmitError('');

    const targets = lockedFriend ? [lockedFriend.id] : selectedFriends;
    if (!targets.length) {
      setSubmitError(t('friends.share.pickFriend'));
      return;
    }

    if (kind === 'phrase') {
      if (!phraseCode) {
        setSubmitError(t('friends.share.choosePhrase'));
        return;
      }
    } else {
      if (!selectedGame) {
        setSubmitError(initialGameId ? t('friends.share.noGameSelected') : t('friends.share.chooseGame'));
        return;
      }
      if (!selectedGame.shareable) {
        setSubmitError(t('friends.share.cannotShare'));
        return;
      }
    }

    setSending(true);
    let succeeded = 0;
    let firstFailure = '';
    for (const target of targets) {
      try {
        await api.friendsInteractSend({
          target,
          kind,
          phraseCode: kind === 'phrase' ? phraseCode : recCode,
          gameId: kind === 'game_share' ? selectedGame!.id : null,
        });
        succeeded += 1;
      } catch (cause) {
        if (!firstFailure) firstFailure = errorMessage(cause);
      }
    }
    setSending(false);

    if (succeeded > 0) {
      if (accountId) clearInteractionCache(accountId);
      onSent?.(kind, succeeded);
      const successMsg = kind === 'phrase'
        ? t('friends.share.sentPhrase')
        : t('friends.share.sentGame', { count: succeeded });
      toast(successMsg);
      if (!firstFailure) {
        onClose();
        return;
      }
    }

    if (firstFailure) {
      const msg = t('friends.interact.sendFailed', { error: firstFailure });
      setSubmitError(msg);
      toast(msg, { tone: 'error' });
    }
  }

  return (
    <Dialog
      open={open}
      onClose={sending ? () => {} : onClose}
      title={lockedFriend ? t('friends.share.toFriend', { name: lockedFriend.nickname }) : t('friends.share.title')}
      className="sm:max-w-2xl" workspaceSize="large"
      footer={
        <>
          <div className="mr-auto min-w-0 flex-1" aria-live="polite">
            <p className="text-xs text-muted-foreground">{t('friends.interact.preview')}</p>
            <div className="mt-1 w-fit max-w-full rounded-xl rounded-tr-sm bg-[#a9ed87] px-3 py-2 text-sm text-[#202329]">
              {kind === 'phrase' ? (phraseCode ? phraseLabel(phraseCode, t) : t('friends.share.choosePhrase')) : <>
                {recCode && <p>{phraseLabel(recCode, t)}</p>}
                <strong className="block truncate">{selectedGame?.title ?? t('friends.share.chooseGame')}</strong>
                {selectedGame && <span className="text-xs">{statusLabel(selectedGame.status)} {selectedGame.rating !== null && formatRating(selectedGame.rating) + ' / 10'}</span>}
              </>}
            </div>
          </div>
          <Button type="button" variant="outline" onClick={onClose} disabled={sending}>
            {t('common.cancel')}
          </Button>
          <Button type="button" loading={sending} disabled={submitDisabled} onClick={() => void handleSubmit()}>
            {sending
              ? t('friends.share.sending')
              : kind === 'phrase'
                ? t('friends.share.sendPhrase')
                : t('friends.share.sendGame')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div role="tablist" className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-muted/40 p-1">
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'phrase'}
            disabled={sending}
            onClick={() => { setKind('phrase'); setSubmitError(''); }}
            className={cn(
              'rounded-lg px-3 py-2 text-xs font-medium transition',
              kind === 'phrase'
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t('friends.share.modePhrase')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'game_share'}
            disabled={sending}
            onClick={() => { setKind('game_share'); setSubmitError(''); }}
            className={cn(
              'rounded-lg px-3 py-2 text-xs font-medium transition',
              kind === 'game_share'
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t('friends.share.modeGame')}
          </button>
        </div>

        {/* 好友选择区 */}
        {lockedFriend ? (
          <div className="flex items-center gap-3 rounded-xl border border-border bg-muted/30 px-3 py-2.5">
            <FriendAvatar user={lockedFriend} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate font-medium">{lockedFriend.nickname}</span>
                <TitleBadges titles={lockedFriend.titles} />
              </div>
              <p className="truncate text-xs text-muted-foreground">@{lockedFriend.username}</p>
            </div>
          </div>
        ) : (
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-muted-foreground">{t('friends.share.chooseFriends')}</h3>
              {selectedFriends.length > 0 ? (
                <Badge variant="secondary">{selectedFriends.length}</Badge>
              ) : null}
            </div>
            {friendsLoading ? (
              <p className="text-xs text-muted-foreground">{t('friends.loading')}</p>
            ) : !friendList.length ? (
              <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                {t('friends.share.noFriends')}
              </p>
            ) : (
              <>
                <Input
                  aria-label={t('friends.share.friendSearch')}
                  placeholder={t('friends.share.friendSearch')}
                  value={friendQuery}
                  onChange={e => setFriendQuery(e.target.value)}
                  disabled={sending}
                />
                {!filteredFriends.length ? (
                  <p className="py-2 text-xs text-muted-foreground">{t('friends.share.noFriendMatch')}</p>
                ) : (
                  <div className="grid max-h-40 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
                    {filteredFriends.map(friend => {
                      const checked = selectedFriends.includes(friend.id);
                      return (
                        <label
                          key={friend.id}
                          className={cn(
                            'flex cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-2 text-xs transition',
                            checked ? 'border-primary/50 bg-primary/8' : 'border-border hover:bg-muted/50',
                          )}
                        >
                          <input
                            type="checkbox"
                            className="accent-primary"
                            checked={checked}
                            disabled={sending}
                            onChange={() => toggleFriend(friend.id)}
                          />
                          <FriendAvatar user={friend} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1">
                              <span className="truncate font-medium">{friend.nickname}</span>
                              <TitleBadges titles={friend.titles} />
                            </div>
                            <p className="truncate text-[11px] text-muted-foreground">@{friend.username}</p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </section>
        )}

        {/* 模式一：固定短句 */}
        {kind === 'phrase' ? (
          <section key="phrase" className="motion-safe:animate-fade-in space-y-3" aria-label={t('friends.share.phraseSection')}>
            <h3 className="text-xs font-semibold text-muted-foreground">{t('friends.share.phraseSection')}</h3>
            {(
              [
                [t('friends.share.groupAsk'), askPhrases],
                [t('friends.share.groupReply'), replyPhrases],
                [t('friends.share.groupPing'), pingPhrases],
              ] as const
            ).map(([groupLabel, entries]) => (
              <div key={groupLabel} className="space-y-1.5">
                <p className="text-[11px] font-medium text-muted-foreground">{groupLabel}</p>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={groupLabel}>
                  {entries.map(entry => {
                    const active = phraseCode === entry.code;
                    return (
                      <button
                        key={entry.code}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={sending}
                        onClick={() => { setPhraseCode(entry.code); setSubmitError(''); }}
                        className={cn(
                          'rounded-full border px-3 py-1.5 text-xs transition',
                          active
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'border-border bg-background/60 text-foreground hover:bg-muted',
                        )}
                      >
                        {t(entry.key)}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </section>
        ) : (
          /* 模式二：推荐游戏 */
          <section key="game" className="motion-safe:animate-fade-in space-y-3">
            {initialGameId ? (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-muted-foreground">{t('friends.share.selectedGame')}</h3>
                {gamesLoading ? (
                  <p className="text-xs text-muted-foreground">{t('friends.interact.loading')}</p>
                ) : gamesError ? (
                  <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                    {gamesError}
                  </p>
                ) : lockedGame ? (
                  <div className="space-y-2 rounded-xl border border-border bg-muted/25 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-foreground">{lockedGame.title}</p>
                      <Badge variant="secondary">{statusLabel(lockedGame.status)}</Badge>
                    </div>
                    {lockedGame.originalTitle && lockedGame.originalTitle !== lockedGame.title ? (
                      <p className="text-xs text-muted-foreground">{lockedGame.originalTitle}</p>
                    ) : null}
                    <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                      {lockedGame.developer ? <span>{lockedGame.developer}</span> : null}
                      {lockedGame.rating !== null ? (
                        <span>{t('friends.interact.rating')}: {formatRating(lockedGame.rating)} / 10</span>
                      ) : null}
                    </div>
                    {!lockedGame.shareable ? (
                      <p role="alert" className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                        {t('friends.share.unshareable', { reason: shareBlockReasonText(lockedGame.blockReason, t) })}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <p role="alert" className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {t('friends.share.cannotShare')}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-muted-foreground">{t('friends.share.gameSection')}</h3>
                <Input
                  aria-label={t('friends.share.gameSearch')}
                  placeholder={t('friends.share.gameSearch')}
                  value={gameQuery}
                  onChange={e => setGameQuery(e.target.value)}
                  disabled={sending || gamesLoading}
                />
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={showBlocked}
                    disabled={sending || gamesLoading}
                    onChange={e => setShowBlocked(e.target.checked)}
                  />
                  <span>{t('friends.share.showBlocked')}</span>
                </label>

                {gamesLoading ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">{t('friends.interact.loading')}</p>
                ) : gamesError ? (
                  <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                    {gamesError}
                  </p>
                ) : !showBlocked && shareableCount === 0 ? (
                  <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    {t('friends.share.noShareable')}
                  </p>
                ) : !visibleGames.length ? (
                  <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    {t('friends.share.noGameMatch')}
                  </p>
                ) : (
                  <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1" role="radiogroup" aria-label={t('friends.share.gameSection')}>
                    {visibleGames.map(game => {
                      const active = selectedGameId === game.id;
                      const blocked = !game.shareable;
                      return (
                        <button
                          key={game.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={sending || blocked}
                          onClick={() => { setSelectedGameId(game.id); setSubmitError(''); }}
                          className={cn(
                            'flex w-full items-start justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition',
                            active ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted/50',
                            blocked && 'cursor-not-allowed opacity-55 hover:bg-transparent',
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium text-foreground">{game.title}</p>
                            {game.originalTitle && game.originalTitle !== game.title ? (
                              <p className="truncate text-[11px] text-muted-foreground">{game.originalTitle}</p>
                            ) : null}
                            {blocked ? (
                              <p className="mt-0.5 text-[11px] text-destructive">
                                {shareBlockReasonText(game.blockReason, t)}
                              </p>
                            ) : game.developer ? (
                              <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{game.developer}</p>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Badge variant="secondary">{statusLabel(game.status)}</Badge>
                            {game.rating !== null ? (
                              <span className="tabular-nums text-[11px] text-muted-foreground">
                                {formatRating(game.rating)}
                              </span>
                            ) : null}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* 可选固定推荐附言（仅 rec_*，绝无自由文本输入） */}
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-muted-foreground">{t('friends.share.noteSection')}</p>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('friends.share.noteSection')}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={recCode === null}
                  disabled={sending}
                  onClick={() => setRecCode(null)}
                  className={cn(
                    'rounded-full border px-3 py-1.5 text-xs transition',
                    recCode === null
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background/60 text-foreground hover:bg-muted',
                  )}
                >
                  {t('friends.share.noteNone')}
                </button>
                {recPhrases.map(entry => {
                  const active = recCode === entry.code;
                  return (
                    <button
                      key={entry.code}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={sending}
                      onClick={() => setRecCode(entry.code)}
                      className={cn(
                        'rounded-full border px-3 py-1.5 text-xs transition',
                        active
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border bg-background/60 text-foreground hover:bg-muted',
                      )}
                    >
                      {t(entry.key)}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        )}

        {submitError ? (
          <p role="alert" className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {submitError}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
export default ShareToFriendDialog;
