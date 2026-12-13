import { useTranslate } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { useCreditsSyncStatus } from './useCreditsSyncStatus';

/**
 * Sweep status + manual "sync every person" entry, next to the person filter.
 *
 * Sits here rather than in a settings page because the question it answers
 * ("why are names still Japanese / why is this list short?") is asked while
 * looking at the library. The dropdown refreshes on its own through
 * `credits-updated`; this only reports and triggers.
 */
export function CreditsSyncBadge() {
  const t = useTranslate();
  const { status, starting, syncAll } = useCreditsSyncStatus();
  const busy = status.running || starting;

  const progress = status.total > 0
    ? t('credits.syncProgress', { completed: status.completed, total: status.total })
    : t('credits.syncStarting');
  const title = status.currentTitle
    ? t('credits.syncCurrent', { title: status.currentTitle })
    : null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        className="h-8 px-3 text-xs"
        disabled={busy}
        onClick={() => void syncAll(true).catch(() => {})}
      >
        {busy ? progress : t('credits.syncAllPeople')}
      </Button>
      {busy && title ? (
        <span className="max-w-56 truncate text-xs text-muted-foreground" title={title}>{title}</span>
      ) : null}
      {status.rateLimited ? (
        <span role="status" className="text-xs text-amber-600">
          {t('credits.syncRateLimited')}
        </span>
      ) : null}
      {status.authWarning ? (
        <span role="status" className="text-xs text-amber-600" title={status.authWarning}>
          {t('credits.syncAuthWarning')}
        </span>
      ) : null}
      {!busy && status.updated > 0 ? (
        <span className="text-xs text-muted-foreground">
          {t('credits.syncUpdated', { count: status.updated })}
        </span>
      ) : null}
    </div>
  );
}
