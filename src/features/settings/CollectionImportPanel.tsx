import { useTranslate } from "@/lib/i18n";
import { useMemo, useState } from 'react';
import { useToast } from '@/components/Toast';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { useStatusLabel } from '@/features/i18n/status-label';
import { refreshInstallationState } from '@/features/installation/store';
import { errorMessage } from '@/features/io/io';
import { refreshLibraryData } from '@/features/library/data-store';
import { initDatabase } from '@/lib/db';
import { invoke } from '@/lib/logging';
import { formatRating } from '@/lib/rating';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/store/app';
import { GAME_STATUSES } from '@/types/game';
import type { GameStatus } from '@/types/game';

interface ImportCollectionItem {
  source: 'bangumi' | 'vndb';
  externalId: string;
  title: string;
  originalTitle: string | null;
  developer: string | null;
  releaseDate: string | null;
  status: GameStatus;
  rating: number | null;
  notes: string | null;
  description: string | null;
  alreadyInLibrary: boolean;
}

interface ImportCollectionPreview {
  source: 'bangumi' | 'vndb';
  accountLabel: string;
  total: number;
  existing: number;
  items: ImportCollectionItem[];
}

interface ImportCollectionReport {
  imported: number;
  skipped: number;
}

function itemKey(item: Pick<ImportCollectionItem, 'source' | 'externalId'>): string {
  return `${item.source}:${item.externalId}`;
}

