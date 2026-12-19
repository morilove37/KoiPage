import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Button } from '@/components/ui/button';
import { CoverImage } from '@/components/ui/cover-image';
import { Dialog } from '@/components/ui/dialog';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import { useAnnouncementStore } from '@/features/announcements/store';
import { useUpdateStore } from '@/lib/updater';
import { useTranslate } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  CELEBRATION_ARTWORK_ALT, CELEBRATION_ARTWORK_PATH, CELEBRATION_ARTWORK_RETRY_DELAYS_MS,
  celebrationArtworkRetryDelay, celebrationArtworkSrc,
} from './artwork';
import { birthdaysList } from './io';
import { birthdayDate, buildBirthdayEntries, localBirthdayDate, shouldObserveBirthdayDialogs } from './model';
import type { BirthdayEntry } from './model';
import type { BirthdayCharacter } from './types';
import { useLocalBirthdayDay } from './useBirthdays';
import {
  dismissBirthdayCelebration, initializeBirthdayReminder, showBirthdayCelebration, useBirthdayReminderStore,
} from './reminder-store';

const OTHER_DIALOG = '[role="dialog"]:not(.birthday-celebration-dialog)';

/**
 * Birthday greetings yield to startup announcements and any user-initiated modal.
 *
 * The observer is attached only while `enabled` is true — i.e. only while this
 * app has mounted a celebration that could still be pending or on screen.
 * Everywhere else (unrelated pages, reminders off, nobody celebrating today)
 * observing the whole body subtree on every DOM mutation would be pure waste.
 */
export function useOtherDialogOpen(enabled: boolean) {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const update = () => setBlocked(Boolean(document.querySelector(OTHER_DIALOG)));
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['role'] });
    update();
    return () => observer.disconnect();
  }, [enabled]);
  return enabled && blocked;
}

function useCachedBirthdayCharacters() {
  const [characters, setCharacters] = useState<BirthdayCharacter[]>([]);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    let alive = true;
    let sequence = 0;
    const refresh = async () => {
      const request = ++sequence;
      try {
        const snapshot = await birthdaysList();
        if (alive && request === sequence) setCharacters(snapshot.characters);
      } catch (cause) { console.warn('[birthday-reminder] cached characters:', cause); }
    };
    const wake = () => {
      const next = document.visibilityState === 'visible';
      setVisible(next);
      if (next) void refresh();
    };
    let unlisten: (() => void) | undefined;
    void listen('birthdays-updated', () => { if (alive) void refresh(); })
      .then(remove => { if (alive) unlisten = remove; else remove(); })
      .catch(() => {});
    void refresh();
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      alive = false; sequence++;
      unlisten?.();
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, []);
  return { characters, visible };
}

