import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import { inspectExeFile, scanRootsList } from "@/lib/db";
import { type Game, type GameInput, type GameStatus, type ScanRoot } from "@/types/game";
import {
  findExistingIdMatches,
  parseTwodfanId,
  parseVndbId,
  type MetadataIdLookup,
} from "@/features/metadata/id-lookup";

import {
  buildArchivedDrafts,
  buildEmptyArchivedDraft,
  findExistingTitleMatches,
  parseArchivedTitles,
} from "./archived-drafts";

import {
  baseName,
  candidateToInput,
  scanDirectory,
  scanIgnoredExecutables,
  scanSetExecutableIgnored,
  type ScanCandidate,
} from "./types";
import { useScanFolderTip } from "./ScanFolderTip";
import { confirmSafeRows, enabledScanTargets, mergeScanCandidates, safeRowCount } from "./scan-review";
/** Per-row editable state, keyed by `folderPath`. */
interface RowState {
  selected: boolean;
  checked: boolean;
  title: string;
  exePath: string | null;
}

export interface ScanDialogProps {
  /** Whether the dialog is visible. */
  open: boolean;
  /** Called when the user dismisses the dialog (cancel, backdrop, Esc). */
  onClose: () => void;
  /** Continue with confirmed drafts; no game is created at this step. */
  onConfirmed: (
    games: GameInput[],
    mode: "manual" | "automatic",
    options?: { initialManual?: boolean; initialIds?: MetadataIdLookup },
  ) => void;
  /** Pre-filled root directory. */
  defaultPath?: string;
  /** Folders or launch files to inspect when the dialog opens. */
  initialPaths?: string[];
  /** Existing library titles/original titles used to warn on potential duplicates. */
  existingTitles?: readonly string[];
  /** Existing library games used to warn on duplicate VNDB / 2DFan IDs. */
  existingGames?: ReadonlyArray<Pick<Game, "title" | "vndbId" | "twodfanId">>;
}

/** A row plus its derived imports, resolved before the import loop. */
interface ResolvedRow {
  candidate: ScanCandidate;
  title: string;
  exePath: string | null;
}

export function rowKey(candidate: ScanCandidate): string {
  return candidate.folderPath;
}

