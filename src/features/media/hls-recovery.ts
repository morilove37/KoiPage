/**
 * Bounded HLS.js fatal-error recovery.
 *
 * hls.js reports fatal errors that the application is expected to handle:
 *  - NETWORK_ERROR: the manifest/segment fetch failed; `startLoad()` retries.
 *  - MEDIA_ERROR: decoding got stuck; `recoverMediaError()` swaps the buffer.
 * Each kind gets a single automatic attempt, so a transient glitch recovers
 * silently while a persistent failure surfaces the error with a retry button.
 */
export type HlsFatalType = "network" | "media" | "other";

export interface HlsRecoveryCounts {
  network: number;
  media: number;
}

export type HlsRecoveryAction = "startLoad" | "recoverMedia" | "giveUp";

export const MAX_HLS_RECOVERIES = 1;

/** Map an hls.js `ErrorTypes` value to the recovery bucket. */
export function hlsFatalType(type: unknown): HlsFatalType {
  if (type === "networkError") return "network";
  if (type === "mediaError") return "media";
  return "other";
}

export function hlsRecoveryAction(
  type: unknown,
  counts: HlsRecoveryCounts,
  max: number = MAX_HLS_RECOVERIES,
): HlsRecoveryAction {
  const kind = hlsFatalType(type);
  if (kind === "network" && counts.network < max) return "startLoad";
  if (kind === "media" && counts.media < max) return "recoverMedia";
  return "giveUp";
}
