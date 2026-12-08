import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { GameMedia, MediaKind, OnlineCandidate } from "./model";

const mediaListChanges = new EventTarget();

export function onMediaListChanged(gameId: number, listener: () => void) {
  const key = String(gameId);
  mediaListChanges.addEventListener(key, listener);
  return () => mediaListChanges.removeEventListener(key, listener);
}

export function notifyMediaListChanged(gameId: number) {
  mediaListChanges.dispatchEvent(new Event(String(gameId)));
}

const pick = (kind: MediaKind, mode: "files" | "folder" | "replace") =>
  invoke<string[] | null>("game_media_pick", { kind, mode });

export const mediaList = (gameId: number) => invoke<GameMedia[]>("game_media_list", { gameId });

export const scanLocalMedia = (gameId: number) =>
  invoke<{ pv: number; ost: number; found: number; limited: boolean; skipped: boolean }>("game_media_scan_local", { gameId });

export const searchMedia = (gameId: number) =>
  invoke<OnlineCandidate[]>("game_media_search", { gameId });

export const saveCandidate = (gameId: number, candidate: OnlineCandidate) =>
  invoke<number>("game_media_add_candidate", { gameId, candidateValue: candidate.value });

export const addPvLink = (gameId: number, url: string, title: string) =>
  invoke<number>("game_media_add_pv_link", { gameId, url, title });

export const removeMedia = (item: GameMedia) =>
  invoke<void>("game_media_remove", { gameId: item.gameId, mediaId: item.id });

export async function importMedia(gameId: number, kind: MediaKind, directory: boolean) {
  const paths = await pick(kind, directory ? "folder" : "files");
  if (!paths?.length) return null;
  return invoke<number>("game_media_import", {
    gameId, kind, paths: directory ? [] : paths, directory: directory ? paths[0] : null, album: null,
  });
}

export async function relinkMedia(item: GameMedia) {
  const [path] = await pick(item.kind, "replace") ?? [];
  if (!path) return false;
  await invoke("game_media_relink", { gameId: item.gameId, mediaId: item.id, path });
  return true;
}

export async function mediaUrl(item: GameMedia, compatible = false): Promise<string> {  if (item.source === "file") {
    const path = await invoke<string>("game_media_resolve", { gameId: item.gameId, mediaId: item.id, compatible });
    return convertFileSrc(path);
  }
  const url = new URL(item.value);
  if ((item.source === "steam" || item.source === "direct") && url.protocol === "https:" && !url.username && !url.password) {
    return url.href;
  }
  throw new Error("影音地址不可用。");
}

export async function openMediaSource(item: GameMedia) {
  if (item.source === "file") {
    await invoke("game_media_open", { gameId: item.gameId, mediaId: item.id });
  } else if (item.webUrl) {
    const url = new URL(item.webUrl);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("来源链接不可用。");
    await openUrl(url.href);
  }
}

export function mediaError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// Resume points
// ---------------------------------------------------------------------------

/** One track's saved playback position. */
export interface MediaProgress {
  mediaId: number;
  positionSeconds: number;
  durationSeconds: number | null;
  updatedAt: string;
}

export const mediaProgressGet = (mediaId: number) =>
  invoke<MediaProgress | null>("media_progress_get", { mediaId });

export const mediaProgressSave = (mediaId: number, positionSeconds: number, durationSeconds?: number | null) =>
  invoke<void>("media_progress_save", {
    mediaId,
    positionSeconds,
    durationSeconds: durationSeconds ?? null,
  });

export const mediaProgressClear = (mediaId: number) =>
  invoke<void>("media_progress_clear", { mediaId });

export const mediaProgressList = (gameId: number) =>
  invoke<MediaProgress[]>("media_progress_list", { gameId });

/**
 * Raw `.lrc` text beside a local track, or `null` when the track has none.
 *
 * Only local OST files can carry lyrics; a streaming PV has no sidecar to
 * look for, so the caller gets `null` instead of an error.
 */
export const mediaLyrics = (item: GameMedia) =>
  invoke<string | null>("game_media_lyrics", { gameId: item.gameId, mediaId: item.id });

