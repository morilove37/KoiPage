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
  metadataDetailByIds,
  metadataSearch,
  metadataSearchReconcile,
  settingsGet,
} from "@/lib/db";
import type {
  Game,
  GameDetail,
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
import { applyButtonLabel, applySelectionCount, missingOnlySelection, overwriteAllSelection } from './selection';
import {
  detectInlineIds,
  isUnambiguousInlineIdQuery,
  parseTwodfanId,
  parseVndbId,
  type MetadataIdLookup,
} from './id-lookup';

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
  /** Pre-filled VNDB / 2DFan IDs to immediately fetch on open. */
  initialIds?: MetadataIdLookup;
  /** Existing bound IDs (from an existing game) pre-filled into the ID lookup inputs. */
  savedIds?: MetadataIdLookup;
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
  initialIds,
  savedIds,
  autoSearchOnOpen = false,
  initialMode = "search",
  onClose,
  onApplied,
}: MetadataDialogProps) {
  const draftIdentity = draftKey ?? draft?.installPath;
  const initialVndbId = initialIds?.vndbId?.trim() ?? "";
  const initialTwodfanId = initialIds?.twodfanId?.trim() ?? "";
  const savedVndbId = savedIds?.vndbId?.trim() ?? "";
  const savedTwodfanId = savedIds?.twodfanId?.trim() ?? "";
  const effectiveInitialIds = useMemo<MetadataIdLookup | null>(() => {
    if (initialVndbId || initialTwodfanId) {
      return {
        ...(initialVndbId ? { vndbId: initialVndbId } : {}),
        ...(initialTwodfanId ? { twodfanId: initialTwodfanId } : {}),
      };
    }
    if (draft && initialMode !== "manual" && draft.title.trim()) {
      return detectInlineIds(draft.title);
    }
    return null;
  }, [initialVndbId, initialTwodfanId, draft, initialMode]);

  const [mode, setMode] = useState<"search" | "manual">("search");
  const [lookupMode, setLookupMode] = useState<"search" | "id">("search");
  const [draftStatus, setDraftStatus] = useState<GameStatus>(draft?.status ?? "completed");

  // --- search step ---------------------------------------------------------
  const [query, setQuery] = useState("");
  const [searchedTitle, setSearchedTitle] = useState("");
  const [vndbIdInput, setVndbIdInput] = useState("");
  const [twodfanIdInput, setTwodfanIdInput] = useState("");
  const [idInputError, setIdInputError] = useState<string | null>(null);
  const [activeIdLookup, setActiveIdLookup] = useState<MetadataIdLookup | null>(null);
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
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const orderedProviders = useMemo(() => enabledSources.includes(defaultSource)
    ? [defaultSource, ...enabledSources.filter(provider => provider !== defaultSource)] : enabledSources, [defaultSource, enabledSources]);

  // Only re-run when the dialog opens or another game/draft is shown. The
  // latest values are read through a ref so the effect stays keyed on the
  // session identity alone: a background library refresh that only renames the
  // game (new `initialQuery`, new `effectiveInitialIds` object identity, new
  // callback props) must not flip `preferencesReady`/`settingsLoaded` back to
  // false and stall an in-progress search or id lookup.
  const settingsInputs = useRef({ effectiveInitialIds });
  settingsInputs.current = { effectiveInitialIds };
  useEffect(() => {
    if (!open) return;
    const { effectiveInitialIds: ids } = settingsInputs.current;
    setPreferencesReady(false);
    setSettingsLoaded(false);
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
          setSettingsLoaded(true);
          if (!providers.length && !ids) {
            setSearching(false);
            setSearchError('没有启用的数据源，请先在设置中勾选搜索数据源。');
          }
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setSearching(false);
          setDetailLoading(false);
          const msg = `读取搜索数据源设置失败：${errorMessage(cause)}`;
          if (ids) setDetailError(msg);
          else setSearchError(msg);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, gameId, draftIdentity]);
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
  const autoIdKeyRef = useRef("");
  /** Identity of the open session; a background refresh that only renames the
   * game must not reset the search, candidates or manual draft in progress. */
  const resetKey = `${gameId ?? draftIdentity ?? ""}`;
  const resetKeyRef = useRef<string | null>(null);
  /** Whether the manual form was ever opened for this session. It stays mounted
   * (hidden) afterwards so switching search ↔ manual never destroys its draft. */
  const [manualMounted, setManualMounted] = useState(false);
  useEffect(() => {
    if (open && mode === "manual") setManualMounted(true);
  }, [open, mode]);

  // Reset only when the dialog opens (false → true) or switches to another
  // game/draft. `initialQuery` is deliberately not a dependency: a background
  // library refresh that renames the game used to wipe an in-progress search.
  // The latest values are read through a ref so the effect stays keyed on the
  // session identity alone.
  const resetInputs = useRef({ initialMode, draftStatus: draft?.status, initialQuery, effectiveInitialIds, savedVndbId, savedTwodfanId, autoSearchOnOpen });
  resetInputs.current = { initialMode, draftStatus: draft?.status, initialQuery, effectiveInitialIds, savedVndbId, savedTwodfanId, autoSearchOnOpen };
  useEffect(() => {
    if (!open) {
      resetKeyRef.current = null;
      return;
    }
    if (resetKeyRef.current === resetKey) return;
    resetKeyRef.current = resetKey;
    const inputs = resetInputs.current;
    sourceSearch.cancel();
    detailSeq.current += 1; // invalidate any in-flight detail request
    setMode(inputs.initialMode);
    if (inputs.initialMode === "manual") setManualMounted(true);
    setLookupMode(inputs.effectiveInitialIds ? "id" : "search");
    setDraftStatus(inputs.draftStatus ?? "completed");
    setQuery(inputs.effectiveInitialIds ? "" : (inputs.initialQuery?.trim() ?? ""));
    setSearchedTitle("");
    setVndbIdInput(inputs.effectiveInitialIds?.vndbId ?? inputs.savedVndbId);
    setTwodfanIdInput(inputs.effectiveInitialIds?.twodfanId ?? inputs.savedTwodfanId);
    setIdInputError(null);
    setActiveIdLookup(inputs.effectiveInitialIds);
    setSources([]);
    setSearching(inputs.autoSearchOnOpen && !inputs.effectiveInitialIds && Boolean(inputs.initialQuery?.trim()));
    setResult(null);
    setSearchError(null);
    setSelected(null);
    setDetail(null);
    setDescriptionChoice(null);
    setDetailLoading(inputs.initialMode !== "manual" && Boolean(inputs.effectiveInitialIds));
    setDetailError(null);
    setChecked(null);
    setCoverChecked(false);
    setTagMode("merge");
    setApplying(false);
    setApplyError(null);
    setOutcome(null);
    return () => { sourceSearch.cancel(); detailSeq.current += 1; };
  }, [open, resetKey, sourceSearch]);

  const applyFetchedDetail = useCallback((
    found: MetadataDetail,
    current: GameDetail | null,
    fallbackTitle: string,
  ) => {
    const values = current ? currentMetadataValues(current, current.tags.map(String)) : null;
    setExistingValues(values);
    setExistingCover(Boolean(current?.coverPath?.trim()));
    setDetail(found);
    setDescriptionChoice(defaultDescriptionChoice(found, defaultSource));
    const resolvedTitle = titleFor(found, titlePreference) || fallbackTitle;
    setChecked(protectExistingFields(defaultChecked({ ...found, title: resolvedTitle, titleZh: null }), values));
    // Only offer the cover when there is something to download.
    setCoverChecked(Boolean(found.coverUrl?.trim()) && !current?.coverPath?.trim());
  }, [defaultSource, titlePreference]);

  const fetchByIds = useCallback(async (ids: MetadataIdLookup) => {
    const seq = detailSeq.current + 1;
    detailSeq.current = seq;
    sourceSearch.cancel();
    setSearching(false);
    setSearchError(null);
    setResult(null);
    setSelected(null);
    setActiveIdLookup(ids);
    setExistingValues(null);
    setExistingCover(false);
    setDetail(null);
    setDescriptionChoice(null);
    setDetailError(null);
    setIdInputError(null);
    setDetailLoading(true);
    setChecked(null);
    setCoverChecked(false);
    setTagMode("merge");
    setApplyError(null);
    setOutcome(null);

    try {
      const [found, current] = await Promise.all([
        metadataDetailByIds(ids, true),
        gameId === undefined ? Promise.resolve(null) : gameGet(gameId),
      ]);
      if (!aliveRef.current || seq !== detailSeq.current) return;
      const fallback = draft?.title.trim() || initialQuery?.trim() || "";
      applyFetchedDetail(found, current, fallback);
    } catch (cause) {
      if (!aliveRef.current || seq !== detailSeq.current) return;
      setDetailError(errorMessage(cause));
    } finally {
      if (aliveRef.current && seq === detailSeq.current) setDetailLoading(false);
    }
  }, [sourceSearch, gameId, draft, initialQuery, applyFetchedDetail]);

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
    setIdInputError(null);
    setActiveIdLookup(null);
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

  const switchToDetectedIds = useCallback((ids: MetadataIdLookup) => {
    setLookupMode("id");
    setVndbIdInput(ids.vndbId ?? "");
    setTwodfanIdInput(ids.twodfanId ?? "");
    setIdInputError(null);
    void fetchByIds(ids);
  }, [fetchByIds]);

  const runSearch = useCallback(
    () => {
      if (isUnambiguousInlineIdQuery(query)) {
        const detected = detectInlineIds(query);
        if (detected) {
          switchToDetectedIds(detected);
          return Promise.resolve();
        }
      }
      return preferencesReady ? performSearch(query, sources.filter(provider => enabledSources.includes(provider))) : Promise.resolve();
    },
    [query, switchToDetectedIds, preferencesReady, performSearch, sources, enabledSources],
  );

  const runIdLookup = useCallback(() => {
    const vndb = parseVndbId(vndbIdInput);
    const twodfan = parseTwodfanId(twodfanIdInput);
    if (vndb.error || twodfan.error) {
      setIdInputError(vndb.error ?? twodfan.error);
      return;
    }
    if (!vndb.id && !twodfan.id) {
      setIdInputError("请至少填写 VNDB ID 或 2DFan ID。");
      return;
    }
    void fetchByIds({
      ...(vndb.id ? { vndbId: vndb.id } : {}),
      ...(twodfan.id ? { twodfanId: twodfan.id } : {}),
    });
  }, [vndbIdInput, twodfanIdInput, fetchByIds]);

  // Keyed on the session identity: a background rename (initialQuery change)
  // must not fire a second automatic search over the one already in progress.
  useEffect(() => {
    if (!open) { autoSearchKeyRef.current = ""; return; }
    if (!autoSearchOnOpen || effectiveInitialIds || !preferencesReady) return;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initialQuery is read at fire time; only the session identity may re-trigger.
  }, [open, resetKey, autoSearchOnOpen, Boolean(effectiveInitialIds), performSearch, preferencesReady, enabledSources]);

  useEffect(() => {
    if (!open) { autoIdKeyRef.current = ""; return; }
    if (!settingsLoaded || !effectiveInitialIds || initialMode === "manual") return;
    const key = `${gameId ?? draftIdentity}\n${effectiveInitialIds.vndbId ?? ""}\n${effectiveInitialIds.twodfanId ?? ""}`;
    if (autoIdKeyRef.current === key) return;
    const timer = window.setTimeout(() => {
      autoIdKeyRef.current = key;
      void fetchByIds(effectiveInitialIds);
    }, 0);
    return () => { window.clearTimeout(timer); };
  }, [open, settingsLoaded, effectiveInitialIds, initialMode, gameId, draftIdentity, fetchByIds]);

  const choose = useCallback(async (candidate: MetadataCandidate) => {
    const seq = detailSeq.current + 1;
    detailSeq.current = seq;
    setSelected(candidate);
    setActiveIdLookup(null);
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
      applyFetchedDetail(found, current, searchedTitle);
    } catch (cause) {
      if (!aliveRef.current || seq !== detailSeq.current) return;
      setDetailError(errorMessage(cause));
    } finally {
      if (aliveRef.current && seq === detailSeq.current) setDetailLoading(false);
    }
  }, [searchedTitle, gameId, applyFetchedDetail]);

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

  /** 「仅补全空字段」: untick everything that already has a value locally. */
  const selectMissingOnly = useCallback(() => {
    if (!detailForWrite) return;
    setChecked(missingOnlySelection(detailForWrite, existingValues));
    setCoverChecked(Boolean(detail?.coverUrl?.trim()) && !existingCover);
  }, [detailForWrite, existingValues, existingCover, detail]);

  /** 「全选覆盖（含封面）」: tick every available field and the cover. */
  const selectOverwriteAll = useCallback(() => {
    if (!detailForWrite) return;
    setChecked(overwriteAllSelection(detailForWrite));
    setCoverChecked(Boolean(detail?.coverUrl?.trim()));
  }, [detailForWrite, detail]);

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
  const detectedInlineIds = useMemo(
    () => (lookupMode === "search" ? detectInlineIds(query) : null),
    [lookupMode, query],
  );

  return (
    <>
    <Dialog
      open={open}
      onClose={requestDismiss}
      className="max-w-3xl" workspaceSize="large"
      // The apply status (error / outcome) stays pinned above the footer, so it
      // is visible the moment a write finishes even when the body is scrolled.
      description={
        <span className="block">
          {mode === "manual"
            ? "填写游戏资料后保存，也可以返回搜索修改名称重新匹配。"
            : lookupMode === "id"
              ? "直接通过 VNDB 或 2DFan 条目 ID / 链接获取资料。请核对封面、名称和发售日，确认后保存。"
              : "从设置中启用的数据源搜索。请核对封面、名称和发售日，确认是同一作品后保存。"}
        </span>
      }
      title={`${progressLabel ? `${progressLabel} · ` : ""}${mode === "manual" ? "自定义游戏资料" : "确认游戏作品"}`}
      footer={
        <div className="flex w-full flex-col gap-2">
          {mode !== "manual" ? (
            <MetadataApplyBar
              searchError={searchError}
              errors={errors}
              applyError={applyError}
              outcome={outcome}
              detailCoverUrl={detail?.coverUrl ?? null}
              onUseRemoteCover={() => { void applyRemoteCover(); }}
            />
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {mode === "manual" ? (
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
                  <>
                    {outcome !== null && !importDraft ? (
                      <Button variant="outline" onClick={requestClose} disabled={applying}>完成并关闭</Button>
                    ) : null}
                    <Button
                      onClick={() => void apply()}
                      loading={applying}
                      disabled={applying || applySelectionCount(selectedFields.length, wantsCover) === 0}
                    >
                      {applyButtonLabel({ draft: Boolean(draft), outcomeShown: outcome !== null, selectedFields: selectedFields.length, wantsCover })}
                    </Button>
                  </>
                ) : null}
              </>
            )}
          </div>
        </div>
      }
    >
      {/* The manual form stays mounted after its first visit: switching back to
          search (or opening another candidate) must not discard what was typed. */}
      {manualMounted || mode === "manual" ? (
        <div hidden={mode !== "manual"} className="motion-safe:animate-fade-in flex flex-col gap-4">
        <ManualEntryForm
          gameId={gameId}
          draft={importDraft}
          onCreated={onCreated}
          onSavingChange={setManualSaving}
          onSaved={onApplied}
          onBack={() => setMode("search")}
        />
        </div>
      ) : null}
      {mode !== "manual" ? (
        <div className="motion-safe:animate-fade-in flex flex-col gap-4">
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
            lookupMode={lookupMode}
            onLookupModeChange={(next) => {
              setLookupMode(next);
              setIdInputError(null);
              if (next === "id") {
                setSearchError(null);
              } else if (settingsLoaded && enabledSources.length === 0) {
                setSearchError("没有启用的数据源，请先在设置中勾选搜索数据源。");
              }
            }}
            query={query}
            onQueryChange={setQuery}
            onSubmit={() => { void runSearch(); }}
            vndbIdInput={vndbIdInput}
            onVndbIdChange={(value) => {
              setIdInputError(null);
              setVndbIdInput(value);
            }}
            twodfanIdInput={twodfanIdInput}
            onTwodfanIdChange={(value) => {
              setIdInputError(null);
              setTwodfanIdInput(value);
            }}
            idLoading={detailLoading && activeIdLookup !== null}
            idValidationError={idInputError}
            onSubmitIds={runIdLookup}
            detectedInlineIds={detectedInlineIds}
            onUseDetectedIds={switchToDetectedIds}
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

          {lookupMode === "search" ? (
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
          ) : null}

          <MetadataPreview
            detailLoading={detailLoading}
            detailError={detailError}
            selected={selected}
            idLookup={activeIdLookup}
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
            onSelectMissingOnly={selectMissingOnly}
            onSelectOverwriteAll={selectOverwriteAll}
            tagMode={tagMode}
            onTagMode={setTagMode}
            translateTag={t}
            onRetryDetail={() => {
              if (selected) void choose(selected);
              else if (activeIdLookup) void fetchByIds(activeIdLookup);
            }}
            onDetailError={setDetailError}
          />
        </div>
      ) : null}
    </Dialog>
    <ImportWaitDialog open={open && busy && waitNoticeOpen} onClose={() => setWaitNoticeOpen(false)} />
    </>
  );
}
