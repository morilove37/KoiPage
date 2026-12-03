export type MediaKind = "pv" | "ost";
export type MediaSource = "file" | "steam" | "direct" | "link";

export type GameMedia = {
  id: number;
  gameId: number;
  kind: MediaKind;
  source: MediaSource;
  title: string;
  album: string | null;
  value: string;
  webUrl: string | null;
};

export type OnlineCandidate = {
  title: string;
  value: string;
  webUrl: string;
  attribution: string;
};

export function canRetryLocalDecode(code: number | undefined): boolean {
  return code === 3 || code === 4;
}

export function nextTrackIndex(index: number, length: number, direction: -1 | 1, loop: boolean): number | null {
  if (index < 0 || index >= length) return null;
  const next = index + direction;
  if (next >= 0 && next < length) return next;
  return loop ? (next + length) % length : null;
}

export function playbackTime(seconds: number): string {
  const time = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const remainder = String(time % 60).padStart(2, "0");
  const minutes = Math.floor(time / 60);
  if (minutes < 60) return minutes + ":" + remainder;
  return Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0") + ":" + remainder;
}

