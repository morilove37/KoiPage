import { create } from 'zustand';
import { errorMessage } from '@/features/io/io';
import { onPatchDownloadProgress, patchDownload, patchDownloadCancel } from './api';
import type { PatchCandidate, PatchDownloadProgress } from './types';

/**
 * 补丁在线下载任务的外部状态。
 *
 * 之前下载的「进度 / 错误 / 当前下载项」都放在 PatchFinderPanel 的组件 state 里：
 * 用户在下载途中切去别的详情分区或离开页面，面板卸载后进度条与取消按钮一起消失，
 * 下载完成也不会再打开安装向导（但后台其实已经下完，文件留在下载目录里）。
 * 把整条下载流程提升到模块级 store 后，任务不随面板卸载而丢失；回到补丁页时
 * 仍能看到实时进度、取消它，或在完成后自动接续安装向导。
 */
export interface PatchDownloadTask {
  gameId: number;
  candidateId: string;
  title: string;
  progress: PatchDownloadProgress;
}

export interface PatchDownloadOutcome {
  gameId: number;
  title: string;
  source: string;
  sourceUrl: string;
  filePath: string;
}

interface PatchDownloadState {
  active: PatchDownloadTask | null;
  /** 最近一次失败，按游戏记录；切换游戏时不会串到别的作品上。 */
  error: { gameId: number; title: string; message: string } | null;
  /** 最近一次成功但尚未被补丁页消费的下载结果。 */
  completed: PatchDownloadOutcome | null;
  start: (gameId: number, candidate: PatchCandidate) => Promise<void>;
  cancel: () => Promise<void>;
  dismissError: () => void;
  takeCompleted: (gameId: number) => PatchDownloadOutcome | null;
}

let listenerAttached = false;
let listenerGeneration = 0;

function ensureProgressListener(): void {
  if (listenerAttached) return;
  listenerAttached = true;
  const generation = ++listenerGeneration;
  void onPatchDownloadProgress((payload) => {
    if (generation !== listenerGeneration) return;
    const state = usePatchDownloadStore.getState();
    const active = state.active;
    // 只接受当前任务的进度事件；已取消或上一次下载的尾包不能把进度条又点亮。
    if (!active || active.progress.downloadId !== payload.downloadId) return;
    usePatchDownloadStore.setState({ active: { ...active, progress: payload } });
  }).catch(() => {
    // 事件订阅失败不影响下载本身：结果仍会通过 invoke 返回值交付。
    if (generation === listenerGeneration) listenerAttached = false;
  });
}

export const usePatchDownloadStore = create<PatchDownloadState>((set, get) => ({
  active: null,
  error: null,
  completed: null,

  start: async (gameId, candidate) => {
    if (!candidate.directDownloadUrl) return;
    // 同一时间只跑一个补丁下载，避免两个任务共用进度条和取消按钮。
    if (get().active) return;
    ensureProgressListener();
    const downloadId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    set({
      active: {
        gameId,
        candidateId: candidate.id,
        title: candidate.title,
        progress: { downloadId, downloaded: 0, total: 0 },
      },
      error: null,
    });
    try {
      const downloaded = await patchDownload(
        downloadId,
        candidate.directDownloadUrl,
        candidate.expectedSha256,
        null,
      );
      // 用户可能在下载收尾瞬间点了取消：只有当前任务仍是自己时才交付结果。
      if (get().active?.progress.downloadId !== downloadId) return;
      set({
        active: null,
        completed: {
          gameId,
          title: candidate.title,
          source: candidate.provider.startsWith('custom:') ? 'custom' : candidate.provider,
          sourceUrl: candidate.url ?? candidate.directDownloadUrl,
          filePath: downloaded.filePath,
        },
      });
    } catch (cause) {
      if (get().active?.progress.downloadId !== downloadId) return;
      set({
        active: null,
        error: { gameId, title: candidate.title, message: errorMessage(cause) },
      });
    }
  },

  cancel: async () => {
    const active = get().active;
    if (!active) return;
    await patchDownloadCancel(active.progress.downloadId).catch(() => {});
    // 即使后端报告已经结束，也立即清掉本地任务态，让按钮与进度条马上复位。
    if (get().active?.progress.downloadId === active.progress.downloadId) {
      set({ active: null });
    }
  },

  dismissError: () => set({ error: null }),

  takeCompleted: (gameId) => {
    const done = get().completed;
    if (!done || done.gameId !== gameId) return null;
    set({ completed: null });
    return done;
  },
}));

/** 仅测试用：重置模块级订阅状态。 */
export function resetPatchDownloadStoreForTests(): void {
  listenerGeneration += 1;
  listenerAttached = false;
  usePatchDownloadStore.setState({ active: null, error: null, completed: null });
}
