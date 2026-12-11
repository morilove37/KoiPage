import { createPortal } from 'react-dom';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import { cn } from '@/lib/utils';
import { BacklogPanel } from './BacklogPanel';
import type { useBacklogDrop } from './useBacklogDrop';
import './backlog-disclosure.css';

export function BacklogDisclosure({ dragging, over, disclosureRef, appendRef }: Omit<ReturnType<typeof useBacklogDrop>, 'target'>) {
  return <>
    <details
      ref={disclosureRef}
      className={cn('backlog-disclosure rounded-xl border border-border/65 bg-muted/30 transition-colors hover:border-border', over === 'queue' && 'border-primary ring-2 ring-primary/35')}
      data-backlog-drop="queue"
    >
      <summary className="flex cursor-pointer select-none items-center gap-1.5 px-3.5 py-2 text-sm font-medium">
        <span className="backlog-disclosure-indicator" aria-hidden="true">▸</span>
        <GeometryIcon name="bookmark" className="size-3.5 text-primary" />
        待玩队列
      </summary>
      <div className="backlog-disclosure-body border-t border-border p-3">
        <BacklogPanel appendRef={appendRef} />
      </div>
    </details>
    {dragging ? createPortal(
      <div
        data-backlog-drop="dock"
        aria-hidden="true"
        className={cn(
          'fixed bottom-5 right-5 z-40 flex w-56 max-w-[calc(100%-2.5rem)] items-center justify-center gap-2.5 rounded-xl border border-dashed border-primary/65 bg-card px-4 py-3 text-sm text-foreground shadow-lg transition-colors',
          over === 'dock' && 'border-solid bg-primary text-primary-foreground',
        )}
      >
        <GeometryIcon name="bookmark" className="size-4 shrink-0" />
        {over === 'dock' ? '松开，加入待玩队列' : '拖到这里，加入待玩队列'}
      </div>,
      document.body,
    ) : null}
  </>;
}
