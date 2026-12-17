import { create } from "zustand";
import type { GameProcessState } from "@/features/launch/process-state";

/**
 * Global UI/session state.
 *
 * Deliberately small: game and tag data is fetched per-page from the Rust
 * commands. This store only holds state that must survive navigation.
 */

import { readLibraryPreferences, writeLibraryPreferences, normalizeFilters, savePreset } from "@/features/library/preferences";
import type { ViewMode, SortKey, SortDirection, LibraryPreferences, LibraryFilters } from "@/features/library/preferences";
import {
  LOCKED_NAV_PATHS,
  readHiddenNavPaths,
  readSoloMode,
  writeHiddenNavPaths,
  writeSoloMode,
} from "@/lib/sidebar-preference";
import { readSafeModePrefs, writeSafeModePrefs } from "@/lib/safe-mode";
import type { SafeModePrefs } from "@/lib/safe-mode";
export type { ViewMode, SortKey, SortDirection } from "@/features/library/preferences";

interface AppState {
  /** Library display preferences (not persisted to SQLite). */
  library: LibraryPreferences;
  setLibraryFilters: (filters: LibraryFilters) => void;
  saveLibraryPreset: (name: string) => void;
  deleteLibraryPreset: (name: string) => void;
  setViewMode: (viewMode: ViewMode) => void;
  setSort: (sortKey: SortKey, sortDirection?: SortDirection) => void;

  /** Pure local mode: hides Friends nav/cards and skips FriendsRuntime. */
  soloMode: boolean;
  setSoloMode: (enabled: boolean) => void;

  /** Sidebar routes hidden by the user (core routes remain locked). */
  hiddenNavPaths: string[];
  setHiddenNavPaths: (paths: string[]) => void;
  toggleNavPath: (path: string) => void;

  /** Global SFW safe mode (cover/screenshot blur + optional title disguise). */
  safeMode: SafeModePrefs;
  setSafeMode: (patch: Partial<SafeModePrefs>) => void;
  toggleSafeMode: () => void;

  /** Cached per-game installation disk usage in bytes, populated by disk scan. */
  diskSizes: Record<number, number>;
  setDiskSizes: (sizes: Record<number, number>) => void;
  mergeDiskSizes: (sizes: Record<number, number>) => void;

  /**
   * Ids of games with a launch in flight, so buttons can show a spinner and be
   * disabled without every page keeping its own registry.
   */
  launching: Record<number, boolean>;
  /** Backend-confirmed process state shared by pages and the launch panel. */
  gameProcesses: Record<number, GameProcessState>;
  setGameProcess: (gameId: number, value: GameProcessState) => void;

  /**
   * Bumped whenever play sessions change (a game exits), so pages can refetch
   * without polling. Read it in a `useEffect` dependency array.
   */
  playTimeRevision: number;
  bumpPlayTimeRevision: () => void;
}

export const useAppStore = create<AppState>((set) => ({
  library: readLibraryPreferences(),
  setLibraryFilters: (filters) => set(state => persistLibrary({ ...state.library, filters: normalizeFilters(filters) })),
  saveLibraryPreset: (name) => set(state => persistLibrary(savePreset(state.library, name))),
  deleteLibraryPreset: (name) => set(state => persistLibrary({ ...state.library, presets: state.library.presets.filter(p => p.name !== name) })),
  setViewMode: (viewMode) => set(state => persistLibrary({ ...state.library, viewMode })),
  setSort: (sortKey, sortDirection) => set(state => persistLibrary({ ...state.library, sortKey,
    sortDirection: sortDirection ?? (state.library.sortKey === sortKey ? state.library.sortDirection === "asc" ? "desc" : "asc" : sortKey === "createdAt" ? "desc" : "asc") })),

  soloMode: readSoloMode(),
  setSoloMode: (enabled) => {
    writeSoloMode(enabled);
    set({ soloMode: enabled });
  },

  hiddenNavPaths: readHiddenNavPaths(),
  setHiddenNavPaths: (paths) => {
    const clean = [...new Set(paths.filter(p => !LOCKED_NAV_PATHS.has(p)))];
    writeHiddenNavPaths(clean);
    set({ hiddenNavPaths: clean });
  },
  toggleNavPath: (path) => set((state) => {
    if (LOCKED_NAV_PATHS.has(path)) return state;
    const exists = state.hiddenNavPaths.includes(path);
    const next = exists
      ? state.hiddenNavPaths.filter(p => p !== path)
      : [...state.hiddenNavPaths, path];
    writeHiddenNavPaths(next);
    return { hiddenNavPaths: next };
  }),

  safeMode: readSafeModePrefs(),
  setSafeMode: (patch) => set((state) => {
    const next = { ...state.safeMode, ...patch };
    writeSafeModePrefs(next);
    return { safeMode: next };
  }),
  toggleSafeMode: () => set((state) => {
    const next = { ...state.safeMode, enabled: !state.safeMode.enabled };
    writeSafeModePrefs(next);
    return { safeMode: next };
  }),

  diskSizes: {},
  setDiskSizes: (sizes) => set({ diskSizes: sizes }),
  mergeDiskSizes: (sizes) => set((state) => ({ diskSizes: { ...state.diskSizes, ...sizes } })),

  launching: {},
  gameProcesses: {},
  setGameProcess: (gameId, value) =>
    set((state) => {
      const launching = { ...state.launching };
      if (value.status === "starting") launching[gameId] = true;
      else delete launching[gameId];
      return { launching, gameProcesses: { ...state.gameProcesses, [gameId]: value } };
    }),

  playTimeRevision: 0,
  bumpPlayTimeRevision: () =>
    set((state) => ({ playTimeRevision: state.playTimeRevision + 1 })),
}));

function persistLibrary(library: LibraryPreferences): { library: LibraryPreferences } {
 writeLibraryPreferences(library);
 return { library };
}
