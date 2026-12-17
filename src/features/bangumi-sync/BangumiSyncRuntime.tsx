import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { initDatabase } from '@/lib/db';
import { syncRun, syncStatus } from './api';
import { shouldPollSync, startSyncPolling } from './runtime';
import type { SyncPollingHandle } from './runtime';

export function BangumiSyncRuntime() {
  useEffect(() => {
    let alive = true;
    let poller: SyncPollingHandle | undefined;
    const cleanup: (() => void)[] = [];
    const listenSafe = async (event: string, handler: () => void) => {
      const off = await listen(event, handler);
      if (alive) cleanup.push(off); else off();
    };
    // Connection state or the auto-sync switch can change outside this component
    // (settings, token rejection, disconnect): re-read status and start or stop
    // the 10-second poller accordingly. Resolving a conflict does not start a sync.
    let statusRequest = 0;
    const syncPollerWithStatus = () => {
      const request = ++statusRequest;
      void syncStatus().then(status => {
        if (alive && request === statusRequest) poller?.setActive(shouldPollSync(status));
      }).catch(() => { /* A transient status read failure keeps the current polling state. */ });
    };
    void initDatabase().then(async () => {
      if (!alive) return;
      const status = await syncStatus().catch(() => null);
      if (!alive) return;
      poller = startSyncPolling(() => syncRun(false), window, { active: shouldPollSync(status) });
      await listenSafe('bangumi-sync-config-changed', () => { if (alive) syncPollerWithStatus(); });
      await listenSafe('bangumi-sync-updated', () => { if (alive) syncPollerWithStatus(); });
    }).catch(() => {});
    return () => { alive = false; poller?.(); cleanup.forEach(off => off()); };
  }, []);
  return null;
}