function CelebrationArtwork({ retryButtonRef }: { retryButtonRef: RefObject<HTMLButtonElement> }) {
  const [phase, setPhase] = useState<'loading' | 'loaded' | 'retrying' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [cycle, setCycle] = useState(0);
  const imgRef = useRef<HTMLImageElement>(null);
  const retryTimer = useRef<number | null>(null);
  const handledErrorFor = useRef<number | null>(null);
  const totalAttempt = cycle * (CELEBRATION_ARTWORK_RETRY_DELAYS_MS.length + 1) + attempt;
  const origin = typeof window !== 'undefined' ? window.location.origin : null;
  const src = celebrationArtworkSrc(totalAttempt, origin);

  const handleError = useCallback((failedTotal: number, failedAttempt: number) => {
    if (handledErrorFor.current === failedTotal) return;
    handledErrorFor.current = failedTotal;
    const delay = celebrationArtworkRetryDelay(failedAttempt);
    if (delay === null) {
      setPhase('failed');
      return;
    }
    setPhase('retrying');
    if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
    retryTimer.current = window.setTimeout(() => {
      retryTimer.current = null;
      setAttempt(current => current + 1);
      setPhase('loading');
    }, delay);
  }, []);

  const retryNow = useCallback(() => {
    if (retryTimer.current !== null) {
      window.clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    handledErrorFor.current = null;
    setAttempt(0);
    setCycle(current => current + 1);
    setPhase('loading');
  }, []);

  useLayoutEffect(() => {
    if (phase !== 'loading') return;
    const img = imgRef.current;
    if (!img || !img.complete) return;
    if (img.naturalWidth > 0) setPhase('loaded');
    else handleError(totalAttempt, attempt);
  }, [phase, totalAttempt, attempt, handleError]);

  useEffect(() => () => {
    if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
  }, []);

  useEffect(() => {
    if (phase !== 'failed') return;
    const recover = () => {
      if (document.visibilityState === 'visible') retryNow();
    };
    window.addEventListener('online', recover);
    window.addEventListener('focus', recover);
    document.addEventListener('visibilitychange', recover);
    return () => {
      window.removeEventListener('online', recover);
      window.removeEventListener('focus', recover);
      document.removeEventListener('visibilitychange', recover);
    };
  }, [phase, retryNow]);

  return <div className="relative flex h-48 w-full items-center justify-center md:h-56">
    {phase === 'loading' || phase === 'loaded' ? <img
      ref={imgRef}
      key={src}
      src={src}
      alt={CELEBRATION_ARTWORK_ALT}
      width={256}
      height={256}
      decoding="async"
      draggable={false}
      onLoad={event => {
        if (event.currentTarget.naturalWidth > 0) setPhase('loaded');
        else handleError(totalAttempt, attempt);
      }}
      onError={() => handleError(totalAttempt, attempt)}
      className={cn('h-full w-full object-contain transition-opacity duration-150', phase === 'loaded' ? 'opacity-100' : 'opacity-0')}
    /> : <div role="img" aria-label={CELEBRATION_ARTWORK_ALT} className="flex flex-col items-center justify-center gap-2 text-center">
      <GeometryIcon name="cake" className={cn('size-8', phase === 'failed' ? 'text-primary/70' : 'text-primary/45')} />
      <p className="text-xs text-muted-foreground">{phase === 'failed' ? '立绘暂时未能加载' : '正在加载立绘…'}</p>
      {phase === 'failed' ? <Button ref={retryButtonRef} type="button" size="sm" variant="outline" onClick={retryNow}>重新加载</Button> : null}
    </div>}
  </div>;
}

export function BirthdayCelebrationView({ entries, now, onClose, error }: {
  entries: BirthdayEntry[]; now: Date; onClose: () => void; error?: string | null;
}) {
  const t = useTranslate();
  const closeButton = useRef<HTMLButtonElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const characterList = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    closeButton.current?.focus();
    return () => {
      if (!document.querySelector(OTHER_DIALOG) && previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  const single = entries.length === 1;
  return <div onKeyDownCapture={event => {
    if (event.key === 'Tab') {
      event.preventDefault();
      // Keep the scrollable list, optional artwork retry, and dismissal button reachable.
      const candidates: (HTMLElement | null)[] = [characterList.current, retryButton.current, closeButton.current];
      const stops = candidates.filter((element): element is HTMLElement => Boolean(element?.isConnected));
      if (stops.length === 0) return;
      const index = stops.indexOf(document.activeElement as HTMLElement);
      const next = index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
      stops[next]?.focus();
    }
  }}>
    <Dialog open onClose={onClose} title="生日快乐" className="birthday-celebration-dialog max-w-3xl"
      description={`${now.getMonth() + 1} 月 ${now.getDate()} 日 · 今日寿星`}
      footer={<div className="flex w-full flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">{t("birthday.celebration.hint")}</p>
        <Button ref={closeButton} type="button" onClick={onClose}>生日快乐！</Button>
      </div>}>
      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_220px] md:items-center">
        <section aria-label="今日生日角色" className="min-w-0">
          <p className="text-xs font-medium tracking-wider text-primary">为喜欢的角色，留住特别的一天</p>
          <h3 className="mt-2 break-words text-xl font-semibold leading-relaxed">
            {single ? `${entries[0].character.name}，生日快乐！` : `今天有 ${entries.length} 位角色生日，一起送上祝福吧！`}
          </h3>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">愿新的一岁，也有温暖的故事相伴。</p>
          <ul ref={characterList} tabIndex={0} aria-label="今日寿星列表" className="mt-4 max-h-[44vh] space-y-3 overflow-y-auto rounded-xl pr-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {entries.map(({ character, observed }) => <li key={character.id} className="flex min-w-0 items-center gap-4 rounded-xl border border-border bg-background/60 p-3">
              <div className={cn('shrink-0 overflow-hidden rounded-lg bg-primary/10', single ? 'h-40 w-28' : 'h-28 w-20')}>
                <CoverImage path={character.avatarPath} alt={character.name} className="h-full w-full object-cover object-top" fallbackText={character.name.slice(0, 1)} />
              </div>
              <div className="min-w-0 space-y-1.5">
                <p className="break-words text-base font-semibold">{character.name}</p>
                {character.originalName && character.originalName !== character.name ? <p className="break-words text-xs text-muted-foreground">{character.originalName}</p> : null}
                <p className="text-xs font-medium text-primary">{birthdayDate(character)} · 今天生日</p>
                <p className="break-words text-xs leading-relaxed text-muted-foreground">{character.games.map(game => game.title).join(' / ')}</p>
                {observed ? <p className="text-[11px] text-muted-foreground">原生日 2 月 29 日，平年于 3 月 1 日庆祝。</p> : null}
              </div>
            </li>)}
          </ul>
        </section>
        <aside className="flex flex-col items-center justify-center rounded-2xl border border-primary/10 bg-gradient-to-br from-primary/5 via-card to-rose-500/10 p-3">
          <CelebrationArtwork retryButtonRef={retryButton} />
          <p className="mt-2 text-center text-sm font-medium text-primary">生日快乐，一起庆祝吧！</p>
        </aside>
      </div>
      {error ? <p role="status" className="mt-3 text-xs text-destructive">{error}，可在设置中重试。</p> : null}
    </Dialog>
  </div>;
}

