import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { HTMLAttributes } from 'react';
import type { BacklogDropTarget } from '@/features/backlog/useBacklogDrop';

import { liftLibraryEntry, sortDropTarget } from './library-drag-visual';
import { canReorder, dropIndex, moveToSlot, orderedIds } from './manual-order';

export interface ManualOrderOptions {
  sortKey: string;
  scopeKey: string;
  /** Screen order, including games outside the render window. */
  visible: ReadonlyArray<{ id: number }>;
  commit: (ids: number[]) => Promise<unknown>;
  onError: (message: string) => void;
  onManualAdopted: () => void;
  onDragStart: () => void;
  reorder: boolean;
  draggedGameIds: (id: number) => readonly number[];
  backlogDrop: BacklogDropTarget;
}

const DRAG_THRESHOLD = 6;
const EDGE_PX = 72;
const EDGE_STEP = 14;

function scrollParentOf(area: HTMLElement): HTMLElement | null {
  let node = area.parentElement;
  while (node) {
    const overflow = window.getComputedStyle(node).overflowY;
    if (/(auto|scroll|overlay)/.test(overflow) && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return null;
}

type DragVisual = ReturnType<typeof liftLibraryEntry>;
interface SettlingDrop {
  visual: DragVisual;
  destination: { index: number; gameId: number } | null;
}

interface PointerGesture {
  pointerId: number;
  gameId: number;
  area: HTMLElement;
  entry: HTMLElement;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active?: {
    visual: DragVisual;
    schedule: () => void;
    release: () => void;
  };
}

/**
 * WebView2 handles native file drops. Pointer capture keeps internal sorting
 * independent, and capturing on the area lets the source card scroll out of the DOM.
 */
export function useManualOrder({
  sortKey, scopeKey, visible, commit, onError, onManualAdopted, onDragStart, reorder, draggedGameIds, backlogDrop,
}: ManualOrderOptions) {
  const latest = useRef(visible);
  latest.current = visible;
  const pointer = useRef<PointerGesture | null>(null);
  const settling = useRef<SettlingDrop | null>(null);
  const savingRef = useRef(false);
  const suppressClick = useRef(false);
  const [saving, setSaving] = useState(false);

  const reset = useCallback(() => {
    const active = pointer.current?.active;
    pointer.current = null;
    active?.release();
    active?.visual.destroy();
    settling.current?.visual.destroy();
    settling.current = null;
  }, []);

  useLayoutEffect(() => reset, [reset, scopeKey]);

  useLayoutEffect(() => {
    const drop = settling.current;
    const destination = drop?.destination;
    if (destination && visible[destination.index]?.id === destination.gameId) {
      // The elements now occupy their real slots. Retire their translations before paint.
      drop.visual.destroy();
      settling.current = null;
    }
  }, [visible]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !pointer.current?.active) return;
      event.preventDefault();
      event.stopPropagation();
      reset();
    };
    window.addEventListener('blur', reset);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('blur', reset);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [reset]);

  const start = (gesture: PointerGesture) => {
    const { area, entry, startX, startY, pointerId } = gesture;
    try {
      area.setPointerCapture(pointerId);
    } catch {
      pointer.current = null;
      return;
    }
    onDragStart();
    const visual = liftLibraryEntry(area, entry, startX, startY);
    backlogDrop.begin(draggedGameIds(gesture.gameId));
    const scroll = scrollParentOf(area);
    const { userSelect, cursor } = document.body.style;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'grabbing';
    suppressClick.current = true;

    let frame = 0;
    let dirty = true;
    let previousFrom = -1;
    let previousTo = -1;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    function update() {
      frame = 0;
      if (pointer.current !== gesture) return;
      const { x, y } = gesture;
      const from = latest.current.findIndex(game => game.id === gesture.gameId);
      if (from < 0) {
        reset();
        return;
      }
      visual.move(x, y);
      const overBacklog = backlogDrop.move(x, y);
      const target = reorder && !overBacklog ? sortDropTarget(area, x, y) : null;
      const to = target ? dropIndex(latest.current.length, from, target.index, target.after) : from;
      if (dirty || from !== previousFrom || to !== previousTo) {
        visual.project(from, to);
        previousFrom = from;
        previousTo = to;
        dirty = false;
      }

      if (!scroll || overBacklog) return;
      const rect = scroll.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
      const edge = Math.min(EDGE_PX, rect.height / 3);
      const dy = y < rect.top + edge ? -EDGE_STEP : y > rect.bottom - edge ? EDGE_STEP : 0;
      if (!dy) return;
      const before = scroll.scrollTop;
      scroll.scrollTop += dy;
      if (scroll.scrollTop !== before) schedule();
    }
    const relayout = () => {
      dirty = true;
      schedule();
    };
    // The virtual window can mount a new row while the pointer is stationary.
    const rows = new MutationObserver(relayout);
    rows.observe(area, { childList: true });
    const size = new ResizeObserver(relayout);
    size.observe(area);
    document.addEventListener('scroll', schedule, true);

    gesture.active = {
      visual,
      schedule,
      release() {
        backlogDrop.cancel();
        rows.disconnect();
        size.disconnect();
        document.removeEventListener('scroll', schedule, true);
        cancelAnimationFrame(frame);
        if (area.hasPointerCapture(pointerId)) area.releasePointerCapture(pointerId);
        document.body.style.userSelect = userSelect;
        document.body.style.cursor = cursor;
      },
    };
  };

  const finish = async (gesture: PointerGesture, x: number, y: number) => {
    const active = gesture.active;
    pointer.current = null;
    if (!active) return;

    const { visual } = active;
    const current = latest.current;
    const from = current.findIndex(game => game.id === gesture.gameId);
    const dropped = from >= 0 && backlogDrop.drop(x, y);
    active.release();
    // The click generated by pointerup reaches the area before this timer.
    window.setTimeout(() => { suppressClick.current = false; }, 0);
    if (dropped || !reorder || from < 0) {
      visual.destroy();
      return;
    }

    const target = sortDropTarget(gesture.area, x, y);
    const to = target ? dropIndex(current.length, from, target.index, target.after) : from;
    const next = target && from !== to ? moveToSlot(current, from, target.index, target.after) : null;
    visual.move(x, y);
    visual.project(from, to);
    const drop = { visual, destination: next ? { index: to, gameId: gesture.gameId } : null };
    settling.current = drop;
    if (next) {
      savingRef.current = true;
      setSaving(true);
    }
    try {
      await visual.settle(to);
      if (next) {
        await commit(orderedIds(next));
        if (!canReorder(sortKey)) onManualAdopted();
      }
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (settling.current === drop) {
        visual.destroy();
        settling.current = null;
      }
      if (next) {
        savingRef.current = false;
        setSaving(false);
      }
    }
  };

  const areaProps: HTMLAttributes<HTMLDivElement> = {
    onDragStart: event => event.preventDefault(),
    onPointerDown: event => {
      if (event.isPrimary && event.button === 0) suppressClick.current = false;
      if (savingRef.current || settling.current || pointer.current?.active ||
        !event.isPrimary || event.button !== 0 || event.pointerType === 'touch') return;
      const hit = event.target as Element;
      if (hit.closest('button,input,select,textarea')) return;
      const entry = hit.closest<HTMLElement>('[data-game-entry]');
      if (!entry) return;
      pointer.current = {
        pointerId: event.pointerId,
        gameId: Number(entry.dataset.gameEntry),
        area: event.currentTarget,
        entry,
        startX: event.clientX,
        startY: event.clientY,
        x: event.clientX,
        y: event.clientY,
      };
    },
    onPointerMove: event => {
      const gesture = pointer.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      gesture.x = event.clientX;
      gesture.y = event.clientY;
      if (!gesture.active) {
        if (Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) < DRAG_THRESHOLD) return;
        if (!gesture.entry.isConnected) {
          reset();
          return;
        }
        start(gesture);
      }
      if (!gesture.active) return;
      event.preventDefault();
      gesture.active.schedule();
    },
    onPointerUp: event => {
      const gesture = pointer.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (gesture.active) event.preventDefault();
      void finish(gesture, event.clientX, event.clientY);
    },
    onPointerLeave: () => {
      if (pointer.current && !pointer.current.active) pointer.current = null;
    },
    onPointerCancel: event => {
      if (pointer.current?.pointerId === event.pointerId) reset();
    },
    onLostPointerCapture: event => {
      if (pointer.current?.pointerId === event.pointerId) reset();
    },
    onClickCapture: event => {
      if (!suppressClick.current || event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
      suppressClick.current = false;
    },
  };

  return { areaProps, saving };
}