export function CollectionImportPanel() {
  const t = useTranslate();
  const toast = useToast();
  const statusLabel = useStatusLabel();
  const [source, setSource] = useState<'bangumi' | 'vndb'>('bangumi');
  const [vndbUserId, setVndbUserId] = useState('');
  const [vndbToken, setVndbToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportCollectionPreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [statusFilter, setStatusFilter] = useState<GameStatus | 'all'>('all');

  const visibleItems = useMemo(() => {
    if (!preview) return [];
    return preview.items.filter((item) => statusFilter === 'all' || item.status === statusFilter);
  }, [preview, statusFilter]);

  const selectableVisible = useMemo(
    () => visibleItems.filter((item) => !item.alreadyInLibrary),
    [visibleItems],
  );

  async function fetchPreview() {
    if (loading || importing) return;
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      await initDatabase();
      const result =
        source === 'bangumi'
          ? await invoke<ImportCollectionPreview>('collection_import_bangumi_preview')
          : await invoke<ImportCollectionPreview>('collection_import_vndb_preview', {
              userId: vndbUserId.trim(),
              token: vndbToken.trim() || null,
            });
      setPreview(result);
      setSelected(
        new Set(result.items.filter((item) => !item.alreadyInLibrary).map(itemKey)),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }

  async function applyImport() {
    if (!preview || importing) return;
    const chosen = preview.items.filter(
      (item) => !item.alreadyInLibrary && selected.has(itemKey(item)),
    );
    if (chosen.length === 0) return;
    setImporting(true);
    setError(null);
    try {
      await initDatabase();
      const report = await invoke<ImportCollectionReport>('collection_import_apply', {
        items: chosen,
      });
      await Promise.all([refreshLibraryData(), refreshInstallationState()]);
      useAppStore.getState().bumpPlayTimeRevision();
      toast(t("collectionImport.importedArchivedGames", { count: report.imported, v1: report.skipped > 0 ? t("collectionImport.skipped", { count: report.skipped }) : '' }));

      const importedKeys = new Set(chosen.map(itemKey));
      setPreview((current) =>
        current
          ? {
              ...current,
              existing: current.existing + report.imported,
              items: current.items.map((item) =>
                importedKeys.has(itemKey(item))
                  ? { ...item, alreadyInLibrary: true }
                  : item,
              ),
            }
          : null,
      );
      setSelected(new Set());
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setImporting(false);
    }
  }

  function toggleOne(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function selectAllVisible(checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const item of selectableVisible) {
        const key = itemKey(item);
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }

  const chosenCount = preview
    ? preview.items.filter((item) => !item.alreadyInLibrary && selected.has(itemKey(item))).length
    : 0;

  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">{t("collectionImport.importFromAnAccount")}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("collectionImport.importPlayedAndPlannedGamesFrom")} </p>
        </div>
        <div className="inline-flex rounded-md border border-border bg-muted/30 p-0.5 text-xs">
          <button
            type="button"
            aria-pressed={source === 'bangumi'}
            onClick={() => {
              setSource('bangumi');
              setPreview(null);
              setError(null);
            }}
            className={cn(
              'rounded px-2.5 py-1 transition-colors',
              source === 'bangumi' ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >{t("collectionImport.bangumiCollection")} </button>
          <button
            type="button"
            aria-pressed={source === 'vndb'}
            onClick={() => {
              setSource('vndb');
              setPreview(null);
              setError(null);
            }}
            className={cn(
              'rounded px-2.5 py-1 transition-colors',
              source === 'vndb' ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >{t("collectionImport.vndbList")} </button>
        </div>
      </div>

      {source === 'bangumi' ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading || importing}
            loading={loading}
            onClick={() => void fetchPreview()}
          >{t("collectionImport.loadLinkedBangumiCollection")} </Button>
          <span className="text-xs text-muted-foreground">{t("collectionImport.usesTheTokenSavedUnderSettings")} </span>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <Field label={t("collectionImport.vndbUserID")} hint={t("collectionImport.eGU12345")}>
            <Input
              value={vndbUserId}
              disabled={loading || importing}
              onChange={(event) => setVndbUserId(event.target.value)}
              placeholder="u12345"
            />
          </Field>
          <Field label={t("collectionImport.apiTokenOptional")} hint={t("collectionImport.onlyNeededForPrivateLists")}>
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={vndbToken}
              disabled={loading || importing}
              onChange={(event) => setVndbToken(event.target.value)}
              placeholder={t("collectionImport.leaveBlankForPublicLists")}
            />
          </Field>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading || importing || !vndbUserId.trim()}
            loading={loading}
            onClick={() => void fetchPreview()}
          >{t("collectionImport.loadVNDBList")} </Button>
        </div>
      )}

      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

      {preview ? (
        <div className="space-y-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">{t("collectionImport.account")}<strong className="text-foreground">{preview.accountLabel}</strong> {t("collectionImport.summary", { total: preview.total, existing: preview.existing, available: preview.total - preview.existing })} </span>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={t("collectionImport.filterByStatus")}
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value as GameStatus | 'all')}
                className="h-7 rounded border border-border bg-background px-2 text-xs"
              >
                <option value="all">{t("collectionImport.allStatuses")}</option>
                {GAME_STATUSES.map((st) => (
                  <option key={st} value={st}>{statusLabel(st)}</option>
                ))}
              </select>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                disabled={selectableVisible.length === 0 || importing}
                onClick={() => selectAllVisible(true)}
              >{t("collectionImport.selectAllNewGames")} </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                disabled={selectableVisible.length === 0 || importing}
                onClick={() => selectAllVisible(false)}
              >{t("collectionImport.deselectAll")} </Button>
            </div>
          </div>

          <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
            {visibleItems.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">{t("collectionImport.noEntriesMatchThisFilter")}</p>
            ) : (
              visibleItems.map((item) => {
                const key = itemKey(item);
                const checked = !item.alreadyInLibrary && selected.has(key);
                return (
                  <label
                    key={key}
                    className={cn(
                      'flex items-center gap-2.5 rounded-md border border-border/70 px-2.5 py-2 text-xs',
                      item.alreadyInLibrary ? 'opacity-60' : 'cursor-pointer hover:bg-muted/30',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-primary"
                      disabled={item.alreadyInLibrary || importing}
                      checked={checked}
                      onChange={() => toggleOne(key)}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium" title={item.title}>{item.title}</span>
                        <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {statusLabel(item.status)}
                        </span>
                        {item.rating !== null ? (
                          <span className="shrink-0 text-[11px] text-primary">★ {formatRating(item.rating)}</span>
                        ) : null}
                      </div>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {[item.originalTitle, item.developer, item.releaseDate].filter(Boolean).join(' · ') || item.externalId}
                      </p>
                    </div>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {item.alreadyInLibrary ? t("relations.inLibrary") : t("collectionImport.available3")}
                    </span>
                  </label>
                );
              })
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{t("collectionImport.selected")} {chosenCount} {t("collectionImport.toImportAsArchivedGames")}</span>
            <Button
              type="button"
              size="sm"
              disabled={chosenCount === 0 || importing}
              loading={importing}
              onClick={() => void applyImport()}
            >{t("collectionImport.importCount", { count: chosenCount })}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
