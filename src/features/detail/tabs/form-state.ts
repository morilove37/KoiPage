import { formatDateTime as formatLocalizedDateTime } from "../../../lib/date-format.ts";
import { currentTranslate } from "../../../lib/i18n-runtime.ts";
/**
 * 详情页表单的状态与纯函数。
 *
 * 抽到 tabs/ 下的理由：八个分区里 info 与 files 都要读同一份 `FormState`，
 * 而这两个分区已经被拆成独立文件。若类型留在 `GameDetailPage.tsx` 里，
 * 子组件就得反过来 import 父组件，形成循环依赖（Vite 下会变成运行时 undefined）。
 */

import { formatRating } from '@/lib/rating';
import type { GameDetail, PlaySession } from '@/types/game';

/** Form state: every field is a string so inputs stay controlled and empty-able. */
export interface FormState {
  title: string;
  originalTitle: string;
  developer: string;
  releaseDate: string;
  rating: string;
  coverPath: string;
  description: string;
  installPath: string;
  exePath: string;
  launchArgs: string;
  workdir: string;
  savePath: string;
  notes: string;
  vndbId: string;
  twodfanId: string;
}

export type HistoryResult = {
  gameId: number;
  revision: number;
  rows: PlaySession[] | null;
  error: string | null;
};

export function toForm(game: GameDetail): FormState {
  return {
    title: game.title,
    originalTitle: game.originalTitle ?? '',
    developer: game.developer ?? '',
    releaseDate: game.releaseDate ?? '',
    rating: game.rating === null ? '' : formatRating(game.rating),
    coverPath: game.coverPath ?? '',
    description: game.description ?? '',
    installPath: game.installPath,
    exePath: game.exePath ?? '',
    launchArgs: game.launchArgs ?? '',
    workdir: game.workdir ?? '',
    savePath: game.savePath ?? '',
    notes: game.notes ?? '',
    vndbId: game.vndbId ?? '',
    twodfanId: game.twodfanId ?? '',
  };
}

/** `''` -> null (clears the column); otherwise the trimmed string. */
export function orNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return currentTranslate("time.never");
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return formatLocalizedDateTime(date, { hour12: false });
}

/** Batch launchers (.bat/.cmd) are started through cmd.exe, not directly. */
export function isScriptPath(value: string): boolean {
  return /\.(bat|cmd)$/i.test(value.trim());
}
