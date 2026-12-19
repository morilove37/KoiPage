import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { ready } from '@/lib/db';
import { invoke } from '@/lib/logging';

/**
 * Live progress of the library-wide credits sweep.
 *
 * The backend owns the numbers and pushes a full snapshot on every game, so this
 * hook never accumulates state itself: one missed event costs a stale frame, not
 * a permanently wrong counter. `credits_sync_status` fills the value on mount so
 * a panel opened mid-sweep shows the truth immediately.
 */
export interface CreditsSyncStatus {
  running: boolean;
  total: number;
  completed: number;
  updated: number;
  failed: number;
  rateLimited: boolean;
  /** Backend diagnostic text; the UI shows a translated hint and keeps this as a tooltip. */
  authWarning: string | null;
  currentTitle: string | null;
}

const idle: CreditsSyncStatus = {
  running: false, total: 0, completed: 0, updated: 0, failed: 0,
  rateLimited: false, authWarning: null, currentTitle: null,
};

export function useCreditsSyncStatus() {
  const [status, setStatus] = useState<CreditsSyncStatus>(idle);
  const [starting, setStarting] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen<CreditsSyncStatus>('credits-sweep-progress', ({ payload }) => {
      if (alive) setStatus(payload);
    }).then(stop => { if (alive) unlisten = stop; else stop(); }).catch(() => {});
    void ready
      .then(() => invoke<CreditsSyncStatus>('credits_sync_status'))
      .then(current => { if (alive) setStatus(current); })
      .catch(() => {});
    return () => { alive = false; mounted.current = false; unlisten?.(); };
  }, []);

  /** `force` re-fetches everything that is not already localized from Bangumi. */
  const syncAll = useCallback(async (force = true) => {
    setStarting(true);
    try {
      await ready;
      await invoke('credits_sync_sweep', { force });
      // The command only flags the job; the pass itself reports through events.
      const current = await invoke<CreditsSyncStatus>('credits_sync_status');
      if (mounted.current) setStatus(current);
    } finally {
      if (mounted.current) setStarting(false);
    }
  }, []);

  return { status, starting, syncAll };
}
