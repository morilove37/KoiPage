/**
 * 手动排序的拖拽接线。
 *
 * 下标算术在 `manual-order.ts` 里（纯函数、单独测试）；这里只负责 HTML5 拖放
 * 事件、悬停高亮和"松手后提交"。抽成独立 hook 是因为 `LibraryPage` 已经 1500
 * 多行，再塞进去五个事件处理器会淹没它本来在做的事。
 */

import { useCallback, useRef, useState } from "react";
import type { DragEvent } from "react";

import { canReorder, moveItem, orderedIds } from "./manual-order";

export interface ManualOrderOptions {
  /** 当前排序键；只有 `manual` 时拖拽才生效。 */
  sortKey: string;
  /** 当前可见（已筛选）的游戏，顺序即屏幕顺序。 */
  visible: ReadonlyArray<{ id: number }>;
  /** 提交新顺序；失败时由调用方决定怎么提示。 */
  commit: (ids: number[]) => Promise<unknown>;
  onError: (message: string) => void;
}

export interface ManualOrderState {
  /** 该游戏的拖拽属性；不可拖时返回空对象。 */
  props: (gameId: number) => {
    draggable?: boolean;
    onDragStart?: (event: DragEvent<HTMLElement>) => void;
    onDragOver?: (event: DragEvent<HTMLElement>) => void;
    onDragLeave?: (event: DragEvent<HTMLElement>) => void;
    onDrop?: (event: DragEvent<HTMLElement>) => void;
    onDragEnd?: () => void;
  };
  /** 正在被拖动的游戏，用来给源卡片降透明度。 */
  draggingId: number | null;
  /** 拖动经过的游戏，用来画插入位置的提示线。 */
  overId: number | null;
  enabled: boolean;
  saving: boolean;
}

/**
 * `dragenter` 和 `dragover` 都必须 `preventDefault`，否则浏览器不会把元素当成
 * 合法放置目标，`drop` 永远不会触发——这是 HTML5 拖放最常见的坑。
 */
export function useManualOrder({ sortKey, visible, commit, onError }: ManualOrderOptions): ManualOrderState {
  const enabled = canReorder(sortKey);
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [overId, setOverId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  // 拖动过程中 `visible` 可能因筛选或后台刷新变化，用 ref 读最新值。
  const latest = useRef(visible);
  latest.current = visible;

  const finish = useCallback(async (from: number, to: number) => {
    const current = latest.current;
    const next = moveItem(current, from, to);
    if (next.every((game, index) => game.id === current[index]?.id)) return;
    setSaving(true);
    try {
      await commit(orderedIds(next));
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }, [commit, onError]);

  const props = useCallback((gameId: number) => {
    if (!enabled) return {};
    return {
      draggable: true,
      onDragStart: (event: DragEvent<HTMLElement>) => {
        setDraggingId(gameId);
        // 必须写入数据，Firefox 才会启动拖动。
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(gameId));
      },
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (draggingId === null || draggingId === gameId) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setOverId(gameId);
      },
      onDragLeave: () => {
        setOverId(current => (current === gameId ? null : current));
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        const current = latest.current;
        const from = current.findIndex(game => game.id === draggingId);
        const to = current.findIndex(game => game.id === gameId);
        setDraggingId(null);
        setOverId(null);
        if (from < 0 || to < 0 || from === to) return;
        void finish(from, to);
      },
      onDragEnd: () => {
        setDraggingId(null);
        setOverId(null);
      },
    };
  }, [enabled, draggingId, finish]);

  return { props, draggingId, overId, enabled, saving };
}
