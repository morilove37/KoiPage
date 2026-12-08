import { useCallback, useState } from 'react';

import type { PendingImport } from '@/features/scan/BatchImportDialog';
import type { Game, GameInput } from '@/types/game';

export interface ImportQueue {
  /** First draft waiting for its metadata step; drives the import dialog. */
  metadataGame: GameInput | null;
  batchDrafts: GameInput[] | null;
  /** Paths the user chose to fill in by hand; those skip the auto search. */
  customImportPaths: ReadonlySet<string>;
  /** `导入 N / total` progress label for the current queue. */
  progressLabel: string;
  handleConfirmed: (drafts: GameInput[], mode: 'manual' | 'automatic') => void;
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
  const [metadataQueue, setMetadataQueue] = useState<GameInput[]>([]);
  const [batchDrafts, setBatchDrafts] = useState<GameInput[] | null>(null);
  const [customImportPaths, setCustomImportPaths] = useState<Set<string>>(() => new Set());
  const [importTotal, setImportTotal] = useState(0);

  const metadataGame = metadataQueue[0] ?? null;

  const handleConfirmed = useCallback(
    (drafts: GameInput[], mode: 'manual' | 'automatic') => {
      if (mode === 'automatic') setBatchDrafts(drafts);
      else setMetadataQueue(drafts);
      setCustomImportPaths(new Set());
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
    setMetadataQueue(remaining.map((item) => item.draft));
    setCustomImportPaths(new Set(remaining.filter((item) => item.manual).map((item) => item.draft.installPath)));
    setImportTotal(remaining.length);
  }, []);

  const finishMetadataStep = useCallback(() => {
    setMetadataQueue((current) => current.slice(1));
  }, []);

  const handleCreated = useCallback(
    (created: Game) => {
      setImportNotice(`已导入「${created.title}」。`);
      finishMetadataStep();
      void reload();
    },
    [finishMetadataStep, reload, setImportNotice],
  );

  const closeBatch = useCallback(() => setBatchDrafts(null), []);
  const cancelBatch = useCallback(() => setMetadataQueue([]), []);

  return {
    metadataGame,
    batchDrafts,
    customImportPaths,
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
