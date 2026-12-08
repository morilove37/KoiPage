import { invoke } from "@/lib/logging";

/**
 * 待玩队列的 IPC 封装。
 *
 * 五个命令全部返回「操作之后的完整队列」而不是 `()`：队列只有几十行，一次
 * 往返就能拿到新顺序，省掉「先写再读」的第二次 IPC，也避免了写成功但读失败时
 * 本地状态和数据库不一致。
 */

/** 队列里的一行，字段与 Rust 的 `BacklogEntry` 一一对应。 */
export interface BacklogEntry {
  id: number;
  title: string;
  coverPath: string | null;
  status: string;
  playTimeSeconds: number;
  /** 1 起的连续序号。 */
  position: number;
}

export const backlogList = () => invoke<BacklogEntry[]>("backlog_list");

export const backlogAdd = (gameId: number) => invoke<BacklogEntry[]>("backlog_add", { gameId });

export const backlogRemove = (gameId: number) => invoke<BacklogEntry[]>("backlog_remove", { gameId });

/** `delta` 只接受 -1 / 1；越界时后端原地不动并返回当前队列。 */
export const backlogMove = (gameId: number, delta: number) =>
  invoke<BacklogEntry[]>("backlog_move", { gameId, delta });

export const backlogClear = () => invoke<BacklogEntry[]>("backlog_clear");
