import { GAME_STATUS_I18N_KEYS } from "@/features/i18n/status-label";
import { useTranslate } from "@/lib/i18n";
/**
 * GameDetailPage 的状态与副作用集合。
 *
 * 为什么单独抽成一个 hook：详情页原本 1194 行，把「数据加载 / 草稿编辑 / 标签写入 /
 * 事件订阅」和 JSX 混在一个函数里，任何一处改动都要在千行文件里定位。这里只做
 * 原样搬运——所有 useState / useEffect / useCallback 的顺序、依赖数组与内部逻辑都
 * 保持逐行一致，因此行为与拆分前完全相同；主文件只负责 loading/error 早返回和布局。
 */
import type { SyncReport } from "@/features/bangumi-sync/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@/lib/logging";
import { returnFromGameDetail } from "@/lib/game-detail-transition";

import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { useGameInstallation } from '@/features/installation/store';
import { useCoverCropEditor } from "@/features/covers/CoverCropEditor";
import { useGameCover } from "@/features/covers/store";
import { effectiveCoverPath } from "@/features/covers/model";
import { launchPresetsGet } from "@/features/launch/preset-api";
import { resolveLaunchTarget } from "@/features/launch/launch-decision";
import { useGameLauncher } from "@/features/launch/useGameLauncher";
import { useGameProcess } from "@/features/launch/useGameProcess";
import { errorMessage } from "@/features/io/io";
import type { GameExitedPayload } from "@/features/io/io";
import { backlogAdd } from "@/features/backlog/api";
import { applyQueuedGameIdsWrite, refreshQueuedGameIds, useQueuedGameIds } from "@/features/backlog/queue-store";
import {
  gameDelete,
  gameGet,
  gameUpdate,
  playSessionsList,
} from "@/lib/db";
import { useAppStore } from "@/store/app";
import { useLocalizedTags } from "@/lib/localization";
import { roundRating } from "@/lib/rating";
import { isFavorite } from "@/types/game";
import type { GameDetail, GamePatch, GameStatus, PlaySession, Tag } from "@/types/game";

import { detailFields, detailPatchFor, launchPathUnavailable } from "../detail-edits";
import type { DetailSection, GamePathState } from "../detail-edits";
import { useDetailTags } from "../useDetailTags";
import { orNull, toForm } from "./form-state";
import type { FormState, HistoryResult } from "./form-state";
import { detailTabs, requestedTab } from "./shared";
import { OPEN_PATHS_EVENT } from '@/features/launch/open-paths';
import type { OpenPathsDetail } from '@/features/launch/open-paths';
import type { DetailTab } from "./shared";

