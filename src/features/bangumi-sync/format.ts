import { formatDateTime } from '@/lib/date-format';
import { parseSyncTime } from './model';

const SYNC_TIME_STYLE: Intl.DateTimeFormatOptions = {
  year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
};

/** Locale-aware display for a sync timestamp; absent or malformed values return null. */
export function formatSyncTime(value: string | null | undefined): string | null {
  const date = parseSyncTime(value);
  return date ? formatDateTime(date, SYNC_TIME_STYLE) : null;
}
