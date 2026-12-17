import { Button } from '@/components/ui/button';
import { useTranslate } from '@/lib/i18n';
import type { ResolveChoice, SyncItem } from './api';
import { conflictFieldDiffs, conflictFieldLabel, conflictFieldText } from './model';

export function SyncConflictPanel({ item, busy, resolve, pause, pendingChoice }: {
  item: SyncItem; busy: boolean; resolve: (choice: ResolveChoice) => void; pause?: () => void;
  /** Choice already saved for this conflict snapshot, applied on the next sync. */
  pendingChoice?: ResolveChoice | null;
}) {
  const t = useTranslate();
  if (!item.conflict) return null;
  const conflict = item.conflict;
  const rows = conflictFieldDiffs(conflict);
  const fields = conflict.fields.length > 0
    ? conflict.fields.map(field => conflictFieldLabel(field, t)).join(t('bangumiSync.listSeparator'))
    : '—';
  const diffCells = 'px-2 py-1.5 align-top whitespace-pre-wrap break-words';
  return <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
    <p className="font-medium">{t('bangumiSync.conflict.title', { fields })}</p>
    <p className="break-words text-xs text-muted-foreground">{conflict.reason}</p>
    <div className="overflow-x-auto rounded-md border border-border bg-card/60">
      <table className="w-full min-w-[18rem] table-fixed border-collapse text-sm">
        <thead>
          <tr className="border-b border-border text-xs text-muted-foreground">
            <th scope="col" className="w-[26%] px-2 py-1.5 text-left font-medium">{t('bangumiSync.conflict.fieldColumn')}</th>
            <th scope="col" className="w-[37%] px-2 py-1.5 text-left font-medium">{t('bangumiSync.conflict.local')}</th>
            <th scope="col" className="w-[37%] px-2 py-1.5 text-left font-medium">Bangumi</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => <tr key={row.field} data-field={row.field} data-differs={row.differs ? 'true' : 'false'} className={index > 0 ? 'border-t border-border' : undefined}>
            <th scope="row" className={`px-2 py-1.5 text-left align-top font-normal ${row.differs ? 'bg-amber-500/15 font-medium text-foreground' : 'text-muted-foreground'}`}>
              {t(`bangumiSync.conflict.field.${row.field}`)}
              {row.differs && <span className="ml-1 inline-block rounded bg-amber-500/25 px-1 text-[10px] leading-4 align-middle font-medium">{t('bangumiSync.conflict.differs')}</span>}
            </th>
            <td className={`${diffCells} ${row.differs ? 'bg-amber-500/10 font-medium text-foreground' : 'text-muted-foreground'}`}>{conflictFieldText(row.field, row.local, t)}</td>
            <td className={`${diffCells} ${row.differs ? 'bg-amber-500/10 font-medium text-foreground' : 'text-muted-foreground'}`}>{conflictFieldText(row.field, row.remote, t)}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
    {pendingChoice && <p role="status" className="rounded bg-amber-500/15 px-2 py-1 text-xs font-medium">
      {t('bangumiSync.conflict.pending', { choice: t(pendingChoice === 'local' ? 'bangumiSync.choice.local' : 'bangumiSync.choice.remote') })}
    </p>}
    <p className="text-xs text-muted-foreground">{t('bangumiSync.conflict.hint')}</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant={pendingChoice === 'local' ? 'default' : 'outline'} aria-pressed={pendingChoice === 'local'} disabled={busy} onClick={() => resolve('local')}>{t('bangumiSync.conflict.keepLocal')}</Button>
      <Button type="button" size="sm" variant={pendingChoice === 'remote' ? 'default' : 'outline'} aria-pressed={pendingChoice === 'remote'} disabled={busy} onClick={() => resolve('remote')}>{t('bangumiSync.conflict.keepRemote')}</Button>
      {pause && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={pause}>{t('bangumiSync.conflict.pause')}</Button>}
    </div>
  </div>;
}
