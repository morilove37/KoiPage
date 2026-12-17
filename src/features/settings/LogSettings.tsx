import { useToast } from '@/components/Toast';
import { useEffect, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { Button } from '@/components/ui/button';
import { invoke, flushLogs, recordLog } from '@/lib/logging';
import { useTranslate } from '@/lib/i18n';

interface LogInfo { directory: string; fileCount: number; totalBytes: number; maxFileBytes: number; maxFiles: number }
const size = (bytes: number) => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function LogSettings() {
  const t = useTranslate();
  const [info, setInfo] = useState<LogInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const [refreshing, setRefreshing] = useState(true);
  async function refresh() {
    setRefreshing(true);
    try { setInfo(await invoke<LogInfo>('logs_info')); setError(null); }
    catch (cause) { setError(String(cause)); }
    finally { setRefreshing(false); }
  }
  useEffect(() => { void refresh(); }, []);
  async function exportLogs() {
    setBusy(true); setError(null);
    try {
      const stamp = new Date().toLocaleDateString('sv-SE');
      const path = await save({ title: t('settingsUi.logs.exportTitle'), defaultPath: `KoiPage-日志-${stamp}.txt`, filters: [{ name: t('settingsUi.logs.exportFilterName'), extensions: ['txt'] }] });
      if (!path) return;
      recordLog('INFO', 'logs', t('settingsUi.logs.recordExport'));
      await flushLogs();
      await invoke<void>('logs_export', { path });
      toast(t('settingsUi.logs.exportedToast'));
      await refresh();
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }
  return <div className="space-y-3" data-log-settings>
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy || !info} onClick={() => void exportLogs()}>{busy ? t('settingsUi.logs.exporting') : t('settingsUi.logs.export')}</Button>
      <Button variant="outline" disabled={busy || !info} onClick={() => {
        setError(null);
        void invoke<void>('logs_open_directory').catch(cause => setError(String(cause)));
      }}>{t('settingsUi.logs.openDirectory')}</Button>
      <Button variant="ghost" loading={refreshing} disabled={busy} onClick={() => void refresh()}>{t('settingsUi.logs.refresh')}</Button>
    </div>
    {info ? <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-xl border border-border bg-muted/30 p-3 text-xs leading-5 text-muted-foreground">
      <dt>{t('settingsUi.logs.currentLogs')}</dt>
      <dd className="font-medium tabular-nums text-foreground">{t('settingsUi.logs.fileSummary', { count: info.fileCount, size: size(info.totalBytes) })}</dd>
      <dt>{t('settingsUi.logs.storageLocation')}</dt>
      <dd className="select-text break-all font-mono text-foreground">{info.directory}</dd>
      <dt>{t('settingsUi.logs.retention')}</dt>
      <dd>{t('settingsUi.logs.retentionRule', { max: size(info.maxFileBytes), count: info.maxFiles })}</dd>
    </dl> : refreshing ? <p role="status" className="text-xs text-muted-foreground">{t('settingsUi.logs.loading')}</p> : null}
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
  </div>;
}
