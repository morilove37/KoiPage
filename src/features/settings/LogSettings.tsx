import { useToast } from '@/components/Toast';
import { useEffect, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { Button } from '@/components/ui/button';
import { invoke, flushLogs, recordLog } from '@/lib/logging';

interface LogInfo { directory: string; fileCount: number; totalBytes: number; maxFileBytes: number; maxFiles: number }
const size = (bytes: number) => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function LogSettings() {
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
      const path = await save({ title: '导出诊断日志', defaultPath: `KoiPage-日志-${stamp}.txt`, filters: [{ name: '文本日志', extensions: ['txt'] }] });
      if (!path) return;
      recordLog('INFO', 'logs', '用户导出诊断日志');
      await flushLogs();
      await invoke<void>('logs_export', { path });
      toast('日志已导出，可用于反馈问题。');
      await refresh();
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }
  return <div className="space-y-3" data-log-settings>
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy || !info} onClick={() => void exportLogs()}>{busy ? '导出中…' : '导出日志'}</Button>
      <Button variant="outline" disabled={busy || !info} onClick={() => {
        setError(null);
        void invoke<void>('logs_open_directory').catch(cause => setError(String(cause)));
      }}>打开日志目录</Button>
      <Button variant="ghost" loading={refreshing} disabled={busy} onClick={() => void refresh()}>刷新日志信息</Button>
    </div>
    {info ? <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-xl border border-border bg-muted/30 p-3 text-xs leading-5 text-muted-foreground">
      <dt>当前日志</dt>
      <dd className="font-medium tabular-nums text-foreground">{info.fileCount} 个文件 · {size(info.totalBytes)}</dd>
      <dt>存储位置</dt>
      <dd className="select-text break-all font-mono text-foreground">{info.directory}</dd>
      <dt>保留规则</dt>
      <dd>每个文件最多 {size(info.maxFileBytes)}，自动保留最近 {info.maxFiles} 个文件。</dd>
    </dl> : refreshing ? <p role="status" className="text-xs text-muted-foreground">正在读取日志信息…</p> : null}
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
  </div>;
}