export function useGameDetailState() {
  const t = useTranslate();
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const gameId = Number(id);
  const installation = useGameInstallation(gameId);
  const { preferences: coverPreferences } = useGameCover(gameId);
  const playTimeRevision = useAppStore((s) => s.playTimeRevision);

  const [game, setGame] = useState<GameDetail | null>(null);
  const [coverSize, setCoverSize] = useState<{ path: string | null; width: number; height: number } | null>(null);
  const cropEditor = useCoverCropEditor({ gameId, sourcePath: game?.coverPath ?? null, title: game?.title ?? '', dimensions: coverSize });
  const [sessionRevision, setSessionRevision] = useState(0);
  const [sessionResult, setSessionResult] = useState<HistoryResult | null>(null);
  const sessionRead = useRef<{ gameId: number; revision: number; promise: Promise<PlaySession[]> } | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const formBaseline = useRef<FormState | null>(null);
  const tagBaseline = useRef<number[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [newTagName, setNewTagName] = useState("");
  const [pendingTagNames, setPendingTagNames] = useState<string[]>([]);
  const [tagError, setTagError] = useState<string | null>(null);
  const [tab, setTab] = useState(() => requestedTab(searchParams));
  const contentRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const moreActions = useRef<HTMLDetailsElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const [editingInfo, setEditingInfo] = useState(false);
  const [expandedDescription, setExpandedDescription] = useState(false);
  const [expandedTags, setExpandedTags] = useState(false);
  const [pathCheck, setPathCheck] = useState<{ key: string; state?: GamePathState } | null>(null);
  const [choosingLauncher, setChoosingLauncher] = useState(false);

  useEffect(() => {
    setEditingInfo(false);
    setExpandedDescription(false);
    setExpandedTags(false);
  }, [gameId]);

  useEffect(() => {
    setTab(requestedTab(searchParams));
  }, [searchParams]);

  // B4：应用级启动弹窗（全局快捷键 / 命令面板）里点「前往路径与启动」时，
  // 弹窗只能关闭自己；这里监听跳转请求，切到「路径与启动」分区并把地址栏
  // 同步为 ?tab=files，刷新后仍停留在同一分区。
  useEffect(() => {
    const onOpenPaths = (event: Event) => {
      if ((event as CustomEvent<OpenPathsDetail>).detail?.gameId !== gameId) return;
      selectTab('files');
      if (requestedTab(searchParams) !== 'files') setSearchParams({ tab: 'files' }, { replace: true });
    };
    window.addEventListener(OPEN_PATHS_EVENT, onOpenPaths);
    return () => window.removeEventListener(OPEN_PATHS_EVENT, onOpenPaths);
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusSaving, setStatusSaving] = useState(false);
  const statusPending = useRef(false);
  const twodfanBusy = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [metadataOpen, setMetadataOpen] = useState(false);
  /** Set once metadata was written, so closing the dialog triggers one reload. */
  const [metadataDirty, setMetadataDirty] = useState(false);
  const [confirmMetadata, setConfirmMetadata] = useState(false);
  const process = useGameProcess(gameId);
  const launching = process.status === "starting";
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const queuedIds = useQueuedGameIds();
  // 进详情页时对一次队列快照：菜单和详情共用这份 id 集合，「已在待玩队列中」
  // 的置灰状态才不会是上次会话留下的旧结论。
  useEffect(() => {
    void refreshQueuedGameIds();
  }, [gameId]);
  const loadRequest = useRef(0);
  const quietRequest = useRef(0);
  const loadingGame = useRef(true);
  const quietRefreshQueued = useRef(false);
  const needsTags = game?.id === gameId && (tab === "tags" || (tab === "info" && game.tags.length > 0));
  const tagCatalog = useDetailTags(needsTags ? gameId : null, game?.tags);
  const allTags = tagCatalog.tags;
  const tagCatalogReady = !tagCatalog.loading && tagCatalog.error === null;
  const { t: translateTag } = useLocalizedTags(needsTags && allTags.length > 0);
  const visibleHistory = !loading && game?.id === gameId && tab === "history";
  const historyResult = sessionResult?.gameId === gameId ? sessionResult : null;
  const historySettled = historyResult?.revision === sessionRevision;
  const historyError = historySettled ? historyResult.error : null;

  const refreshHistory = useCallback(() => setSessionRevision(value => value + 1), []);

  useEffect(() => {
    if (!visibleHistory || historySettled) return;
    let pending = sessionRead.current;
    if (pending?.gameId !== gameId || pending.revision !== sessionRevision) {
      pending = { gameId, revision: sessionRevision, promise: playSessionsList(gameId, 50) };
      sessionRead.current = pending;
    }
    let active = true;
    void pending.promise.then(rows => {
      if (active) setSessionResult({ gameId, revision: sessionRevision, rows, error: null });
    }).catch(cause => {
      if (!active) return;
      setSessionResult(current => ({
        gameId, revision: sessionRevision,
        rows: current?.gameId === gameId ? current.rows : null,
        error: errorMessage(cause),
      }));
    });
    return () => { active = false; };
  }, [gameId, historySettled, sessionRevision, visibleHistory]);

  const checkedPathKey = JSON.stringify([game?.id, game?.exePath, game?.installPath]);
  const savedGameId = game?.id;
  useEffect(() => {
    if (!savedGameId || savedGameId !== gameId) return;
    let live = true;
    let request = 0;
    const check = () => {
      const current = ++request;
      void invoke<Array<{ state: GamePathState }>>("game_paths_check", { gameId }).then(rows => {
        if (live && current === request) setPathCheck({ key: checkedPathKey, state: rows[0]?.state });
      }).catch(() => {});
    };
    check();
    window.addEventListener("focus", check);
    return () => { live = false; window.removeEventListener("focus", check); };
  }, [checkedPathKey, gameId, savedGameId]);

  /**
   * Whether this detail view can pop the history stack. A game opened from the
   * library list gets `history.state.idx > 0`, so `navigate(-1)` returns to the
   * exact list position/filters the user came from. A deep link or a reload
   * starts at idx 0, where going back would leave the app — so those fall back
   * to the library route instead.
   */
  const canGoBackRef = useRef(false);
  if (!canGoBackRef.current) {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    canGoBackRef.current = typeof idx === "number" && idx > 0;
  }
  /** Refresh the saved game while leaving its drafts and open dialogs intact. */
  const refreshSavedGame = useCallback(async () => {
    if (!Number.isFinite(gameId)) return;
    // A game event received during the first read must still be reflected once
    // that read establishes the draft baseline.
    if (loadingGame.current) {
      quietRefreshQueued.current = true;
      return;
    }
    const loadVersion = loadRequest.current;
    const request = ++quietRequest.current;
    try {
      const detail = await gameGet(gameId);
      if (loadVersion === loadRequest.current && request === quietRequest.current) {
        setGame(current => current?.id === gameId ? detail : current);
        // 补丁安装向导里「设为默认启动」会直接写库（exePath）。这里把新的启动文件同步进
        // 文件分区草稿与基线：只在该字段没有未保存修改时覆盖，避免吞掉用户正在编辑的内容。
        // 否则界面仍显示旧 exePath，用户再点一次保存会把刚设好的汉化启动器改回原版。
        const baseline = formBaseline.current;
        const nextExe = detail.exePath ?? '';
        if (baseline && baseline.exePath !== nextExe) {
          setForm(current => current && current.exePath === baseline.exePath
            ? { ...current, exePath: nextExe }
            : current);
          formBaseline.current = { ...baseline, exePath: nextExe };
        }
      }
    } catch {
      // A failed background refresh leaves the last saved state in place.
    }
  }, [gameId]);

  const load = useCallback(async () => {
    const request = ++loadRequest.current;
    if (!Number.isFinite(gameId)) {
      setError(t("useGameDetailState.invalidGameID", { count: id ?? "" }));
      setLoading(false);
      return;
    }
    loadingGame.current = true;
    setLoading(true);
    setError(null);
    try {
      const detail = await gameGet(gameId);
      if (request !== loadRequest.current) return;
      setGame(detail);
      const draft = toForm(detail);
      formBaseline.current = draft;
      tagBaseline.current = detail.tags;
      setForm(draft);
      setSelectedTagIds(detail.tags);
      setNewTagName("");
      setPendingTagNames([]);
      setTagError(null);
    } catch (cause) {
      if (request === loadRequest.current) setError(errorMessage(cause));
    } finally {
      if (request === loadRequest.current) {
        loadingGame.current = false;
        setLoading(false);
        if (quietRefreshQueued.current) {
          quietRefreshQueued.current = false;
          void refreshSavedGame();
        }
      }
    }
  }, [gameId, id, refreshSavedGame, t]);

  useEffect(() => {
    const requestRef = loadRequest;
    void load();
    return () => { requestRef.current++; };
  }, [load]);

  /** Back out of the detail view, preferring the real previous page. */
  const goBack = useCallback(() => {
    // The decision is frozen at mount (`canGoBackRef`) so entries pushed *after*
    // this page opened — a tag link to /tags, say — cannot redirect 返回 to a
    // sibling page instead of the library the user came from.
    if (canGoBackRef.current) returnFromGameDetail(() => navigate(-1), true);
    else returnFromGameDetail(() => navigate("/library"));
  }, [navigate]);

  const refreshQuietly = useCallback(() => {
    refreshHistory();
    void refreshSavedGame();
  }, [refreshHistory, refreshSavedGame]);

  const lastPlayTimeRevision = useRef(playTimeRevision);
  useEffect(() => {
    if (lastPlayTimeRevision.current === playTimeRevision) return;
    lastPlayTimeRevision.current = playTimeRevision;
    void refreshQuietly();
  }, [playTimeRevision, refreshQuietly]);

  const launcher = useGameLauncher(() => void refreshQuietly());

  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    void listen<SyncReport>('bangumi-sync-updated', ({ payload }) => {
      if (!alive || (payload.downloaded <= 0 && payload.errors <= 0)) return;
      // Refresh saved state only; personal sync must never reset the draft.
      void refreshSavedGame();
    }).then(cleanup => {
      if (alive) unlisten = cleanup; else cleanup();
    }).catch(() => {});
    return () => { alive = false; unlisten?.(); };
  }, [refreshSavedGame]);

  /**
   * Play time is accumulated by the Rust side when the launched process exits,
   * which then emits `game-exited`. Nothing was listening, so the displayed
   * 游玩时长 stayed stale until the page was navigated away from and back.
   */
  useEffect(() => {
    if (!Number.isFinite(gameId)) return;
    let unlisten: UnlistenFn | null = null;
    let cancelled = false;

    void listen<GameExitedPayload>("game-exited", (event) => {
      if (cancelled || event.payload.gameId !== gameId) return;
      void refreshQuietly();
    })
      .then((dispose) => {
        // The listener may resolve after unmount; dispose immediately in that case.
        if (cancelled) dispose();
        else unlisten = dispose;
      })
      .catch(() => {
        // Losing the live update is not fatal: the totals refresh on next load.
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [gameId, refreshQuietly]);

  const tagById = useMemo(() => {
    const map = new Map<number, Tag>();
    for (const tag of allTags) map.set(tag.id, tag);
    return map;
  }, [allTags]);

  const addTag = () => {
    if (saving || !tagCatalogReady) return;
    const name = newTagName.trim();
    if (!name) {
      setTagError(t("useGameDetailState.enterATagName"));
      return;
    }
    const key = name.toLowerCase();
    const original = allTags.find(tag => tag.name.toLowerCase() === key);
    const translated = allTags.filter(tag => translateTag(tag.name).toLowerCase() === key);
    if (!original && translated.length > 1) {
      setTagError(t("useGameDetailState.severalTagsShareThisNameSelect"));
      return;
    }
    const existing = original ?? translated[0];
    if (existing) {
      setSelectedTagIds(current => current.includes(existing.id) ? current : [...current, existing.id]);
    } else {
      setPendingTagNames(current => current.some(item => item.toLowerCase() === key) ? current : [...current, name]);
    }
    setNewTagName("");
    setTagError(null);
  };

  /** Only fields the user actually changed, so a save never clobbers siblings. */
  const buildPatch = (): GamePatch | null => {
    const baseline = formBaseline.current;
    if (!form || !baseline) return null;
    const entries: Array<[keyof GamePatch, GamePatch[keyof GamePatch]]> = [];
    for (const field of [...detailFields.info, ...detailFields.files]) {
      const value = form[field].trim();
      if (value === baseline[field].trim()) continue;
      if (field === "rating") entries.push([field, value === "" ? null : roundRating(Number(value))]);
      else if (field === "title" || field === "installPath") entries.push([field, value]);
      else entries.push([field, orNull(value)]);
    }
    const patch: GamePatch = Object.fromEntries(entries);
    const currentTags = [...tagBaseline.current].sort((a, b) => a - b);
    const nextTags = [...selectedTagIds].sort((a, b) => a - b);
    if (currentTags.join(",") !== nextTags.join(",")) patch.tags = nextTags;
    if (pendingTagNames.length > 0) patch.tagNames = pendingTagNames;

    return patch;
  };

  function resetDraft(section: "info" | "files", source: GameDetail) {
    const restored = toForm(source);
    const fields: readonly (keyof FormState)[] = detailFields[section];
    const restoreSection = (current: FormState) => {
      const next = { ...current };
      for (const field of fields) next[field] = restored[field];
      return next;
    };
    if (formBaseline.current) formBaseline.current = restoreSection(formBaseline.current);
    setForm(current => current ? restoreSection(current) : current);
  }

  function closeInfoEditor() {
    setEditingInfo(false);
    requestAnimationFrame(() => editButton.current?.focus());
  }

  function cancelEdits(section: DetailSection) {
    if (!game || saving) return;
    setError(null);
    if (section === "tags") {
      tagBaseline.current = game.tags;
      setSelectedTagIds(game.tags);
      setPendingTagNames([]);
      setNewTagName("");
      setTagError(null);
    } else {
      resetDraft(section, game);
      if (section === "info") closeInfoEditor();
    }
  }

  const save = async (section: DetailSection) => {
    if (!game || !form || saving || statusPending.current) return;
    if (section === "tags" && !tagCatalogReady) return;
    if (section === "info") {
      if (!form.title.trim()) { setError(t("useGameDetailState.titleIsRequired")); return; }
      const rating = Number(form.rating);
      if (form.rating.trim() && (!Number.isFinite(rating) || rating < 0 || rating > 10)) {
        setError(t("useGameDetailState.enterARatingFrom0To"));
        return;
      }
    }
    if (section === "files" && !installation.archived && !form.installPath.trim()) { setError(t("useGameDetailState.installationPathIsRequired")); return; }
    const patch = detailPatchFor(buildPatch() ?? {}, section);
    if (!Object.keys(patch).length) return;

    setSaving(true);
    setError(null);
    try {
      const updated = await gameUpdate(gameId, patch);
      if (section === "tags") {
        const detail = await gameGet(gameId);
        quietRequest.current++;
        setGame(detail);
        tagBaseline.current = detail.tags;
        setSelectedTagIds(detail.tags);
        setPendingTagNames([]);
        setNewTagName("");
        setTagError(null);
      } else {
        quietRequest.current++;
        setGame(current => current?.id === updated.id ? { ...current, ...updated } : current);
        resetDraft(section, { ...updated, tags: game.tags });
        if (section === "info") closeInfoEditor();
      }
      toast(t("useGameDetailState.saved"));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  function selectTab(value: string) {
    // Tabs 组件回调给的是 string，而 tab 的状态是分区名的联合类型。
    // 未知值落回 info，避免把不存在的分区名塞进状态后没有任何分支渲染。
    setTab(detailTabs.includes(value as DetailTab) ? (value as DetailTab) : "info");
  }

  /** Open an external page (2DFan topic, VNDB entry) in the system browser. */
  function openExternal(url: string) {
    void openUrl(url).catch(cause => setError(errorMessage(cause)));
  }

  /** Bind a 2DFan subject to this game, then refresh so the guide list loads. */
  const bindTwodfanSubject = useCallback(async (subjectId: string) => {
    // One bind/unbind request at a time: a second click while the first write
    // is in flight would race the DB update and could clear a fresh binding.
    if (twodfanBusy.current) return;
    twodfanBusy.current = true;
    setSaving(true);
    setError(null);
    try {
      // An empty id means "unbind": the backend treats blank as absent.
      const nextId = subjectId.trim() || null;
      const updated = await gameUpdate(gameId, { twodfanId: nextId });
      setGame(current => current?.id === updated.id ? { ...current, ...updated } : current);
      if (formBaseline.current) formBaseline.current = { ...formBaseline.current, twodfanId: nextId ?? "" };
      setForm(current => current ? { ...current, twodfanId: nextId ?? "" } : current);
      toast(nextId ? t("useGameDetailState.item2dfanGameLinked") : t("guide.unbound"));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      twodfanBusy.current = false;
      setSaving(false);
    }
  }, [gameId, toast, t]);

  async function chooseLaunchFile() {
    if (!game || choosingLauncher) return;
    selectTab("files");
    setChoosingLauncher(true);
    setError(null);
    try {
      const path = await open({
        title: t("useGameDetailState.chooseTheGameExecutable"),
        defaultPath: game.installPath || undefined,
        filters: [{ name: t("ui.fileFilter"), extensions: ["exe", "bat", "cmd"] }],
      });
      if (typeof path === "string") {
        setForm(current => current ? { ...current, exePath: path } : current);
        // 选定即持久化：顶部主按钮随即变为「开始游戏」，不必再滚回底部点保存。
        // 成功才更新基线与只读快照；失败保留草稿并给出错误，表单底部仍可手动保存重试。
        const updated = await gameUpdate(gameId, { exePath: path });
        quietRequest.current++;
        setGame(current => current?.id === gameId ? { ...current, ...updated, tags: current.tags } : current);
        setForm(current => current ? { ...current, exePath: updated.exePath ?? "" } : current);
        if (formBaseline.current) formBaseline.current = { ...formBaseline.current, exePath: updated.exePath ?? "" };
        toast(t("useGameDetailState.launchFileSaved"));
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setChoosingLauncher(false);
    }
  }

  /**
   * 行内快速笔记：直接写库，不经过整页资料表单的草稿与保存按钮。
   * 只把已保存的 notes 同步进表单与基线——若用户正在编辑其它资料字段，
   * 那些草稿保持原样；同时刷新只读的 game.notes 让卡片立即显示新内容。
   */
  const quickSaveNote = useCallback(async (notes: string): Promise<boolean> => {
    if (!Number.isFinite(gameId)) return false;
    const value = notes.trim();
    setError(null);
    try {
      const updated = await gameUpdate(gameId, { notes: value === "" ? null : value });
      quietRequest.current++;
      setGame(current => current?.id === gameId ? { ...current, ...updated, tags: current.tags } : current);
      const savedNotes = updated.notes ?? "";
      setForm(current => current ? { ...current, notes: savedNotes } : current);
      if (formBaseline.current) formBaseline.current = { ...formBaseline.current, notes: savedNotes };
      toast(t("info.quickNoteSaved"));
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    }
  }, [gameId, t, toast]);

  async function openInstallFolder() {
    setError(null);
    try {
      await invoke<void>("game_open_install_directory", { gameId });
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  /**
   * 加入待玩队列。
   *
   * 详情页不渲染队列列表，所以写入后只把回包灌进共享快照（菜单/详情据此变灰），
   * 待玩面板下次打开会自己读一次。
   */
  const addToBacklog = async () => {
    if (!game) return;
    setError(null);
    try {
      const queue = await backlogAdd(game.id);
      applyQueuedGameIdsWrite(queue);
      toast(t("useGameDetailState.addedToYourBacklog", { count: game.title }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const toggleFavorite = async () => {
    if (!game) return;
    const next = isFavorite(game) ? 0 : 1;
    setGame(current => current?.id === gameId ? { ...current, favorite: next } : current);
    try {
      await gameUpdate(gameId, { favorite: next });
    } catch (cause) {
      setGame(current => current?.id === gameId ? { ...current, favorite: game.favorite } : current);
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const changeStatus = async (status: GameStatus) => {
    if (!game || status === game.status || saving || deleting || statusPending.current) return;
    statusPending.current = true;
    setStatusSaving(true);
    setError(null);
    try {
      const updated = await gameUpdate(gameId, { status });
      setGame(current => current?.id === gameId
        ? { ...current, status: updated.status, updatedAt: updated.updatedAt }
        : current);
      toast(t("useGameDetailState.statusChangedTo", { count: t(GAME_STATUS_I18N_KEYS[updated.status]) }));
    } catch (cause) {
      setError(t("useGameDetailState.couldNotSaveStatus", { count: cause instanceof Error ? cause.message : String(cause) }));
    } finally {
      statusPending.current = false;
      setStatusSaving(false);
    }
  };

  const remove = async () => {
    setDeleting(true);
    setError(null);
    try {
      await gameDelete(gameId);
      navigate("/library");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  /**
   * Opening the metadata dialog while the form holds unsaved edits is a trap:
   * applying metadata reloads the page and those edits would vanish silently.
   * Ask first instead.
   */
  const openMetadata = () => {
    const patch = buildPatch();
    if (patch && Object.keys(patch).length > 0) {
      setConfirmMetadata(true);
      return;
    }
    setMetadataOpen(true);
  };

  /**
   * Metadata writes go straight to the database, so the page has to refetch —
   * but only once the dialog is closed. Reloading while it is open would flip
   * this component to its `loading` early-return and unmount the dialog
   * mid-interaction.
   */
  const closeMetadata = () => {
    setMetadataOpen(false);
    if (!metadataDirty) return;
    setMetadataDirty(false);
    toast(t("useGameDetailState.detailsUpdated"));
    void load();
  };

  // 这些值原来在组件里、写在 `if (!game) return` 之后，所以可以断言非空。
  // 搬进 hook 后不能再早返回（Hook 规则），而 hook 在 `game` 还是 null 的那
  // 几帧照样会跑完——断言成 `game!` 会在载入失败/首次渲染时抛
  // `Cannot read properties of null`，把整页推进错误边界。所以这里一律降级。
  const favorite = game !== null && isFavorite(game);
  const displayCoverPath = game === null ? null : effectiveCoverPath(game.coverPath, coverPreferences);
  const dimensions = coverSize?.path === displayCoverPath ? coverSize : null;
  const landscape = Boolean(dimensions && dimensions.width > dimensions.height);
  const tags = selectedTagIds
    .map((tagId) => tagById.get(tagId))
    .filter((tag): tag is Tag => tag !== undefined);

  const pathState = pathCheck?.key === checkedPathKey ? pathCheck.state : undefined;
  const running = process.status === "running";
  const missingDefault = !installation.archived && game?.id === gameId && launchPathUnavailable(game.exePath, pathState, running);
  const [withoutPreset, setWithoutPreset] = useState<number | null>(null);
  useEffect(() => {
    setWithoutPreset(null);
    if (!missingDefault || !game) return;
    let request = 0;
    const check = () => {
      const current = ++request;
      setWithoutPreset(null);
      void launchPresetsGet(gameId).then(set => {
        if (request === current && resolveLaunchTarget(game, set).presetIndex === null) setWithoutPreset(gameId);
      }).catch(() => {
        // The normal launcher retries and reports the original read error.
      });
    };
    const changed = (event: Event) => {
      if ((event as CustomEvent<number>).detail === gameId) check();
    };
    check();
    window.addEventListener("launch-presets-changed", changed);
    return () => {
      request++;
      window.removeEventListener("launch-presets-changed", changed);
    };
  }, [game, gameId, missingDefault]);
  const needsLauncher = missingDefault && withoutPreset === gameId;

  const description = game?.description?.trim() || "";
  const longDescription = description.length > 180 || description.split("\n").length > 4;
  const previewTags = (game?.tags ?? [])
    .map(id => tagById.get(id))
    .filter((tag): tag is Tag => tag !== undefined);
  const tagPreviewLimit = 8;
  const hiddenTagCount = previewTags.length - tagPreviewLimit;
  const visibleTags = expandedTags ? previewTags : previewTags.slice(0, tagPreviewLimit);
  const draftPatch = buildPatch() ?? {};
  // 哪些分区有未保存草稿：详情页据此在标签上画圆点，并在离开前提示放弃。
  const dirtySections = (Object.keys(detailFields) as DetailSection[]).filter(
    section => Object.keys(detailPatchFor(draftPatch, section)).length > 0,
  );
  const hasUnsavedDraft = dirtySections.length > 0 && game?.id === gameId && !loading;
  const sectionActions = (section: DetailSection, label: string) => {
    const changed = Object.keys(detailPatchFor(draftPatch, section)).length > 0;
    const cancelDisabled = saving || (section !== "info" && !changed);
    const saveDisabled = !changed || statusSaving || (section === "tags" && !tagCatalogReady);
    const cancelReason = saving
      ? t("disabledReason.savingChanges")
      : cancelDisabled ? t("disabledReason.noChangesToCancel") : null;
    const saveReason = saving || statusSaving
      ? t("disabledReason.savingChanges")
      : !changed ? t("disabledReason.noChangesToSave")
        : (section === "tags" && !tagCatalogReady) ? t("disabledReason.loadingTags") : null;
    return <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
      <span className="text-xs text-muted-foreground" aria-live="polite">{changed ? t("gameDetail.unsavedChanges") : ""}</span>
      <div className="flex gap-2">
        <Tooltip content={cancelReason}>
          <Button size="sm" variant="outline" disabled={cancelDisabled} onClick={() => cancelEdits(section)}>{t("common.cancel")}</Button>
        </Tooltip>
        <Tooltip content={saveReason}>
          <Button size="sm" loading={saving} disabled={saveDisabled} onClick={() => void save(section)}>{label}</Button>
        </Tooltip>
      </div>
    </div>;
  };

  return {
    gameId, game, setGame, form, setForm, formBaseline, loading, error, setError,
    saving, deleting, launching, choosingLauncher, running, statusSaving, favorite,
    displayCoverPath, dimensions, landscape, setCoverSize, cropEditor, installation,
    launcher, tab, selectTab, contentRef, tabsRef, moreActions, editButton,
    editingInfo, setEditingInfo, expandedDescription, setExpandedDescription,
    expandedTags, setExpandedTags, description, longDescription, previewTags, visibleTags,
    hiddenTagCount, needsTags, tagCatalog, tagCatalogReady, translateTag, tags, allTags,
    selectedTagIds, setSelectedTagIds, newTagName, setNewTagName, pendingTagNames,
    setPendingTagNames, tagError, setTagError, addTag, sectionActions, pathState,
    needsLauncher, goBack, changeStatus, toggleFavorite, openMetadata, closeMetadata,
    setConfirmDelete, confirmDelete, remove, confirmMetadata, setConfirmMetadata,
    metadataOpen, setMetadataOpen, setMetadataDirty, chooseLaunchFile, openInstallFolder, openExternal,
    bindTwodfanSubject, navigate, resetDraft, historyResult, historyError, refreshHistory,
    refreshQuietly,
    addToBacklog, inBacklog: queuedIds.has(gameId),
    quickSaveNote, dirtySections, hasUnsavedDraft,
  };
}
