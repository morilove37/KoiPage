import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { refreshInstallationState, useInstallationStore } from '@/features/installation/store';
import { errorMessage } from '@/features/io/io';
import { ensureLibraryData, refreshLibraryData, useLibraryDataStore } from '@/features/library/data-store';
import { useTranslate } from '@/lib/i18n';
import { invoke } from '@/lib/logging';
import { useAppStore } from '@/store/app';
import type { Game } from '@/types/game';

interface GameDiskUsage {
  gameId: number;
  bytes: number | null;
  exists: boolean;
  archived: boolean;
  error: string | null;
}

interface ArchiveCleanupResult {
  gameId: number;
  backupId: string | null;
  freedBytes: number;
  archived: boolean;
}

type CleanupFilter = 'all' | 'completed' | 'stale' | 'large';

const TWO_GB = 2 * 1024 * 1024 * 1024;
const HALF_YEAR_MS = 180 * 24 * 60 * 60 * 1000;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 1 : 2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.max(0.1, mb).toFixed(mb >= 100 ? 0 : 1)} MB`;
}

export function DiskCleanupPanel() {
  const t = useTranslate();
  const toast = useToast();
  const games = useLibraryDataStore((state) => state.games);
  const archivedSet = useInstallationStore((state) => state.archived);
  const diskSizes = useAppStore((state) => state.diskSizes);
  const setDiskSizes = useAppStore((state) => state.setDiskSizes);

  const [scanning, setScanning] = useState(false);
  const [filter, setFilter] = useState<CleanupFilter>('all');
  const [targetGame, setTargetGame] = useState<Game | null>(null);
  const [cleaningId, setCleaningId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void ensureLibraryData().catch(() => {});
    void invoke<Array<[number, number]>>('game_disk_usage_cached')
      .then((rows) => {
        const next: Record<number, number> = {};
        for (const [id, bytes] of rows) next[id] = bytes;
        setDiskSizes(next);
      })
      .catch(() => {});
  }, [setDiskSizes]);

  async function scanAll() {
    if (scanning) return;
    setScanning(true);
    setError(null);
    try {
      const results = await invoke<GameDiskUsage[]>('game_disk_usage_scan', { gameIds: null });
      const next: Record<number, number> = {};
      for (const item of results) {
        if (item.bytes !== null) next[item.gameId] = item.bytes;
      }
      setDiskSizes(next);
      toast(t('diskCleanup.scanComplete', { count: Object.keys(next).length }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setScanning(false);
    }
  }

  async function runCleanup(game: Game) {
    setCleaningId(game.id);
    setError(null);
    try {
      const result = await invoke<ArchiveCleanupResult>('game_archive_cleanup', {
        gameId: game.id,
        deleteFiles: true,
        backupSaves: true,
      });
      setTargetGame(null);
      const next = { ...diskSizes };
      delete next[game.id];
      setDiskSizes(next);
      await Promise.all([refreshInstallationState(), refreshLibraryData()]);
      toast(
        result.backupId
          ? t('diskCleanup.cleanedWithBackup', { title: game.title, size: formatBytes(result.freedBytes) })
          : t('diskCleanup.cleanedNoBackup', { title: game.title, size: formatBytes(result.freedBytes) }),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setCleaningId(null);
    }
  }

  const installedGames = useMemo(() => {
    const now = Date.now();
    return games
      .filter((game) => !archivedSet[game.id] && Boolean(game.installPath?.trim()))
      .filter((game) => {
        const size = diskSizes[game.id] ?? 0;
        if (filter === 'completed') return game.status === 'completed';
        if (filter === 'large') return size >= TWO_GB;
        if (filter === 'stale') {
          const last = game.lastPlayedAt ? Date.parse(game.lastPlayedAt) : Date.parse(game.createdAt);
          return Number.isFinite(last) && now - last >= HALF_YEAR_MS;
        }
        return true;
      })
      .sort((a, b) => (diskSizes[b.id] ?? -1) - (diskSizes[a.id] ?? -1) || a.title.localeCompare(b.title));
  }, [games, archivedSet, diskSizes, filter]);

  const totalBytes = useMemo(
    () => Object.values(diskSizes).reduce((sum, val) => sum + val, 0),
    [diskSizes],
  );

  return (
    <div id="settings-disk-cleanup" className="space-y-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">{t('diskCleanup.title')}</h3>
          <p className="text-xs text-muted-foreground">
            {t('diskCleanup.summary', {
              total: formatBytes(totalBytes),
              count: Object.keys(diskSizes).length,
            })}
          </p>
        </div>
        <Button size="sm" variant="outline" loading={scanning} onClick={() => void scanAll()}>
          {t('diskCleanup.scanAll')}
        </Button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {(['all', 'completed', 'stale', 'large'] as const).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
              filter === key
                ? 'border-primary bg-primary/15 font-medium text-primary'
                : 'border-border text-muted-foreground hover:bg-muted/40'
            }`}
          >
            {t(`diskCleanup.filter.${key}`)}
          </button>
        ))}
      </div>

      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

      {installedGames.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('diskCleanup.empty')}</p>
      ) : (
        <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-md border border-border text-xs">
          {installedGames.slice(0, 60).map((game) => {
            const bytes = diskSizes[game.id];
            return (
              <li key={game.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Link to={`/library/${game.id}`} className="truncate font-medium hover:text-primary hover:underline">
                      {game.title}
                    </Link>
                    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                      {bytes !== undefined ? formatBytes(bytes) : t('diskCleanup.notScanned')}
                    </span>
                  </div>
                  <p className="truncate text-[11px] text-muted-foreground">{game.installPath}</p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={cleaningId !== null}
                  loading={cleaningId === game.id}
                  onClick={() => setTargetGame(game)}
                >
                  {t('diskCleanup.cleanupAction')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        open={targetGame !== null}
        destructive
        busy={cleaningId !== null}
        title={t('diskCleanup.confirmTitle', { title: targetGame?.title ?? '' })}
        description={
          targetGame?.savePath?.trim()
            ? t('diskCleanup.confirmWithSave', { path: targetGame.installPath })
            : t('diskCleanup.confirmWithoutSave', { path: targetGame?.installPath ?? '' })
        }
        confirmText={t('diskCleanup.confirmButton')}
        onCancel={() => {
          if (cleaningId === null) setTargetGame(null);
        }}
        onConfirm={() => {
          if (targetGame) void runCleanup(targetGame);
        }}
      />
    </div>
  );
}
