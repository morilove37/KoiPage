/**
 * Toast 自动消失的纯状态机（不依赖 React/DOM，方便单测）。
 *
 * 设计约束：
 * - 每条 toast 的剩余时间保存在 Map 里；手动关闭会同时清掉「自动消失」和
 *   「离场动画」两个 timer，避免 3600ms 后对已移除的 id 再 dismiss 一次。
 * - 悬停 / 焦点进入时暂停计时并记住 remaining；离开时用 remaining 重新计时，
 *   不会因为鼠标划过就重置成完整的默认时长。
 * - 默认时长：error 6000ms（给人看清错误），info / success 3600ms；显式
 *   durationMs 优先。
 */

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastOptions {
  tone?: ToastTone;
  durationMs?: number;
}

export const DEFAULT_TOAST_DURATION_MS = 3600;
export const ERROR_TOAST_DURATION_MS = 6000;
export const TOAST_LEAVE_DURATION_MS = 220;

export interface ToastTimers {
  setTimeout: (handler: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
}

export interface ToastEntry {
  id: number;
  text: string;
  tone: ToastTone;
  leaving: boolean;
  durationMs: number;
}

interface TimerRecord {
  timerId: number | null;
  remaining: number;
  startedAt: number;
  paused: boolean;
}

export interface ToastScheduler {
  /** 开始一条 toast 的自动消失计时。 */
  schedule(id: number, durationMs: number): void;
  /** 暂停：累计已走过的时间并从当前 timer 中扣除。 */
  pause(id: number): void;
  /** 恢复：若仍处于暂停态，以剩余时间重新计时。 */
  resume(id: number): void;
  /** 清掉该 id 的所有 timer（自动消失 + 离场），之后不会再触发。 */
  clear(id: number): void;
  /** 销毁全部。 */
  clearAll(): void;
  /** 某 id 当前剩余毫秒（调试/测试用；已清除返回 null）。 */
  remaining(id: number): number | null;
  /** 是否处于暂停态。 */
  isPaused(id: number): boolean;
  /** 是否有挂起的自动消失 timer。 */
  hasTimer(id: number): boolean;
}

export interface ToastSchedulerDeps {
  timers: ToastTimers;
  now: () => number;
  /** 计时到期：交给上层把该 toast 标记为 leaving 并安排移除。 */
  onExpire: (id: number) => void;
}

export function resolveToastDuration(options?: ToastOptions): number {
  if (options && typeof options.durationMs === 'number' && Number.isFinite(options.durationMs) && options.durationMs > 0) {
    return options.durationMs;
  }
  return options?.tone === 'error' ? ERROR_TOAST_DURATION_MS : DEFAULT_TOAST_DURATION_MS;
}

export function normalizeToastTone(tone?: string): ToastTone {
  return tone === 'success' || tone === 'error' ? tone : 'info';
}

export function createToastScheduler({ timers, now, onExpire }: ToastSchedulerDeps): ToastScheduler {
  const records = new Map<number, TimerRecord>();

  const arm = (id: number, record: TimerRecord) => {
    if (record.paused) return;
    const delay = Math.max(0, record.remaining);
    record.startedAt = now();
    record.timerId = timers.setTimeout(() => {
      // 只处理仍然属于本记录的回调；手动 clear 后迟到的回调直接忽略。
      if (records.get(id) !== record) return;
      record.timerId = null;
      record.remaining = 0;
      onExpire(id);
    }, delay);
  };

  const clearRecord = (record: TimerRecord) => {
    if (record.timerId !== null) {
      timers.clearTimeout(record.timerId);
      record.timerId = null;
    }
  };

  return {
    schedule(id, durationMs) {
      const previous = records.get(id);
      if (previous) clearRecord(previous);
      const record: TimerRecord = {
        timerId: null,
        remaining: Math.max(0, durationMs),
        startedAt: now(),
        paused: false,
      };
      records.set(id, record);
      arm(id, record);
    },
    pause(id) {
      const record = records.get(id);
      if (!record || record.paused) return;
      if (record.timerId !== null) {
        timers.clearTimeout(record.timerId);
        record.timerId = null;
        record.remaining = Math.max(0, record.remaining - (now() - record.startedAt));
      }
      record.paused = true;
    },
    resume(id) {
      const record = records.get(id);
      if (!record || !record.paused) return;
      record.paused = false;
      arm(id, record);
    },
    clear(id) {
      const record = records.get(id);
      if (!record) return;
      clearRecord(record);
      records.delete(id);
    },
    clearAll() {
      for (const record of records.values()) clearRecord(record);
      records.clear();
    },
    remaining(id) {
      const record = records.get(id);
      if (!record) return null;
      if (record.paused || record.timerId === null) return Math.max(0, record.remaining);
      return Math.max(0, record.remaining - (now() - record.startedAt));
    },
    isPaused(id) {
      return records.get(id)?.paused === true;
    },
    hasTimer(id) {
      return records.get(id)?.timerId != null;
    },
  };
}

/** 写到 DOM 上的文案：tone → data 属性 + 图标语义。 */
export function toastToneClass(tone: ToastTone): string {
  return `toast--${tone}`;
}
