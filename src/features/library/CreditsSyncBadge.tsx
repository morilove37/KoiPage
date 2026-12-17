import { useTranslate } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { useCreditsSyncStatus } from './useCreditsSyncStatus';

/**
 * 人物与声优同步控制面板。
 *
 * 从库页筛选条移至「设置 → 资料与人物」，保留后台全库补全的进度展示、
 * Bangumi 令牌提示以及手动重刷入口；库页仅在「···」菜单保留轻量触发项。
 */
export function CreditsSyncPanel() {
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
    <div id="settings-credits-sync" className="mt-5 space-y-2.5 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">人物与声优同步</h3>
      <p className="text-xs leading-relaxed text-muted-foreground">
        应用启动时会在后台为已绑定作品同步主创、角色与声优资料，用于筛选和详情展示。如人物列表不全或仍显示日文名，可手动触发全库重刷。
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void syncAll(true).catch(() => {})}
        >
          {busy ? progress : t('credits.syncAllPeople')}
        </Button>
        {busy && title ? (
          <span className="max-w-72 truncate text-xs text-muted-foreground" title={title}>{title}</span>
        ) : null}
        {!busy && status.updated > 0 ? (
          <span className="text-xs text-muted-foreground">
            {t('credits.syncUpdated', { count: status.updated })}
          </span>
        ) : null}
      </div>
      {busy && status.total > 0 ? (
        <progress
          aria-label="人物同步进度"
          max={Math.max(1, status.total)}
          value={status.completed}
          className="h-1.5 w-full max-w-md accent-primary"
        />
      ) : null}
      {status.rateLimited ? (
        <p role="status" className="text-xs text-amber-600 dark:text-amber-400">
          {t('credits.syncRateLimited')}
        </p>
      ) : null}
      {status.authWarning ? (
        <p role="status" className="text-xs text-amber-600 dark:text-amber-400" title={status.authWarning}>
          {t('credits.syncAuthWarning')}
          <a href="#settings-bangumi-sync" className="ml-1.5 text-primary underline underline-offset-2">
            前往配置
          </a>
        </p>
      ) : null}
    </div>
  );
}

export { CreditsSyncPanel as CreditsSyncBadge };
