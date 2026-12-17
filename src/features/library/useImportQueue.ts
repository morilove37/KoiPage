import { useCallback, useState } from 'react';

import type { PendingImport } from '@/features/scan/BatchImportDialog';
import type { MetadataIdLookup } from '@/features/metadata/id-lookup';
import type { Game, GameInput } from '@/types/game';

interface QueuedImport {
  key: string;
  draft: GameInput;
  manual: boolean;
  initialIds?: MetadataIdLookup;
}

let nextImportSeq = 0;

function makeQueuedImport(draft: GameInput, manual: boolean, initialIds?: MetadataIdLookup): QueuedImport {
  return {
    key: `${++nextImportSeq}:${draft.installPath}`,
    draft,
    manual,
    initialIds,
  };
}

export interface ImportQueue {
  /** First draft waiting for its metadata step; drives the import dialog. */
  metadataGame: GameInput | null;
  /** Unique key for the current queued item (supports multiple fileless drafts). */
  metadataKey: string;
  /** Whether the current queued item should skip online search and open manual entry. */
  metadataManual: boolean;
  /** Optional VNDB/2DFan IDs for the current queued item. */
  metadataInitialIds?: MetadataIdLookup;
  batchDrafts: GameInput[] | null;
  /** `导入 N / total` progress label for the current queue. */
  progressLabel: string;
  handleConfirmed: (
    drafts: GameInput[],
    mode: 'manual' | 'automatic',
    options?: { initialManual?: boolean; initialIds?: MetadataIdLookup },
  ) => void;
  handleBatchFinished: () => void;
  handleBatchManual: (remaining: PendingImport[]) => void;
  finishMetadataStep: () => void;
  handleCreated: (created: Game) => void;
  closeBatch: () => void;
  cancelBatch: () => void;
}

export interface ImportQueueOptions {
  reload: () => Promise<void>;
  setImportNotice: (message: string | null) => void;
}

/**
 * The post-scan import pipeline.
 *
 * A scan produces drafts, not rows: automatic imports go straight to the batch
 * dialog, while manual ones queue up one at a time behind the metadata dialog.
 * Keeping the queue here means the page only wires callbacks together.
 */
export function useImportQueue({ reload, setImportNotice }: ImportQueueOptions): ImportQueue {
  const [metadataQueue, setMetadataQueue] = useState<QueuedImport[]>([]);
  const [batchDrafts, setBatchDrafts] = useState<GameInput[] | null>(null);
  const [importTotal, setImportTotal] = useState(0);

  const head = metadataQueue[0] ?? null;
  const metadataGame = head?.draft ?? null;
  const metadataKey = head?.key ?? '';
  const metadataManual = head?.manual ?? false;
  const metadataInitialIds = head?.initialIds;

  const handleConfirmed = useCallback(
    (
      drafts: GameInput[],
      mode: 'manual' | 'automatic',
      options?: { initialManual?: boolean; initialIds?: MetadataIdLookup },
    ) => {
      if (mode === 'automatic') {
        setBatchDrafts(drafts);
        setMetadataQueue([]);
      } else {
        const manual = Boolean(options?.initialManual);
        setMetadataQueue(drafts.map((draft) => makeQueuedImport(draft, manual, options?.initialIds)));
      }
      setImportTotal(drafts.length);
      setImportNotice(null);
    },
    [setImportNotice],
  );

  const handleBatchFinished = useCallback(() => {
    void reload();
  }, [reload]);

  const handleBatchManual = useCallback((remaining: PendingImport[]) => {
    setBatchDrafts(null);
    setMetadataQueue(remaining.map((item) => makeQueuedImport(item.draft, item.manual)));
    setImportTotal(remaining.length);
  }, []);

  const finishMetadataStep = useCallback(() => {
    setMetadataQueue((current) => current.slice(1));
  }, []);

  const handleCreated = useCallback(
    (created: Game) => {
      const archived = Boolean(metadataQueue[0]?.draft.archived);
      setImportNotice(
        archived
          ? `已添加已归档游戏「${created.title}」。`
          : `已导入「${created.title}」。`,
      );
      finishMetadataStep();
      void reload();
    },
    [finishMetadataStep, metadataQueue, reload, setImportNotice],
  );

  const closeBatch = useCallback(() => setBatchDrafts(null), []);
  const cancelBatch = useCallback(() => setMetadataQueue([]), []);

  return {
    metadataGame,
    metadataKey,
    metadataManual,
    metadataInitialIds,
    batchDrafts,
    progressLabel: `导入 ${importTotal - metadataQueue.length + 1} / ${importTotal}`,
    handleConfirmed,
    handleBatchFinished,
    handleBatchManual,
    finishMetadataStep,
    handleCreated,
    closeBatch,
    cancelBatch,
  };
}
