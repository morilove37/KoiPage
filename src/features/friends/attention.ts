import { create } from 'zustand';

/**
 * Sidebar-only unread summary for the friends feature.
 *
 * The Friends page owns its own mailbox and interaction controllers; this
 * tiny store lets the resident shell show a badge while the page is closed.
 * Counts are always scoped to the account that reported them, so a late
 * response from a previous session can never light up the next account.
 */
export interface FriendsAttentionState {
  accountId: string | null;
  mailUnread: number;
  interactionUnread: number;
  /** A mounted mailbox controller is authoritative for the mail count. */
  mailboxActive: boolean;
  /** A mounted interactions panel is authoritative for the interaction count. */
  interactionsActive: boolean;
  ensureAccount: (accountId: string) => void;
  setMailUnread: (accountId: string, unread: number) => void;
  setInteractionUnread: (accountId: string, unread: number) => void;
  setMailboxActive: (accountId: string, active: boolean) => void;
  setInteractionsActive: (accountId: string, active: boolean) => void;
  reset: () => void;
}

function cleanCount(value: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

const EMPTY = { accountId: null, mailUnread: 0, interactionUnread: 0, mailboxActive: false, interactionsActive: false } as const;

export const useFriendsAttention = create<FriendsAttentionState>((set) => ({
  ...EMPTY,
  ensureAccount: (accountId) => set((state) => state.accountId === accountId
    ? state
    : { ...EMPTY, accountId }),
  setMailUnread: (accountId, unread) => set((state) => state.accountId === accountId
    ? { mailUnread: cleanCount(unread) }
    : state),
  setInteractionUnread: (accountId, unread) => set((state) => state.accountId === accountId
    ? { interactionUnread: cleanCount(unread) }
    : state),
  setMailboxActive: (accountId, active) => set((state) => state.accountId === accountId && state.mailboxActive !== active
    ? { mailboxActive: active }
    : state),
  setInteractionsActive: (accountId, active) => set((state) => state.accountId === accountId && state.interactionsActive !== active
    ? { interactionsActive: active }
    : state),
  reset: () => set((state) => state.accountId === null && state.mailUnread === 0 && state.interactionUnread === 0 && !state.mailboxActive && !state.interactionsActive
    ? state
    : EMPTY),
}));

export function visibleAttentionTotal(
  state: Pick<FriendsAttentionState, 'accountId' | 'mailUnread' | 'interactionUnread'>,
  accountId: string | null,
): number {
  if (!accountId || state.accountId !== accountId) return 0;
  return cleanCount(state.mailUnread) + cleanCount(state.interactionUnread);
}

export function attentionBadgeText(count: number): string {
  const safe = cleanCount(count);
  return safe > 99 ? '99+' : String(safe);
}

export function isExpiredFriendsSession(error: unknown): boolean {
  return String(error).includes('FRIENDS_SESSION');
}

export interface AttentionPoller {
  refresh: () => void;
  refreshMail: () => Promise<void>;
  refreshInteractions: () => Promise<void>;
  dispose: () => void;
}

/**
 * Single-flight unread probes. Mail is skipped while the mailbox panel is
 * mounted; the panel pushes its authoritative count into the store instead,
 * so an older poll can never undo a just-read message.
 */
export function createAttentionPoller(deps: {
  accountId: string;
  receiveInteractions: boolean;
  loadMail: () => Promise<number>;
  loadInteractions: () => Promise<number | null>;
  store?: typeof useFriendsAttention;
}): AttentionPoller {
  const store = deps.store ?? useFriendsAttention;
  let alive = true;
  let mailPending = false;
  let interactionsPending = false;
  store.getState().ensureAccount(deps.accountId);
  if (!deps.receiveInteractions) store.getState().setInteractionUnread(deps.accountId, 0);

  async function refreshMail(): Promise<void> {
    if (!alive || mailPending) return;
    const current = store.getState();
    if (current.accountId !== deps.accountId || current.mailboxActive) return;
    mailPending = true;
    try {
      const unread = await deps.loadMail();
      if (!alive) return;
      const latest = store.getState();
      if (latest.accountId === deps.accountId && !latest.mailboxActive) latest.setMailUnread(deps.accountId, unread);
    } catch (error) {
      if (alive && isExpiredFriendsSession(error)) store.getState().reset();
    } finally {
      mailPending = false;
    }
  }

  async function refreshInteractions(): Promise<void> {
    if (!alive || !deps.receiveInteractions || interactionsPending) return;
    if (store.getState().accountId !== deps.accountId || store.getState().interactionsActive) return;
    interactionsPending = true;
    try {
      const unread = await deps.loadInteractions();
      if (alive && unread !== null) {
        const latest = store.getState();
        if (latest.accountId === deps.accountId && !latest.interactionsActive) latest.setInteractionUnread(deps.accountId, unread);
      }
    } catch (error) {
      if (alive && isExpiredFriendsSession(error)) store.getState().reset();
    } finally {
      interactionsPending = false;
    }
  }

  return {
    refresh: () => { void refreshMail(); void refreshInteractions(); },
    refreshMail,
    refreshInteractions,
    dispose: () => { alive = false; },
  };
}
