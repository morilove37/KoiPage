/**
 * "联网获取资料" — external metadata lookup and application.
 *
 * Flow: type a title → tick the sources to query → pick one candidate → review
 * the merged detail → tick the fields to write → apply. Covers are handled
 * separately from the text fields because `metadata_apply` only knows about
 * columns: the cover is downloaded by `metadata_cover_cache` into managed
 * directory and then stored with `game_update`.
 *
 * Two things this dialog must never hide:
 *
 * 1. `metadata_search` reports per-provider failures in `errors`. VNDB allows
 *    200 requests / 5 minutes and Bangumi occasionally returns 5xx, so an empty
 *    result list usually means "one source is rate-limited", not "no such game".
 * 2. `attribution` is the credit NextMoe's terms require for its Galgame data
 *    ("鲲 Galgame 论坛"); it is rendered whenever a detail is on screen.
 *
 * Nothing is written before the user confirms, and only the ticked fields are
 * sent — upstream data is frequently attached to the wrong work.
 *
 * 界面被拆成四段，本文件只负责状态与编排：
 * `dialog/MetadataSearchForm`（查什么）、`dialog/MetadataCandidateList`（选了谁）、
 * `dialog/MetadataPreview`（写入什么）、`dialog/MetadataApplyBar`（发生了什么）。
 * 这样改「勾选规则」时不必再穿过搜索与候选两屏代码。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { GAME_STATUSES, GAME_STATUS_LABELS, type GameStatus } from "@/types/game";
import {
  gameUpdate,
  gameGet,
  metadataApply,
  metadataCoverCache,
  metadataDetail,
  metadataSearch,
  metadataSearchReconcile,
  settingsGet,
} from "@/lib/db";
import type {
  Game,
  GameInput,
  MetadataCandidate,
  MetadataDetail,
  MetadataField,
  MetadataProvider,
  MetadataSearchResult,
  MetadataTagMode,
} from "@/lib/db";
import { useLocalizedTags } from "@/lib/localization";

import {
  ALL_PROVIDERS,
  FIELD_ORDER,
  TITLE_LANGUAGE_KEY,
  defaultChecked,
  errorMessage,
  hasFieldData,
  normalizeTitlePreference,
  titleFor,
  type MetadataTitlePreference,
} from "./fields";
import { ManualEntryForm } from "./ManualEntryForm";
import { currentMetadataValues, protectExistingFields } from './protection';
import { defaultDescriptionChoice, descriptionChoices, selectDescription } from './description-choice';
import { ImportWaitDialog } from "./ImportWaitDialog";
import { createSourceSearchSession } from './source-search-session';
import type { SourceSearchSnapshot } from './source-search-session';
import { createGameFromMetadata } from "./create-game";
import { DEFAULT_SOURCE_KEY, ENABLED_SOURCES_KEY, normalizeDefaultSource, normalizeEnabledSources } from "./preferences";
import { MetadataApplyBar, type ApplyOutcome } from './dialog/MetadataApplyBar';
import { MetadataCandidateList } from './dialog/MetadataCandidateList';
import { MetadataPreview } from './dialog/MetadataPreview';
import { MetadataSearchForm } from './dialog/MetadataSearchForm';

export interface MetadataDialogProps {
  open: boolean;
  gameId?: number;
  /** Import draft: saved only when the user confirms the work or manual form. */
  draft?: GameInput;
  /** Unique key per queued draft, distinguishing multiple fileless drafts. */
  draftKey?: string;
  onCreated?: (game: Game) => void;
  onCancelBatch?: () => void;
  progressLabel?: string;
  /** Installation path retained for import compatibility; covers use app storage. */
  installPath: string;
  /** Pre-fills the search box, typically the game's current title. */
  initialQuery?: string;
  /** Start the multi-provider search as soon as the dialog opens. */
  autoSearchOnOpen?: boolean;
  initialMode?: "search" | "manual";
  onClose: () => void;
  /** Fired after any successful write, so the host can reload its copy. */
  onApplied?: () => void;
}