export function BirthdayCelebrationDialog() {
  const now = useLocalBirthdayDay();
  const day = localBirthdayDate(now);
  const { characters, visible } = useCachedBirthdayCharacters();
  const state = useBirthdayReminderStore();
  const announcementBusy = useAnnouncementStore(s => s.loading || s.queue.length > 0 || s.manual !== null);
  const updating = useUpdateStore(s => s.startupPending || s.status === 'checking' || s.dialogOpen);
  const today = useMemo(() => buildBirthdayEntries(characters.filter(c => c.games.length > 0), now, 0), [characters, now]);
  // On-demand observer: only a loaded, enabled reminder with a birthday today
  // that is still pending (or currently presented) needs dialog mutation tracking.
  const observeDialogs = shouldObserveBirthdayDialogs({
    loading: state.loading,
    enabled: state.preferences?.enabled ?? false,
    hasToday: today.length > 0,
    lastShownDate: state.preferences?.lastShownDate ?? null,
    activeDate: state.activeDate,
    day,
  });
  const otherDialog = useOtherDialogOpen(observeDialogs);
  const blocked = announcementBusy || updating || otherDialog || !visible;

  useEffect(() => { void initializeBirthdayReminder(); }, []);
  useEffect(() => {
    if (!state.preferences?.enabled || today.length === 0) return;
    // Warm the illustration cache as soon as a birthday is known, even before
    // other startup dialogs finish or the daily record commits.
    const preload = new Image();
    preload.decoding = 'async';
    preload.src = CELEBRATION_ARTWORK_PATH;
  }, [state.preferences?.enabled, today.length]);
  useEffect(() => {
    if (state.activeDate && state.activeDate !== day) dismissBirthdayCelebration();
    if (!blocked && !state.loading && document.visibilityState === 'visible' && !document.querySelector(OTHER_DIALOG)) {
      showBirthdayCelebration(characters, now);
    }
  }, [blocked, characters, now, day, state.loading, state.preferences?.enabled, state.activeDate]);

  if (blocked || !state.preferences?.enabled || state.activeDate !== day || today.length === 0) return null;
  return <BirthdayCelebrationView entries={today} now={now} error={state.error} onClose={() => {
    // A newly opened higher-priority modal must own its Escape key.
    if (!document.querySelector(OTHER_DIALOG)) dismissBirthdayCelebration();
  }} />;
}
