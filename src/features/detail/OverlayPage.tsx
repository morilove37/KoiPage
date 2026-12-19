import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useToast } from '@/components/Toast';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { errorMessage } from '@/features/io/io';
import { GuidePanel } from '@/features/detail/GuidePanel';
import RoutePanel from '@/features/detail/RoutePanel';
import { NotesViewer } from '@/features/detail/NotesViewer';
import { gameGet, gameUpdate, initDatabase } from '@/lib/db';
import { useTranslate } from '@/lib/i18n';
import { invoke } from '@/lib/logging';
import { cn } from '@/lib/utils';
import type { GameDetail } from '@/types/game';

type OverlayTab = 'guide' | 'routes' | 'notes';

const OVERLAY_OPACITY_KEY = 'koipage.overlay.opacity';

function readOpacity(): number {
  try {
    const raw = Number(localStorage.getItem(OVERLAY_OPACITY_KEY));
    if (Number.isFinite(raw) && raw >= 0.35 && raw <= 1) return raw;
  } catch {
    // ignore
  }
  return 0.92;
}

function normalizeTab(raw: string | null | undefined): OverlayTab {
  if (raw === 'routes' || raw === 'notes') return raw;
  return 'guide';
}

export default function OverlayPage() {
  const { id } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const t = useTranslate();
  const toast = useToast();

  const [gameId, setGameId] = useState<number>(() => Number(id) || 0);
  const [tab, setTab] = useState<OverlayTab>(() => normalizeTab(searchParams.get('tab')));
  const [game, setGame] = useState<GameDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [opacity, setOpacity] = useState<number>(() => readOpacity());
  const [pinned, setPinned] = useState(true);
  const [backingUp, setBackingUp] = useState(false);

  const [editingNotes, setEditingNotes] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);

  useEffect(() => {
    const parsed = Number(id) || 0;
    if (parsed > 0) setGameId(parsed);
  }, [id]);

  useEffect(() => {
    setTab(normalizeTab(searchParams.get('tab')));
  }, [searchParams]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen<{ gameId: number; tab?: string }>('overlay-navigate', ({ payload }) => {
      if (!alive) return;
      if (payload.gameId > 0) setGameId(payload.gameId);
      if (payload.tab) setTab(normalizeTab(payload.tab));
    }).then((stop) => {
      if (alive) unlisten = stop;
      else stop();
    }).catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const loadSeq = useRef(0);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const loadGame = useCallback(async (targetId: number) => {
    if (targetId <= 0) return;
    const requestId = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      await initDatabase();
      const detail = await gameGet(targetId);
      if (!aliveRef.current || requestId !== loadSeq.current) return;
      setGame(detail);
      setNotesDraft(detail.notes ?? '');
      setEditingNotes(false);
    } catch (cause) {
      if (!aliveRef.current || requestId !== loadSeq.current) return;
      setError(errorMessage(cause));
    } finally {
      if (aliveRef.current && requestId === loadSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGame(gameId);
  }, [gameId, loadGame]);

  const changeTab = (next: OverlayTab) => {
    setTab(next);
    setSearchParams({ tab: next }, { replace: true });
  };

  const changeOpacity = (next: number) => {
    const clamped = Math.max(0.35, Math.min(1, next));
    setOpacity(clamped);
    try {
      localStorage.setItem(OVERLAY_OPACITY_KEY, String(clamped));
    } catch {
      // ignore
    }
    void invoke('overlay_set_opacity', { opacity: clamped }).catch(() => {});
  };

  const togglePin = () => {
    const next = !pinned;
    setPinned(next);
    void invoke('overlay_set_always_on_top', { alwaysOnTop: next }).catch(() => {});
  };

  const quickBackup = async () => {
    if (!game || backingUp) return;
    setBackingUp(true);
    try {
      await invoke('save_backup_create', { gameId: game.id });
      toast(t('overlay.saveBackupSuccess'));
    } catch (cause) {
      toast(errorMessage(cause));
    } finally {
      setBackingUp(false);
    }
  };

  const saveNotes = async () => {
    if (!game || savingNotes) return;
    setSavingNotes(true);
    try {
      const updated = await gameUpdate(game.id, { notes: notesDraft.trim() ? notesDraft : null });
      setGame((prev) => (prev ? { ...prev, notes: updated.notes } : prev));
      setEditingNotes(false);
      toast(t('overlay.notesSaved'));
    } catch (cause) {
      toast(errorMessage(cause));
    } finally {
      setSavingNotes(false);
    }
  };

  const bindTwodfan = async (subjectId: string) => {
    if (!game) return;
    try {
      const clean = subjectId.trim() || null;
      const updated = await gameUpdate(game.id, { twodfanId: clean });
      setGame((prev) => (prev ? { ...prev, twodfanId: updated.twodfanId } : prev));
    } catch (cause) {
      toast(errorMessage(cause));
    }
  };

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      <header
        data-tauri-drag-region
        onMouseDown={(event) => {
          if (event.button !== 0 || !isTauri()) return;
          const target = event.target instanceof Element ? event.target : null;
          if (target?.closest('button, input, label, a, select, textarea')) return;
          void getCurrentWindow().startDragging().catch(() => {});
        }}
        className="flex shrink-0 cursor-move select-none items-center justify-between gap-2 border-b border-border bg-card/90 px-3 py-2"
      >
        <div data-tauri-drag-region className="min-w-0 flex-1">
          <p data-tauri-drag-region className="truncate text-xs font-semibold">
            {game ? game.title : t('overlay.title')}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <label className="flex items-center gap-1 text-[10px] text-muted-foreground" title={t('overlay.opacity')}>
            <span>{Math.round(opacity * 100)}%</span>
            <input
              type="range"
              min={35}
              max={100}
              value={Math.round(opacity * 100)}
              onChange={(event) => changeOpacity(Number(event.target.value) / 100)}
              className="h-1.5 w-14 cursor-pointer accent-primary"
              aria-label={t('overlay.opacity')}
            />
          </label>
          <Button
            type="button"
            size="sm"
            variant={pinned ? 'secondary' : 'ghost'}
            className="h-6 px-1.5 text-[11px]"
            onClick={togglePin}
            title={t('overlay.togglePin')}
          >
            {pinned ? t('overlay.pinned') : t('overlay.unpinned')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-[11px]"
            disabled={!game || backingUp}
            loading={backingUp}
            onClick={() => void quickBackup()}
            title={t('overlay.quickBackupHint')}
          >
            {t('overlay.quickBackup')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-xs"
            aria-label={t('common.close')}
            onClick={() => void invoke('overlay_close').catch(() => window.close())}
          >
            ×
          </Button>
        </div>
      </header>

      <div className="flex shrink-0 gap-1 border-b border-border bg-muted/30 px-2 py-1.5">
        {(['guide', 'routes', 'notes'] as const).map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => changeTab(item)}
            className={cn(
              'rounded px-2.5 py-1 text-xs font-medium transition-colors',
              tab === item
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
            )}
          >
            {t(`overlay.tab.${item}`)}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {loading ? (
          <p className="py-8 text-center text-xs text-muted-foreground">{t('common.loading')}</p>
        ) : error || !game ? (
          <p className="py-8 text-center text-xs text-destructive">{error ?? t('gameDetail.recordNotFound')}</p>
        ) : tab === 'guide' ? (
          <GuidePanel
            gameId={game.id}
            twodfanId={game.twodfanId}
            gameTitle={game.title}
            onBindSubject={(subjectId) => void bindTwodfan(subjectId)}
            onUnbindSubject={() => void bindTwodfan('')}
          />
        ) : tab === 'routes' ? (
          <RoutePanel gameId={game.id} />
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">{t('overlay.tab.notes')}</span>
              {editingNotes ? (
                <div className="flex gap-1.5">
                  <Button size="sm" variant="ghost" disabled={savingNotes} onClick={() => setEditingNotes(false)}>
                    {t('common.cancel')}
                  </Button>
                  <Button size="sm" loading={savingNotes} onClick={() => void saveNotes()}>
                    {t('common.save')}
                  </Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" onClick={() => setEditingNotes(true)}>
                  {t('common.edit')}
                </Button>
              )}
            </div>
            {editingNotes ? (
              <Textarea
                rows={12}
                value={notesDraft}
                onChange={(event) => setNotesDraft(event.target.value)}
                placeholder={t('overlay.notesPlaceholder')}
                className="text-xs"
              />
            ) : game.notes?.trim() ? (
              <NotesViewer content={game.notes} className="text-xs" />
            ) : (
              <p className="py-6 text-center text-xs text-muted-foreground">{t('overlay.notesEmpty')}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