export default function MetadataDialog({
  open,
  gameId,
  draft,
  draftKey,
  onCreated,
  onCancelBatch,
  progressLabel,
  installPath,
  initialQuery,
  autoSearchOnOpen = false,
  initialMode = "search",
  onClose,
  onApplied,
}: MetadataDialogProps) {
  const draftIdentity = draftKey ?? draft?.installPath;
  const [mode, setMode] = useState<"search" | "manual">("search");
  const [draftStatus, setDraftStatus] = useState<GameStatus>(draft?.status ?? "completed");

  // --- search step ---------------------------------------------------------
  const [query, setQuery] = useState("");
  const [searchedTitle, setSearchedTitle] = useState("");
  const [sources, setSources] = useState<MetadataProvider[]>([...ALL_PROVIDERS]);
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<MetadataSearchResult | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [sourceSnapshot, setSourceSnapshot] = useState<SourceSearchSnapshot>({ query: '', sources: [], searching: false, result: null });

  // --- detail step ---------------------------------------------------------
  const [selected, setSelected] = useState<MetadataCandidate | null>(null);
  const [detail, setDetail] = useState<MetadataDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // --- confirmation step ---------------------------------------------------
  const [checked, setChecked] = useState<Record<MetadataField, boolean> | null>(null);
  const [descriptionChoice, setDescriptionChoice] = useState<string | null>(null);
  const [coverChecked, setCoverChecked] = useState(false);
  const [existingValues, setExistingValues] = useState<Record<string, unknown> | null>(null);
  const [existingCover, setExistingCover] = useState(false);
  const [tagMode, setTagMode] = useState<MetadataTagMode>("merge");
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ApplyOutcome | null>(null);
  const [manualSaving, setManualSaving] = useState(false);
  const [waitNoticeOpen, setWaitNoticeOpen] = useState(false);
  const busy = searching || detailLoading || applying || manualSaving;

  useEffect(() => {
    if (!open || !busy) setWaitNoticeOpen(false);
  }, [open, busy]);
  // Use the same title-language preference for confirmation and auto-fetch.
  const [titlePreference, setTitlePreference] = useState<MetadataTitlePreference>("zh");
  const [defaultSource, setDefaultSource] = useState<MetadataProvider>("vndb");
  const [enabledSources, setEnabledSources] = useState<MetadataProvider[]>([]);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const orderedProviders = useMemo(() => enabledSources.includes(defaultSource)
    ? [defaultSource, ...enabledSources.filter(provider => provider !== defaultSource)] : enabledSources, [defaultSource, enabledSources]);

  useEffect(() => {
    if (!open) return;
    setPreferencesReady(false);
    setEnabledSources([]);
    let cancelled = false;
    void Promise.all([settingsGet(TITLE_LANGUAGE_KEY), settingsGet(DEFAULT_SOURCE_KEY), settingsGet(ENABLED_SOURCES_KEY)])
      .then(([value, source, enabled]) => {
        if (!cancelled) {
          const providers = normalizeEnabledSources(enabled);
          setTitlePreference(normalizeTitlePreference(value));
          setDefaultSource(normalizeDefaultSource(source, providers));
          setEnabledSources(providers);
          setSources(providers);
          setPreferencesReady(providers.length > 0);
          if (!providers.length) {
            setSearching(false);
            setSearchError('没有启用的数据源，请先在设置中勾选搜索数据源。');
          }
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setSearching(false);
          setSearchError(`读取搜索数据源设置失败：${errorMessage(cause)}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, gameId, initialQuery, autoSearchOnOpen, initialMode, draftIdentity]);
  const { t, enabled: localizationEnabled } = useLocalizedTags(open && (detail?.tags.length ?? 0) > 0);
  // Use the submitted query that produced these candidates. Editing the input
  // without searching again must not attach an unrelated name to stale results.
  const searchName = searchedTitle || query.trim() || draft?.title.trim() || initialQuery?.trim() || "";
  const importDraft = useMemo(
    () => draft ? { ...draft, title: searchName, ...(draft.archived ? { status: draftStatus } : {}) } : undefined,
    [draft, searchName, draftStatus],
  );
  const detailForWrite = useMemo(() => {
    if (!detail) return null;
    // The query is only a lookup key, regardless of its script. With the default
    // Chinese preference, a known Chinese title also replaces Japanese folders.
    const title = titleFor(detail, titlePreference) || searchName;
    return { ...selectDescription(detail, descriptionChoice), title, titleZh: null };
  }, [detail, descriptionChoice, searchName, titlePreference]);
  const descriptionOptions = useMemo(() => detail ? descriptionChoices(detail) : [], [detail]);
  const descriptionChoiceValue = descriptionChoice ?? String(Math.max(0, descriptionOptions.findIndex(option =>
    option.text.trim() === detail?.description?.trim() && option.source === (detail?.descriptionSource ?? detail?.provider ?? null)
      && option.language === detail?.descriptionLang)));
  const displayDetail = useMemo(() => detailForWrite ? {
    ...detailForWrite, tags: detailForWrite.tags.map(t),
  } : null, [detailForWrite, t]);

  // The component stays mounted while `open` is false (the host always renders
  // it), so async work is guarded by both a liveness flag and a request token.
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const detailSeq = useRef(0);
  const sourceSearch = useMemo(() => createSourceSearchSession(
    (query, providers, onProgress, contextCandidates) => metadataSearch(query, providers, undefined, onProgress, contextCandidates),
    snapshot => {
      if (!aliveRef.current) return;
      setSourceSnapshot(snapshot);
      setSearching(snapshot.searching);
      setResult(snapshot.result);
    },
    undefined,
    metadataSearchReconcile,
  ), []);
  const autoSearchKeyRef = useRef("");

  // Reset on every open so a previous lookup never leaks into the next one.
  useEffect(() => {
    if (!open) return;
    sourceSearch.cancel();
    detailSeq.current += 1; // invalidate any in-flight detail request
    setMode(initialMode);
    setDraftStatus(draft?.status ?? "completed");
    setQuery(initialQuery?.trim() ?? "");
    setSearchedTitle("");
    setSources([]);
    setSearching(autoSearchOnOpen && Boolean(initialQuery?.trim()));
    setResult(null);
    setSearchError(null);
    setSelected(null);
    setDetail(null);
    setDescriptionChoice(null);
    setDetailLoading(false);
    setDetailError(null);
    setChecked(null);
    setCoverChecked(false);
    setTagMode("merge");
    setApplying(false);
    setApplyError(null);
    setOutcome(null);
    return () => { sourceSearch.cancel(); detailSeq.current += 1; };
  }, [open, gameId, initialQuery, autoSearchOnOpen, initialMode, draftIdentity, draft?.status, sourceSearch]);

  const performSearch = useCallback(async (
    rawQuery: string,
    selectedSources: MetadataProvider[],
  ) => {
    const trimmed = rawQuery.trim();
    if (trimmed === "") {
      setSearchError("请输入要搜索的作品名。");
      return;
    }
    if (selectedSources.length === 0) {
      setSearchError("请至少勾选一个数据源。");
      return;
    }

    setSearching(true);
    setSearchedTitle(trimmed);
    setSearchError(null);
    setResult(null);
    setSelected(null);
    setDetail(null);
    setDescriptionChoice(null);
    setDetailLoading(false); // This search supersedes any pending detail lookup.
    setDetailError(null);
    setChecked(null);
    setCoverChecked(false);
    setApplyError(null);
    setOutcome(null);
    detailSeq.current += 1;

    try {
      // The preferred provider stays first even when another one finishes first.
      const ordered = [...selectedSources].sort((a,b) => Number(b === defaultSource) - Number(a === defaultSource));
      await sourceSearch.search(trimmed, ordered);
    } catch (cause) {
      if (!aliveRef.current) return;
      setSearchError(errorMessage(cause));
    }
  }, [sourceSearch, defaultSource]);

  const runSearch = useCallback(
    () => preferencesReady ? performSearch(query, sources.filter(provider => enabledSources.includes(provider))) : Promise.resolve(),
    [performSearch, query, sources, preferencesReady, enabledSources],
  );

  useEffect(() => {
    if (!open) { autoSearchKeyRef.current = ""; return; }
    if (!autoSearchOnOpen || !preferencesReady) return;
    const initial = initialQuery?.trim() ?? "";
    if (initial === "") return;
    const key = `${gameId ?? draftIdentity}\n${initial}`;
    if (autoSearchKeyRef.current === key) return;
    // Defer one tick so React's development effect replay cannot issue a
    // duplicate network search or reset a live request.
    const timer = window.setTimeout(() => {
      autoSearchKeyRef.current = key;
      void performSearch(initial, enabledSources);
    }, 0);
    return () => { window.clearTimeout(timer); };
  }, [open, gameId, draftIdentity, initialQuery, autoSearchOnOpen, performSearch, preferencesReady, enabledSources]);

  const choose = useCallback(async (candidate: MetadataCandidate) => {
    const seq = detailSeq.current + 1;
    detailSeq.current = seq;
    setSelected(candidate);
    setExistingValues(null);
    setExistingCover(false);
    setDetail(null);
    setDescriptionChoice(null);
    setDetailError(null);
    setDetailLoading(true);
    setChecked(null);
    setCoverChecked(false);
    setTagMode("merge");
    setApplyError(null);
    setOutcome(null);

    try {
      const [found, current] = await Promise.all([
        metadataDetail(candidate.provider, candidate.externalId, true),
        gameId === undefined ? Promise.resolve(null) : gameGet(gameId),
      ]);
      if (!aliveRef.current || seq !== detailSeq.current) return;
      const values = current ? currentMetadataValues(current, current.tags.map(String)) : null;
      setExistingValues(values);
      setExistingCover(Boolean(current?.coverPath?.trim()));
      setDetail(found);
      setDescriptionChoice(defaultDescriptionChoice(found, defaultSource));
      setChecked(protectExistingFields(defaultChecked({ ...found, title: searchedTitle, titleZh: null }), values));
      // Only offer the cover when there is something to download.
      setCoverChecked(Boolean(found.coverUrl?.trim()) && !current?.coverPath?.trim());
    } catch (cause) {
      if (!aliveRef.current || seq !== detailSeq.current) return;
      setDetailError(errorMessage(cause));
    } finally {
      if (aliveRef.current && seq === detailSeq.current) setDetailLoading(false);
    }
  }, [searchedTitle, gameId, defaultSource]);

  const selectedFields = useMemo(() => {
    if (!detailForWrite || !checked) return [] as MetadataField[];
    return FIELD_ORDER.filter((field) => checked[field] && hasFieldData(detailForWrite, field));
  }, [detailForWrite, checked]);

  const wantsCover =
    detail !== null && coverChecked && detail.coverUrl !== null && detail.coverUrl !== "";

  const apply = useCallback(async () => {
    if (!detail || !detailForWrite) return;
    if (selectedFields.length === 0 && !wantsCover) {
      setApplyError("请至少勾选一个要写入的字段（或封面）。");
      return;
    }

    setApplying(true);
    setApplyError(null);
    setOutcome(null);

    try {
      if (importDraft) {
        // New imports must carry the title resolved above; `metadataInput` reads
        // the draft title, so hand it the resolved name instead of the raw query.
        const draftForCreate = { ...importDraft, title: detailForWrite.title.trim() || importDraft.title };
        const { game } = await createGameFromMetadata(draftForCreate, detailForWrite, selectedFields, wantsCover);
        onCreated?.(game);
        return;
      }
      if (gameId === undefined) throw new Error("缺少游戏记录。");
      let fieldsApplied = 0;
      let tagsAdded = 0;
      if (selectedFields.length > 0) {
        const applied = await metadataApply(gameId, detailForWrite, selectedFields, tagMode);
        fieldsApplied = applied.fieldsApplied;
        tagsAdded = applied.tagsAdded;
      }

      // The cover is best-effort: the text fields are already committed, so a
      // failed download degrades to a warning instead of an error.
      let coverPath: string | null = null;
      let coverError: string | null = null;
      if (wantsCover && detail.coverUrl) {
        try {
          const localPath = await metadataCoverCache(gameId, detail.coverUrl, installPath.trim());
          await gameUpdate(gameId, { coverPath: localPath });
          coverPath = localPath;
        } catch (cause) {
          coverError = errorMessage(cause);
        }
      }

      if (!aliveRef.current) return;
      setOutcome({
        fieldsApplied,
        fieldsRequested: selectedFields.length,
        tagsAdded,
        coverPath,
        coverError,
      });
      onApplied?.();
    } catch (cause) {
      if (!aliveRef.current) return;
      setApplyError(errorMessage(cause));
    } finally {
      if (aliveRef.current) setApplying(false);
    }
  }, [detail, detailForWrite, selectedFields, wantsCover, tagMode, gameId, installPath, onApplied, importDraft, onCreated]);

  /** Fallback when the cover cannot be cached: keep the remote URL instead. */
  const applyRemoteCover = useCallback(async () => {
    const remoteUrl = detail?.coverUrl;
    if (!remoteUrl || gameId === undefined) return;
    setApplyError(null);
    try {
      await gameUpdate(gameId, { coverPath: remoteUrl });
      if (!aliveRef.current) return;
      setOutcome((previous) =>
        previous === null ? previous : { ...previous, coverPath: remoteUrl, coverError: null },
      );
      onApplied?.();
    } catch (cause) {
      if (!aliveRef.current) return;
      setApplyError(errorMessage(cause));
    }
  }, [detail, gameId, onApplied]);

  const toggleField = useCallback((field: MetadataField, value: boolean) => {
    setChecked((previous) => (previous === null ? previous : { ...previous, [field]: value }));
  }, []);

  const toggleSource = useCallback((provider: MetadataProvider, value: boolean) => {
    setSources((previous) =>
      value ? [...previous, provider] : previous.filter((item) => item !== provider),
    );
  }, []);

  const selectAllFields = useCallback(
    (value: boolean) => {
      if (!detailForWrite) return;
      setChecked((previous) => {
        if (previous === null) return previous;
        const next = { ...previous };
        for (const field of FIELD_ORDER) {
          if (hasFieldData(detailForWrite, field)) next[field] = value;
        }
        return next;
      });
    },
    [detailForWrite],
  );

  /** Deliberate close buttons may cancel a lookup, but never interrupt a write. */
  const requestClose = useCallback(() => {
    if (applying || manualSaving) return;
    onClose();
  }, [applying, manualSaving, onClose]);

  const requestDismiss = useCallback(() => {
    // Both dialogs listen for Escape. Only the notice may dismiss itself while
    // it is on top; the metadata operation and its results stay mounted.
    if (waitNoticeOpen) return;
    if (busy) {
      setWaitNoticeOpen(true);
      return;
    }
    requestClose();
  }, [busy, waitNoticeOpen, requestClose]);

  const candidates = result?.candidates ?? [];
  const errors = result?.errors ?? [];
  const searched = result !== null || searchError !== null;

  return (
    <>
    <Dialog
      open={open}
      onClose={requestDismiss}
      className="max-w-3xl"
      title={`${progressLabel ? `${progressLabel} · ` : ""}${mode === "manual" ? "自定义游戏资料" : "确认游戏作品"}`}
      description={
        mode === "manual"
          ? "填写游戏资料后保存，也可以返回搜索修改名称重新匹配。"
          : "从设置中启用的数据源搜索。请核对封面、名称和发售日，确认是同一作品后保存。"
      }
      footer={
        mode === "manual" ? (
          <>
            {onCancelBatch ? (
              <Button variant="ghost" onClick={onCancelBatch} disabled={manualSaving || applying}>
                结束本次导入
              </Button>
            ) : null}
            <Button variant="outline" onClick={requestClose} disabled={applying || manualSaving}>
              {draft ? "跳过此游戏" : "关闭"}
            </Button>
          </>
        ) : (
          <>
            {onCancelBatch ? (
              <Button variant="ghost" onClick={onCancelBatch} disabled={applying}>
                结束本次导入
              </Button>
            ) : null}
            <Button
              variant="ghost"
              onClick={() => setMode("manual")}
              disabled={applying}
              title="不联网，手动填写这些字段"
            >
              手动填写
            </Button>
            <Button variant="outline" onClick={requestClose} disabled={applying}>
              {draft ? "跳过此游戏" : "关闭"}
            </Button>
            {detail ? (
              <Button
                onClick={() => void apply()}
                loading={applying}
                disabled={applying || (selectedFields.length === 0 && !wantsCover)}
              >
                {draft ? "确认是同一作品并导入" : outcome === null
                  ? `应用所选字段（${selectedFields.length}）`
                  : "再次应用"}
              </Button>
            ) : null}
          </>
        )
      }
    >
      {mode === "manual" ? (
        <ManualEntryForm
          gameId={gameId}
          draft={importDraft}
          onCreated={onCreated}
          onSavingChange={setManualSaving}
          onSaved={onApplied}
          onBack={() => setMode("search")}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {draft?.archived ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant="secondary">已归档（无游戏文件）</Badge>
                <span>入库后自动标记为已卸载，无需本地路径。</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">游玩状态</span>
                <Select<GameStatus>
                  size="sm"
                  aria-label="游玩状态"
                  className="w-28"
                  value={draftStatus}
                  onValueChange={setDraftStatus}
                  disabled={applying}
                  options={GAME_STATUSES.map((status) => ({
                    value: status,
                    label: GAME_STATUS_LABELS[status],
                  }))}
                />
              </div>
            </div>
          ) : null}

          {localizationEnabled && detail ? (
            <p role="status" className="text-xs text-muted-foreground">
              标签使用离线词典显示中文；简介和保存的资料保留原文。
            </p>
          ) : null}

          <MetadataSearchForm
            query={query}
            onQueryChange={setQuery}
            onSubmit={() => { void runSearch(); }}
            searching={searching}
            applying={applying}
            manualSaving={manualSaving}
            preferencesReady={preferencesReady}
            orderedProviders={orderedProviders}
            sources={sources}
            enabledSources={enabledSources}
            defaultSource={defaultSource}
            onToggleSource={toggleSource}
            sourceSnapshot={sourceSnapshot}
            onRetrySource={(provider) => { void sourceSearch.retry(provider); }}
          />

          <MetadataApplyBar
            searchError={searchError}
            errors={errors}
            applyError={applyError}
            outcome={outcome}
            detailCoverUrl={detail?.coverUrl ?? null}
            onUseRemoteCover={() => { void applyRemoteCover(); }}
          />

          <MetadataCandidateList
            searching={searching}
            searched={searched}
            candidates={candidates}
            errorCount={errors.length}
            searchError={searchError}
            selected={selected}
            applying={applying}
            onChoose={(candidate) => { void choose(candidate); }}
            onManualMode={() => setMode("manual")}
          />

          <MetadataPreview
            detailLoading={detailLoading}
            detailError={detailError}
            selected={selected}
            detail={detail}
            detailForWrite={detailForWrite}
            displayDetail={displayDetail}
            titlePreference={titlePreference}
            descriptionOptions={descriptionOptions}
            descriptionChoiceValue={descriptionChoiceValue}
            onDescriptionChoice={setDescriptionChoice}
            defaultSource={defaultSource}
            applying={applying}
            busy={busy}
            checked={checked}
            existingValues={existingValues}
            existingCover={existingCover}
            coverChecked={coverChecked}
            onCoverChecked={setCoverChecked}
            onToggleField={toggleField}
            onSelectAllFields={selectAllFields}
            tagMode={tagMode}
            onTagMode={setTagMode}
            translateTag={t}
            onRetryDetail={() => { if (selected) void choose(selected); }}
            onDetailError={setDetailError}
          />
        </div>
      )}
    </Dialog>
    <ImportWaitDialog open={open && busy && waitNoticeOpen} onClose={() => setWaitNoticeOpen(false)} />
    </>
  );
}
