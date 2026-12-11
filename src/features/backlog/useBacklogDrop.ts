import { useCallback, useRef, useState } from 'react';
import type { AppendBacklogGames } from './BacklogPanel';

export interface BacklogDropTarget {
  begin: (ids: readonly number[]) => void;
  move: (x: number, y: number) => boolean;
  drop: (x: number, y: number) => boolean;
  cancel: () => void;
}

function dropTargetAt(x: number, y: number): 'queue' | 'dock' | null {
  const target = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-backlog-drop]')?.dataset.backlogDrop;
  return target === 'queue' || target === 'dock' ? target : null;
}

export function useBacklogDrop(notice: (message: string) => void) {
  const [dragging, setDragging] = useState(false);
  const [over, setOver] = useState<'queue' | 'dock' | null>(null);
  const draggedIds = useRef<readonly number[] | null>(null);
  const disclosureRef = useRef<HTMLDetailsElement>(null);
  const appendRef = useRef<AppendBacklogGames>(null);

  const begin = useCallback((ids: readonly number[]) => {
    if (!ids.length || !appendRef.current) return;
    draggedIds.current = ids;
    setDragging(true);
  }, []);

  const cancel = useCallback(() => {
    if (!draggedIds.current) return;
    draggedIds.current = null;
    setDragging(false);
    setOver(null);
  }, []);

  const move = useCallback((x: number, y: number) => {
    if (!draggedIds.current) return false;
    const target = dropTargetAt(x, y);
    setOver(target);
    return target !== null;
  }, []);

  const drop = useCallback((x: number, y: number) => {
    const ids = draggedIds.current;
    const append = appendRef.current;
    const target = ids && append ? dropTargetAt(x, y) : null;
    cancel();
    if (!ids || !append || !target) return false;

    if (target === 'queue' && disclosureRef.current) disclosureRef.current.open = true;
    void append(ids).then(count => {
      notice(count ? `已将 ${count} 部游戏加入待玩队列` : '拖入的游戏已在待玩队列中');
    }).catch(cause => {
      notice(`添加到待玩队列失败：${cause instanceof Error ? cause.message : String(cause)}`);
    });
    return true;
  }, [cancel, notice]);

  const target: BacklogDropTarget = { begin, move, drop, cancel };
  return { target, dragging, over, disclosureRef, appendRef };
}