function folderKey(path: string): string {
  return path.replace(/\//g, "\\").replace(/\\+$/, "").toLocaleLowerCase();
}

/** One review row per game folder, even if several exe files were selected. */
function groupByGameFolder(found: ScanCandidate[]): ScanCandidate[] {
  return mergeScanCandidates(found);
}

/** Initial editable state for one candidate: unselected when already imported. */
export function initialRow(candidate: ScanCandidate): RowState {
  return {
    checked: false,
    selected: !candidate.alreadyImported,
    title: candidate.suggestedTitle,
    exePath: candidate.suggestedExe,
  };
}

export function useScanImport({
  open: isOpen,
  onClose,
  onConfirmed,
  defaultPath,
  initialPaths,
  existingTitles,
  existingGames,
}: ScanDialogProps) {
  const [tab, setTab] = useState<"local" | "archived" | "by-id">("local");
  const [archivedText, setArchivedText] = useState("");
  const [archivedStatus, setArchivedStatus] = useState<GameStatus>("completed");
  const [idVndbText, setIdVndbText] = useState("");
  const [idTwodfanText, setIdTwodfanText] = useState("");
  const [idTargetKind, setIdTargetKind] = useState<"archived" | "local">("archived");
  const [idStatus, setIdStatus] = useState<GameStatus>("completed");
  const [idCandidate, setIdCandidate] = useState<ScanCandidate | null>(null);
  const [idExePath, setIdExePath] = useState<string | null>(null);
  const [idInspecting, setIdInspecting] = useState(false);
  const [batch, setBatch] = useState(false);
  const [rootPath, setRootPath] = useState(defaultPath ?? "");
  const [maxDepth, setMaxDepth] = useState(3);
  const [candidates, setCandidates] = useState<ScanCandidate[]>([]);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [scanning, setScanning] = useState(false);
  const [ignoreBusy, setIgnoreBusy] = useState(false);
  const [ignoredPaths, setIgnoredPaths] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Bumped whenever the user cancels a scan. An in-flight `scan_directory`
  // call cannot be interrupted from the webview, but its result is discarded
  // once the generation no longer matches.
  const scanGeneration = useRef(0);
  // Destructured so the callbacks below can depend on the stable `guard`
  // instead of the hook's result object, whose identity changes every render.
  const { open: scanTipOpen, guard: guardScanFolderTip, dialog: scanFolderTipDialog } = useScanFolderTip();
  const busy = scanning || ignoreBusy || idInspecting;
  // Guards the async import loop against a dialog that closed mid-flight.
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setArchivedText("");
      setArchivedStatus("completed");
      setIdVndbText("");
      setIdTwodfanText("");
      setIdTargetKind("archived");
      setIdStatus("completed");
      setIdCandidate(null);
      setIdExePath(null);
      setIdInspecting(false);
      setError(null);
      setBatch(false);
      setRows(previous => Object.values(previous).some(row => row.checked)
        ? Object.fromEntries(Object.entries(previous).map(([key, row]) => [key, { ...row, checked: false }]))
        : previous);
      return;
    }
    if (initialPaths?.length) setTab("local");
  }, [isOpen, initialPaths]);

  // Offer the configured scan roots as one-click starting points, honouring
  // each root's `enabled` flag and `maxDepth` instead of a fixed depth.
  const [rootEntries, setRootEntries] = useState<ScanRoot[]>([]);
  const roots = useMemo(() => enabledScanTargets(rootEntries), [rootEntries]);
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    scanRootsList()
      .then((list) => {
        if (cancelled) return;
        setRootEntries(list);
        const first = enabledScanTargets(list)[0];
        if (first) {
          setMaxDepth(first.maxDepth);
          setRootPath((current) => current || first.path);
        }
      })
      .catch(() => {
        if (!cancelled) setRootEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  // Esc closes the dialog, but never while a scan/import/fetch is running, and
  // never while the one-time folder tip sits on top (its own Esc closes that).
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy && !scanTipOpen) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, busy, scanTipOpen, onClose]);

  /** Shared post-scan state update for both the dialog and a root shortcut. */
  const applyScan = useCallback((found: ScanCandidate[]) => {
    const grouped = groupByGameFolder(found);
    setBatch(false);
    setIgnoredPaths(null);
    setCandidates(grouped);
    const next: Record<string, RowState> = {};
    for (const candidate of grouped) next[rowKey(candidate)] = initialRow(candidate);
    setRows(next);
    if (grouped.length === 0) {
      setNotice("没有发现可导入的游戏目录。试试提高扫描深度，或换一个根目录。");
    } else {
      setNotice(null);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || !initialPaths?.length) return;
    let cancelled = false;
    const generation = scanGeneration.current;
    void (async () => {
      setScanning(true);
      setError(null);
      setNotice(null);
      const explicit: ScanCandidate[] = [];
      const scanned: ScanCandidate[] = [];
      const failures: string[] = [];
      let firstRoot: string | undefined;
      try {
        for (const path of new Set(initialPaths)) {
          if (cancelled || generation !== scanGeneration.current) return;
          try {
            if (/\.(exe|bat|cmd)$/i.test(path)) {
              try {
                explicit.push(await inspectExeFile(path));
                continue;
              } catch (fileError) {
                if (cancelled) return;
                // A directory name may also end in a launch-file extension.
                scanned.push(...await scanDirectory(path, 5).catch(() => { throw fileError; }));
              }
            } else {
              scanned.push(...await scanDirectory(path, 5));
            }
            firstRoot ??= path;
          } catch (cause) {
            failures.push(`${baseName(path)}：${String(cause)}`);
          }
        }
        if (cancelled || !aliveRef.current || generation !== scanGeneration.current) return;
        setRootPath(firstRoot ?? explicit[0]?.folderPath ?? "");
        // Keep the dropped executable selected when its folder was also dropped.
        applyScan([...explicit, ...scanned]);
        if (failures.length > 0) {
          setError(`有 ${failures.length} 项无法读取：${failures.join("；")}`);
        }
      } finally {
        if (!cancelled && aliveRef.current && generation === scanGeneration.current) setScanning(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, initialPaths, applyScan]);

  const pickExecutables = useCallback(async () => {
    setScanning(true);
    setError(null);
    setNotice(null);
    try {
      const selected = await open({
        title: "选择一个或多个游戏启动程序",
        multiple: true,
        filters: [{ name: "可执行文件或启动脚本", extensions: ["exe", "bat", "cmd"] }],
      });
      if (selected === null) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      const inspected = await Promise.allSettled(paths.map((path) => inspectExeFile(path)));
      if (!aliveRef.current) return;
      const found = inspected.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      const failed = inspected.length - found.length;
      applyScan(found);
      if (failed > 0) setError(`${failed} 个启动文件无法读取，其余项目仍可继续导入。`);
    } catch (cause) {
      if (aliveRef.current) setError(`无法选择启动文件：${String(cause)}`);
    } finally {
      if (aliveRef.current) setScanning(false);
    }
  }, [applyScan]);

  const runScan = useCallback(
    async (path: string, depth: number) => {
      const trimmed = path.trim();
      if (!trimmed) {
        setError("请先选择要扫描的根目录。");
        return;
      }
      const generation = ++scanGeneration.current;
      setScanning(true);
      setError(null);
      setNotice(null);
      try {
        const found = await scanDirectory(trimmed, depth);
        if (!aliveRef.current || generation !== scanGeneration.current) return;
        setRootPath(trimmed);
        applyScan(found);
      } catch (cause) {
        if (!aliveRef.current || generation !== scanGeneration.current) return;
        setCandidates([]);
        setRows({});
        setError(`扫描失败：${String(cause)}`);
      } finally {
        if (aliveRef.current && generation === scanGeneration.current) setScanning(false);
      }
    },
    [applyScan],
  );

  /** Scan every enabled root with its own depth and merge the candidates. */
  const runScanAll = useCallback(async () => {
    const targets = roots;
    if (targets.length === 0) {
      setError("还没有启用任何扫描根目录，请先在「设置 → 扫描根目录」中添加并启用。");
      return;
    }
    const generation = ++scanGeneration.current;
    setScanning(true);
    setError(null);
    setNotice(null);
    const failures: string[] = [];
    const lists: ScanCandidate[][] = [];
    try {
      for (const target of targets) {
        if (!aliveRef.current || generation !== scanGeneration.current) return;
        try {
          lists.push(await scanDirectory(target.path, target.maxDepth));
        } catch (cause) {
          failures.push(`${baseName(target.path)}：${String(cause)}`);
        }
      }
      if (!aliveRef.current || generation !== scanGeneration.current) return;
      setRootPath(targets[0].path);
      setMaxDepth(targets[0].maxDepth);
      applyScan(mergeScanCandidates(...lists));
      if (failures.length > 0) {
        setError(`有 ${failures.length} 个根目录无法读取：${failures.join("；")}`);
      }
    } finally {
      if (aliveRef.current && generation === scanGeneration.current) setScanning(false);
    }
  }, [applyScan, roots]);

  /** Stop waiting for the current scan; late results are discarded. */
  const cancelScan = useCallback(() => {
    if (!scanning) return;
    scanGeneration.current += 1;
    setScanning(false);
    setNotice("已取消本次扫描。后台读取结束后结果会被丢弃，可重新选择目录。");
  }, [scanning]);

  const pickDirectoryDialog = useCallback(async () => {
    setError(null);
    try {
      // Verified against @tauri-apps/plugin-dialog 2.8.2 `index.d.ts`:
      // with `directory: true` (and no `multiple`), `open` resolves to
      // `string | null` — the path, or null when the user cancels.
      const selected = await open({ directory: true, title: "选择扫描根目录" });
      if (typeof selected !== "string") return; // cancelled
      setRootPath(selected);
      await runScan(selected, maxDepth);
    } catch (cause) {
      setError(`无法打开目录选择对话框：${String(cause)}`);
    }
  }, [maxDepth, runScan]);

  /** The first folder pick shows a one-time "keep games in one folder" tip. */
  const pickDirectory = useCallback(() => {
    guardScanFolderTip(() => {
      void pickDirectoryDialog();
    });
  }, [pickDirectoryDialog, guardScanFolderTip]);

  // ---- selection helpers -------------------------------------------------

  const selectableKeys = useMemo(
    () => candidates.filter((c) => !c.alreadyImported).map(rowKey),
    [candidates],
  );

  const selectedKeys = useMemo(
    () => candidates.filter((c) => rows[rowKey(c)]?.selected).map(rowKey),
    [candidates, rows],
  );

  /**
   * Select/deselect every row.
   *
   * Only rows that are *not* already imported are touched: re-importing an
   * existing folder would violate the unique index on `games.install_path`, so
   * "全选" must never tick them. Clearing (the "反选" button) is allowed to
   * touch every row.
   */
  const setAll = useCallback(
    (selected: boolean) => {
      setRows((previous) => {
        const next = { ...previous };
        for (const [key, row] of Object.entries(next)) {
          if (selected && row.selected) continue;
          const candidate = candidates.find((item) => rowKey(item) === key);
          if (selected && candidate?.alreadyImported) continue;
          next[key] = { ...row, selected, checked: false };
        }
        return next;
      });
    },
    [candidates],
  );

  const toggleOne = useCallback((key: string) => {
    setRows((previous) => ({
      ...previous,
      [key]: { ...previous[key], checked: false, selected: !previous[key].selected },
    }));
  }, []);

  const setRowTitle = useCallback((key: string, title: string) => {
    setRows((previous) => ({ ...previous, [key]: { ...previous[key], checked: false, title } }));
  }, []);

  const setRowExe = useCallback((key: string, exePath: string) => {
    setRows((previous) => ({ ...previous, [key]: { ...previous[key], checked: false, exePath } }));
  }, []);

  const toggleIgnoredList = async () => {
    if (ignoredPaths !== null) {
      setIgnoredPaths(null);
      return;
    }
    setError(null);
    setIgnoreBusy(true);
    try {
      setIgnoredPaths(await scanIgnoredExecutables());
    } catch (cause) {
      setError(`无法读取已忽略程序：${String(cause)}`);
    } finally {
      setIgnoreBusy(false);
    }
  };

  const updateIgnored = async (path: string, candidate?: ScanCandidate) => {
    const ignored = candidate !== undefined;
    setError(null);
    setIgnoreBusy(true);
    try {
      await scanSetExecutableIgnored(path, ignored);
      const pathKey = folderKey(path);
      if (candidate) {
        const key = rowKey(candidate);
        const exePaths = candidate.exePaths.filter(exe => folderKey(exe) !== pathKey);
        const nextExe = exePaths[0];
        setCandidates(current => current.flatMap(item => {
          if (rowKey(item) !== key) return [item];
          return nextExe ? [{ ...item, exePaths, suggestedExe: nextExe }] : [];
        }));
        setRows(current => {
          const next = { ...current };
          if (nextExe) next[key] = { ...(current[key] ?? initialRow(candidate)), checked: false, exePath: nextExe };
          else delete next[key];
          return next;
        });
      }
      setIgnoredPaths(current => {
        if (!current) return current;
        const next = current.filter(exe => folderKey(exe) !== pathKey);
        return ignored ? [...next, path] : next;
      });
      setNotice(ignored
        ? `「${baseName(path)}」已标记为非游戏，目录扫描会自动略过。`
        : `已取消忽略「${baseName(path)}」，再次扫描时会重新识别。`);
    } catch (cause) {
      setError(`无法更新忽略标记：${String(cause)}`);
    } finally {
      setIgnoreBusy(false);
    }
  };

  // ---- import ------------------------------------------------------------

  const reviewing = candidates.length > 0;
  const automatic = batch && selectedKeys.length > 1;
  const pending = selectedKeys.filter(key => !rows[key].checked).length;
  const invalid = selectedKeys.some(key => !rows[key].title.trim() || !rows[key].exePath);
  const duplicateKey = selectedKeys.map(key => rows[key].title.trim().toLowerCase()).join("\u0000");
  const duplicates = useMemo(() => {
    const names = new Set<string>();
    const result = new Set<string>();
    for (const key of selectedKeys) {
      const name = rows[key].title.trim().toLowerCase();
      if (name && names.has(name)) result.add(name);
      names.add(name);
    }
    return result;
    // `duplicateKey` captures every title that feeds the set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [duplicateKey]);
  const safePending = automatic ? safeRowCount(rows, candidates, duplicates) : 0;
  /** Batch review shortcut: tick every selected row that is complete and unambiguous. */
  const confirmAllSafe = useCallback(() => {
    setRows(previous => confirmSafeRows(previous, candidates, duplicates));
  }, [candidates, duplicates, setRows]);
  const restart = () => {
    setCandidates([]);
    setRows({});
    setBatch(false);
    setNotice(null);
    setError(null);
  };

  const runImport = useCallback((mode: "manual" | "automatic") => {
    if (mode === "automatic" && (!automatic || pending)) return;
    const resolved: ResolvedRow[] = candidates
      .filter((candidate) => !candidate.alreadyImported && rows[rowKey(candidate)]?.selected)
      .map((candidate) => {
        const row = rows[rowKey(candidate)];
        return {
          candidate,
          title: row.title.trim(),
          exePath: row.exePath,
        };
      });

    if (resolved.length === 0) {
      setError("请至少勾选一个要导入的目录。");
      return;
    }

    if (resolved.some((row) => !row.title || !row.exePath)) {
      setError("请为每个选中的游戏填写名称，并选择一个 exe。");
      return;
    }
    onConfirmed(resolved.map((row) =>
      candidateToInput(row.candidate, { title: row.title, exePath: row.exePath }),
    ), mode);
    setCandidates([]);
    setRows({});
    setNotice(null);
    setError(null);
    onClose();
  }, [automatic, pending, candidates, rows, onConfirmed, onClose]);

  const parsedArchived = useMemo(() => parseArchivedTitles(archivedText), [archivedText]);
  const existingMatches = useMemo(
    () => findExistingTitleMatches(parsedArchived.titles, existingTitles ?? []),
    [parsedArchived.titles, existingTitles],
  );

  const submitArchived = useCallback(
    (mode: "manual" | "automatic", options?: { initialManual?: boolean }) => {
      const drafts =
        parsedArchived.titles.length > 0
          ? buildArchivedDrafts(parsedArchived.titles, archivedStatus)
          : options?.initialManual
            ? [buildEmptyArchivedDraft(archivedStatus)]
            : [];
      if (drafts.length === 0) {
        setError("请先输入至少一部游戏名，或点击「直接手动填写」。");
        return;
      }
      onConfirmed(drafts, mode, options);
      setArchivedText("");
      setArchivedStatus("completed");
      setError(null);
      onClose();
    },
    [archivedStatus, onClose, onConfirmed, parsedArchived.titles],
  );

  const parsedIdLookup = useMemo<MetadataIdLookup | null>(() => {
    const vndb = parseVndbId(idVndbText);
    const twodfan = parseTwodfanId(idTwodfanText);
    if (vndb.error || twodfan.error) return null;
    if (!vndb.id && !twodfan.id) return null;
    return {
      ...(vndb.id ? { vndbId: vndb.id } : {}),
      ...(twodfan.id ? { twodfanId: twodfan.id } : {}),
    };
  }, [idVndbText, idTwodfanText]);

  const existingIdMatches = useMemo(
    () => (parsedIdLookup ? findExistingIdMatches(parsedIdLookup, existingGames ?? []) : []),
    [parsedIdLookup, existingGames],
  );

  const pickIdExecutable = useCallback(async () => {
    setError(null);
    setIdInspecting(true);
    try {
      const selected = await open({
        title: "选择游戏启动程序",
        filters: [{ name: "可执行文件或启动脚本", extensions: ["exe", "bat", "cmd"] }],
      });
      if (typeof selected !== "string" || selected.length === 0) return;
      const found = await inspectExeFile(selected);
      if (!aliveRef.current) return;
      setIdCandidate(found);
      setIdExePath(found.suggestedExe ?? selected);
      setIdTargetKind("local");
    } catch (cause) {
      if (aliveRef.current) setError(`读取启动文件失败：${String(cause)}`);
    } finally {
      if (aliveRef.current) setIdInspecting(false);
    }
  }, []);

  const clearIdExecutable = useCallback(() => {
    setIdCandidate(null);
    setIdExePath(null);
    setError(null);
  }, []);

  const submitById = useCallback(() => {
    const vndb = parseVndbId(idVndbText);
    const twodfan = parseTwodfanId(idTwodfanText);
    if (vndb.error || twodfan.error) {
      setError(vndb.error ?? twodfan.error);
      return;
    }
    if (!vndb.id && !twodfan.id) {
      setError("请至少填写有效的 VNDB ID 或 2DFan ID。");
      return;
    }
    const initialIds: MetadataIdLookup = {
      ...(vndb.id ? { vndbId: vndb.id } : {}),
      ...(twodfan.id ? { twodfanId: twodfan.id } : {}),
    };

    let draft: GameInput;
    if (idTargetKind === "local") {
      if (!idCandidate || !idExePath) {
        setError("请选择本地游戏的启动程序，或改用「已归档（无游戏文件）」。");
        return;
      }
      if (idCandidate.alreadyImported) {
        setError("该目录已导入游戏库，请更换目录，或在对应游戏详情页点击「联网获取资料」按 ID 匹配。");
        return;
      }
      draft = candidateToInput(idCandidate, { exePath: idExePath });
    } else {
      draft = buildEmptyArchivedDraft(idStatus);
    }

    onConfirmed([draft], "manual", { initialIds });
    setIdVndbText("");
    setIdTwodfanText("");
    setIdTargetKind("archived");
    setIdStatus("completed");
    setIdCandidate(null);
    setIdExePath(null);
    setError(null);
    onClose();
  }, [
    idVndbText,
    idTwodfanText,
    idTargetKind,
    idCandidate,
    idExePath,
    idStatus,
    onConfirmed,
    onClose,
  ]);

  return {
    isOpen, selectableKeys, rows, busy, onClose, tab, reviewing, automatic, restart, setError,
    setTab, error, archivedStatus, setArchivedStatus, archivedText, setArchivedText,
    parsedArchived, existingMatches, submitArchived, idVndbText, setIdVndbText,
    idTwodfanText, setIdTwodfanText, idTargetKind, setIdTargetKind, idStatus, setIdStatus,
    idCandidate, idExePath, setIdExePath, idInspecting, pickIdExecutable, clearIdExecutable,
    parsedIdLookup, existingIdMatches, submitById, scanning, pickExecutables, pickDirectory,
    defaultPath, rootPath, setRootPath, maxDepth, setMaxDepth, runScan, roots, notice,
    runScanAll, cancelScan, confirmAllSafe, safePending,
    selectedKeys, candidates, ignoredPaths, toggleIgnoredList, setAll, updateIgnored, toggleOne,
    setRowTitle, setRowExe, duplicates, setRows, pending, invalid, setBatch, batch, runImport,
    scanFolderTipDialog,
  } as const;
}
