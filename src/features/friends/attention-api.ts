import { initDatabase } from '@/lib/db';
import { invoke } from '@/lib/logging';

/**
 * Lightweight unread probe for the sidebar badge. The full interaction inbox
 * stays owned by the Friends page; this only asks for the unread slice and
 * validates the count before it can reach the shell.
 */
export async function friendsInteractUnread(): Promise<number | null> {
  await initDatabase();
  const value = await invoke<unknown>('friends_interact', {
    action: 'list',
    id: null,
    friend: null,
    filter: 'unread',
    offset: 0,
  });
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const unread = (value as { unread?: unknown }).unread;
  return typeof unread === 'number' && Number.isSafeInteger(unread) && unread >= 0 ? unread : null;
}
