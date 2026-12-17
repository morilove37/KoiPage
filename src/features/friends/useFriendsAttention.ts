import { useEffect } from 'react';
import { friendsMailbox } from './api';
import { createAttentionPoller, useFriendsAttention } from './attention';
import { friendsInteractUnread } from './attention-api';
import { startFriendsPolling } from './polling';
import { useFriendsStore } from './store';
import type { FriendsConfig } from './types';

export const FRIENDS_ATTENTION_POLL_MS = 30_000;

/**
 * Keeps the sidebar friends badge in sync while the app is open, regardless
 * of which page is showing. Polling follows the shared foreground-only,
 * idle-backoff schedule; a hidden or blurred window makes no requests.
 */
export function useFriendsAttentionPolling(): void {
  const accountId = useFriendsStore((state) => state.status?.account?.id ?? null);
  const enabled = useFriendsStore((state) => state.status?.config.enabled === true);
  const receiveInteractions = useFriendsStore((state) => {
    const config = state.status?.config as (FriendsConfig & { receiveInteractions?: boolean }) | undefined;
    return config?.receiveInteractions !== false;
  });

  useEffect(() => {
    if (!accountId || !enabled) {
      useFriendsAttention.getState().reset();
      return;
    }
    const poller = createAttentionPoller({
      accountId,
      receiveInteractions,
      loadMail: async () => (await friendsMailbox('list', null, 0, 'unread')).unread,
      loadInteractions: friendsInteractUnread,
    });
    poller.refresh();
    const stop = startFriendsPolling(() => poller.refresh(), FRIENDS_ATTENTION_POLL_MS);
    return () => {
      poller.dispose();
      stop();
    };
  }, [accountId, enabled, receiveInteractions]);
}
