import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import { inspectExeFile, scanRootsList } from "@/lib/db";
import { type GameInput, type GameStatus } from "@/types/game";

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
    options?: { initialManual?: boolean },
  ) => void;
  /** Pre-filled root directory. */
  defaultPath?: string;
  /** Folders or launch files to inspect when the dialog opens. */
  initialPaths?: string[];
  /** Existing library titles/original titles used to warn on potential duplicates. */
  existingTitles?: readonly string[];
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
  const grouped = new Map<string, ScanCandidate>();
  for (const candidate of found) {
    const key = folderKey(candidate.folderPath);
    const current = grouped.get(key);
    if (!current) {
      grouped.set(key, candidate);
      continue;
    }
    const exePaths = [...current.exePaths];
    for (const exe of candidate.exePaths) {
      if (!exePaths.some((path) => path.toLocaleLowerCase() === exe.toLocaleLowerCase())) {
        exePaths.push(exe);
      }
    }
    grouped.set(key, {
      ...current,
      exePaths,
      alreadyImported: current.alreadyImported || candidate.alreadyImported,
    });
  }
  return [...grouped.values()];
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
}: ScanDialogProps) {
  const [tab, setTab] = useState<"local" | "archived">("local");
  const [archivedText, setArchivedText] = useState("");
  const [archivedStatus, setArchivedStatus] = useState<GameStatus>("completed");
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
  // Destructured so the callbacks below can depend on the stable `guard`
  // instead of the hook's result object, whose identity changes every render.
  const { open: scanTipOpen, guard: guardScanFolderTip, dialog: scanFolderTipDialog } = useScanFolderTip();
  const busy = scanning || ignoreBusy;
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
      setError(null);
      setBatch(false);
      setRows(previous => Object.values(previous).some(row => row.checked)
        ? Object.fromEntries(Object.entries(previous).map(([key, row]) => [key, { ...row, checked: false }]))
        : previous);
      return;
    }
    if (initialPaths?.length) setTab("local");
  }, [isOpen, initialPaths]);

  // Offer the configured scan roots as one-click starting points.
  const [roots, setRoots] = useState<string[]>([]);
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    scanRootsList()
      .then((list) => {
        if (!cancelled) setRoots(list.map((root) => root.path));
      })
      .catch(() => {
        if (!cancelled) setRoots([]);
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
          if (cancelled) return;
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
        if (cancelled || !aliveRef.current) return;
        setRootPath(firstRoot ?? explicit[0]?.folderPath ?? "");
        // Keep the dropped executable selected when its folder was also dropped.
        applyScan([...explicit, ...scanned]);
        if (failures.length > 0) {
          setError(`有 ${failures.length} 项无法读取：${failures.join("；")}`);
        }
      } finally {
        if (!cancelled && aliveRef.current) setScanning(false);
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
      setScanning(true);
      setError(null);
      setNotice(null);
      try {
        const found = await scanDirectory(trimmed, depth);
        if (!aliveRef.current) return;
        setRootPath(trimmed);
        applyScan(found);
      } catch (cause) {
        if (!aliveRef.current) return;
        setCandidates([]);
        setRows({});
        setError(`扫描失败：${String(cause)}`);
      } finally {
        if (aliveRef.current) setScanning(false);
      }
    },
    [applyScan],
  );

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
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const key of selectedKeys) {
    const name = rows[key].title.trim().toLowerCase();
    if (name && names.has(name)) duplicates.add(name);
    names.add(name);
  }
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

  return {
    isOpen, selectableKeys, rows, busy, onClose, tab, reviewing, automatic, restart, setError,
    setTab, error, archivedStatus, setArchivedStatus, archivedText, setArchivedText,
    parsedArchived, existingMatches, submitArchived, scanning, pickExecutables, pickDirectory,
    defaultPath, rootPath, setRootPath, maxDepth, setMaxDepth, runScan, roots, notice,
    selectedKeys, candidates, ignoredPaths, toggleIgnoredList, setAll, updateIgnored, toggleOne,
    setRowTitle, setRowExe, duplicates, setRows, pending, invalid, setBatch, batch, runImport,
    scanFolderTipDialog,
  } as const;
}
