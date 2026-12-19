import { useTranslate } from "@/lib/i18n";
import { useMemo, useRef, useState } from 'react';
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
import {
  createImportRequestGate,
  filterImportItems,
  importItemKey,
  markImportItemsInLibrary,
} from './collection-import-filter';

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

export function CollectionImportPanel() {
  const t = useTranslate();
  const toast = useToast();
  const statusLabel = useStatusLabel();
  const [source, setSource] = useState<'bangumi' | 'vndb'>('bangumi');
  const [vndbUserId, setVndbUserId] = useState('');
  const [vndbToken, setVndbToken] = useState('');
  // Ticket of the preview request whose progress is currently shown. `null`
  // means idle or cancelled; the buttons only care about the visible state.
  const [loadingTicket, setLoadingTicket] = useState<number | null>(null);
  const loading = loadingTicket !== null;
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportCollectionPreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [statusFilter, setStatusFilter] = useState<GameStatus | 'all'>('all');
  const [titleQuery, setTitleQuery] = useState('');
  // The preview IPC command takes no abort signal, so cancellation works by
  // ticket: cancelling forgets the visible ticket, and the backend request's
  // late result/error is dropped because its ticket is no longer current.
  const gateRef = useRef(createImportRequestGate());

  const visibleItems = useMemo(() => {
    if (!preview) return [];
    return filterImportItems(preview.items, { status: statusFilter, query: titleQuery });
  }, [preview, statusFilter, titleQuery]);

  const selectableVisible = useMemo(
    () => visibleItems.filter((item) => !item.alreadyInLibrary),
    [visibleItems],
  );

  function resetPreviewView() {
    setPreview(null);
    setError(null);
    setNotice(null);
    setStatusFilter('all');
    setTitleQuery('');
  }

  async function fetchPreview() {
    if (loading || importing) return;
    const ticket = gateRef.current.begin();
    setLoadingTicket(ticket);
    setError(null);
    setNotice(null);
    setPreview(null);
    setSelected(new Set());
    setTitleQuery('');
    setStatusFilter('all');
    try {
      await initDatabase();
      if (!gateRef.current.isCurrent(ticket)) return;
      const result =
        source === 'bangumi'
          ? await invoke<ImportCollectionPreview>('collection_import_bangumi_preview')
          : await invoke<ImportCollectionPreview>('collection_import_vndb_preview', {
              userId: vndbUserId.trim(),
              token: vndbToken.trim() || null,
            });
      if (!gateRef.current.isCurrent(ticket)) return;
      setPreview(result);
      setSelected(
        new Set(result.items.filter((item) => !item.alreadyInLibrary).map(importItemKey)),
      );
    } catch (cause) {
      if (!gateRef.current.isCurrent(ticket)) return;
      setError(errorMessage(cause));
    } finally {
      // A cancelled ticket already cleared the indicator; only the request
      // that still owns it may clear it here.
      setLoadingTicket(current => (current === ticket ? null : current));
    }
  }

  function cancelLoading() {
    if (!loading) return;
    gateRef.current.cancel();
    setLoadingTicket(null);
    setNotice(t('settingsUi.collectionImport.cancelledNotice'));
  }

  async function applyImport() {
    if (!preview || importing) return;
    const chosen = preview.items.filter(
      (item) => !item.alreadyInLibrary && selected.has(importItemKey(item)),
    );
    if (chosen.length === 0) return;
    setImporting(true);
    setError(null);
    setNotice(null);
    try {
      await initDatabase();
      const report = await invoke<ImportCollectionReport>('collection_import_apply', {
        items: chosen,
      });
      await Promise.all([refreshLibraryData(), refreshInstallationState()]);
      useAppStore.getState().bumpPlayTimeRevision();
      toast(t("collectionImport.importedArchivedGames", { count: report.imported, v1: report.skipped > 0 ? t("collectionImport.skipped", { count: report.skipped }) : '' }));

      const importedKeys = new Set(chosen.map(importItemKey));
      setPreview((current) =>
        current
          ? {
              ...current,
              existing: current.existing + report.imported,
              items: markImportItemsInLibrary(current.items, importedKeys),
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
        const key = importItemKey(item);
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }

  const chosenCount = preview
    ? preview.items.filter((item) => !item.alreadyInLibrary && selected.has(importItemKey(item))).length
    : 0;
  const hasActiveFilters = statusFilter !== 'all' || titleQuery.trim() !== '';
  const sourceLocked = loading || importing;

  return (
    <div id="settings-collection-import" className="space-y-3 border-t border-border pt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">{t("collectionImport.importFromAnAccount")}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("collectionImport.importPlayedAndPlannedGamesFrom")} </p>
        </div>
        <div className="inline-flex rounded-md border border-border bg-muted/30 p-0.5 text-xs">
          <button
            type="button"
            aria-pressed={source === 'bangumi'}
            disabled={sourceLocked}
            onClick={() => {
              setSource('bangumi');
              resetPreviewView();
            }}
            className={cn(
              'rounded px-2.5 py-1 transition-colors disabled:opacity-50',
              source === 'bangumi' ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >{t("collectionImport.bangumiCollection")} </button>
          <button
            type="button"
            aria-pressed={source === 'vndb'}
            disabled={sourceLocked}
            onClick={() => {
              setSource('vndb');
              resetPreviewView();
            }}
            className={cn(
              'rounded px-2.5 py-1 transition-colors disabled:opacity-50',
              source === 'vndb' ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >{t("collectionImport.vndbList")} </button>
        </div>
      </div>

      {source === 'bangumi' ? (
        <div key="bangumi" className="flex flex-wrap items-center gap-3 sm:min-h-16 motion-safe:animate-fade-in">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={sourceLocked}
            loading={loading}
            onClick={() => void fetchPreview()}
          >{t("collectionImport.loadLinkedBangumiCollection")} </Button>
          {loading ? (
            <span className="inline-flex items-center gap-2 text-xs text-muted-foreground" role="status">
              <span className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
              {t('settingsUi.collectionImport.loadingPreview')}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">{t("collectionImport.usesTheTokenSavedUnderSettings")} </span>
          )}
        </div>
      ) : (
        <div key="vndb" className="grid gap-3 sm:min-h-16 sm:grid-cols-[1fr_1fr_auto] sm:items-end motion-safe:animate-fade-in">
          <Field label={t("collectionImport.vndbUserID")} hint={t("collectionImport.eGU12345")}>
            <Input
              value={vndbUserId}
              disabled={sourceLocked}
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
              disabled={sourceLocked}
              onChange={(event) => setVndbToken(event.target.value)}
              placeholder={t("collectionImport.leaveBlankForPublicLists")}
            />
          </Field>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={sourceLocked || !vndbUserId.trim()}
            loading={loading}
            onClick={() => void fetchPreview()}
          >{t("collectionImport.loadVNDBList")} </Button>
        </div>
      )}

      {loading ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-xs"
        >
          <span className="inline-flex items-center gap-2 text-muted-foreground">
            <span className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
            {t('settingsUi.collectionImport.loadingPreview')}
          </span>
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={cancelLoading}>
            {t('common.cancel')}
          </Button>
        </div>
      ) : null}

      {notice ? <p role="status" className="text-xs text-muted-foreground">{notice}</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

      {preview ? (
        <div className="space-y-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">{t("collectionImport.account")}<strong className="text-foreground">{preview.accountLabel}</strong> {t("collectionImport.summary", { total: preview.total, existing: preview.existing, available: preview.total - preview.existing })} </span>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={titleQuery}
                onChange={(event) => setTitleQuery(event.target.value)}
                disabled={importing}
                aria-label={t('settingsUi.collectionImport.titleSearchAria')}
                placeholder={t('settingsUi.collectionImport.titleSearchPlaceholder')}
                className="h-7 w-44 rounded border border-border bg-background px-2 text-xs outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 disabled:opacity-50"
              />
              <select
                aria-label={t("collectionImport.filterByStatus")}
                value={statusFilter}
                disabled={importing}
                onChange={(event) => setStatusFilter(event.target.value as GameStatus | 'all')}
                className="h-7 rounded border border-border bg-background px-2 text-xs disabled:opacity-50"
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

          {hasActiveFilters ? (
            <p className="text-[11px] text-muted-foreground" role="status">
              {t('settingsUi.collectionImport.showingMatches', { shown: visibleItems.length, total: preview.items.length })}
            </p>
          ) : null}

          <div className="h-[min(18rem,40vh)] space-y-1.5 overflow-y-auto [scrollbar-gutter:stable] pr-1">
            {visibleItems.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                {hasActiveFilters
                  ? t('settingsUi.collectionImport.noTitleMatches')
                  : t("collectionImport.noEntriesMatchThisFilter")}
              </p>
            ) : (
              visibleItems.map((item) => {
                const key = importItemKey(item);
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
