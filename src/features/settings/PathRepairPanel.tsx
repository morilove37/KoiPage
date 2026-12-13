import { useToast } from '@/components/Toast';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { PathInput } from '@/components/ui/path-input';
import { Field } from '@/components/ui/input';
import { ConfirmDialog } from '@/components/ui/dialog';
import { DuplicateMergePanel } from './DuplicateMergePanel';
import { ready } from '@/lib/db';
import { invoke } from '@/lib/logging';
import { errorMessage } from '@/features/io/io';
import { refreshInstallationState } from '@/features/installation/store';
import { useAppStore } from '@/store/app';

interface PathCheck { id: number; title: string; installPath: string; exePath: string | null; state: 'archived' | 'ok' | 'offline' | 'missingFolder' | 'missingExe' }
interface Relocation { id: number; title: string; oldInstallPath: string; newInstallPath: string; newExePath: string | null; newWorkdir: string | null; newSavePath: string | null; ready: boolean; message: string; fingerprint: string }
interface HealthIssue { id: number; title: string; installPath: string; exePath: string | null; coverPath: string | null; problems: HealthProblem[]; installProblem: InstallProblem | null }
interface AutoArchivedGame { id: number; title: string; installPath: string }
interface HealthReport { checked: number; healthy: number; missingInstall: number; missingExe: number; missingCover: number; duplicateInstall: number; archived: number; autoArchived: number; autoArchivedGames: AutoArchivedGame[]; undoBatchId: number | null; issues: HealthIssue[] }
interface HealthUndoResult { restored: number; skipped: number }
type HealthProblem = 'missingInstall' | 'missingExe' | 'missingCover' | 'duplicateInstall';
type InstallProblem = 'missing' | 'offline' | 'notDirectory' | 'inaccessible' | 'invalidPath' | 'running' | 'restored' | 'changed';
const stateLabels = { archived: '已卸载 / 已归档', ok: '正常', offline: '磁盘离线或不可访问', missingFolder: '安装目录缺失', missingExe: '启动文件缺失' };
const problemLabels: Record<HealthProblem, string> = {
  missingInstall: '安装目录不存在',
  missingExe: '启动文件不存在',
  missingCover: '封面文件丢失',
  duplicateInstall: '安装路径重复',
};
const installProblemLabels: Record<InstallProblem, string> = {
  missing: '安装目录不存在',
  offline: '安装目录所在的磁盘或网络共享离线',
  notDirectory: '安装路径或其上级指向文件',
  inaccessible: '无法访问安装目录，请检查路径和访问权限',
  invalidPath: '安装路径为空或不是完整的绝对路径',
  running: '安装目录缺失，游戏仍在运行',
  restored: '检查期间安装目录已恢复，可重新检查',
  changed: '检查期间路径或安装状态已变动，请重新检查',
};

export function PathRepairPanel() {
  const [checks, setChecks] = useState<PathCheck[] | null>(null);
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [oldRoot, setOldRoot] = useState('');
  const [newRoot, setNewRoot] = useState('');
  const [preview, setPreview] = useState<Relocation[] | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const bump = useAppStore(state => state.bumpPlayTimeRevision);
  async function operation(action: () => Promise<void>) {
    setBusy(true); setError(null); void 0;
    try { await ready; await action(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  async function check() { await operation(async () => { setChecks(await invoke<PathCheck[]>('game_paths_check')); }); }
  async function healthCheck() { await operation(async () => {
    const report = await invoke<HealthReport>('library_health_check');
    setHealth(report);
    if (report.autoArchivedGames.length > 0) {
      setChecks(null);
      await refreshInstallationState();
      toast(`已将 ${report.autoArchivedGames.length} 部安装目录缺失的游戏自动归档为已卸载。`);
    }
  }); }
  async function undoHealthCheck(batchId: number) { await operation(async () => {
    const result = await invoke<HealthUndoResult>('library_health_undo', { batchId });
    setHealth(null);
    setChecks(null);
    await refreshInstallationState();
    const skipped = result.skipped > 0 ? ` ${result.skipped} 部记录已变动或正在运行，保留原状态。` : '';
    toast(`已撤销 ${result.restored} 部游戏的自动归档。${skipped}`);
  }); }
  async function inspect() { await operation(async () => {
    const rows = await invoke<Relocation[]>('game_paths_preview', { oldRoot, newRoot });
    setPreview(rows); setSelected(new Set(rows.filter(row => row.ready).map(row => row.id)));
  }); }
  async function apply() { setConfirm(false); await operation(async () => {
    const expected = (preview ?? []).filter(row => selected.has(row.id)).map(row => ({ id: row.id, fingerprint: row.fingerprint }));
    const count = await invoke<number>('game_paths_apply', { oldRoot, newRoot, ids: [...selected], expected });
    setPreview(null); setSelected(new Set()); setChecks(await invoke<PathCheck[]>('game_paths_check')); bump();
    toast(`已修复 ${count} 部游戏的路径，游玩历史和标签已保留。`);
  }); }
  const updateRoot = (kind: 'old' | 'new', value: string) => { if (kind === 'old') setOldRoot(value); else setNewRoot(value); setPreview(null); setSelected(new Set()); };
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" loading={busy} onClick={() => void check()}>检查游戏路径</Button>
      <Button variant="outline" loading={busy} onClick={() => void healthCheck()}>库健康检查</Button>
    </div>
    <p className="text-xs leading-relaxed text-muted-foreground">检查安装目录与启动程序；已卸载 / 已归档的游戏不计入路径异常，也不参与批量修复。外接硬盘暂未连接时保留收藏，重新连接后再检查即可。库健康检查会把磁盘仍可访问、但安装目录已不存在的作品自动归档为已卸载。</p>
    {health ? <div className="space-y-2 text-xs">
      <p>已检查 {health.checked} 部，健康 {health.healthy} 部，已归档 {health.archived + health.autoArchived} 部{health.autoArchived > 0 ? `（本次自动归档 ${health.autoArchived} 部）` : ''}，需处理 {health.issues.length} 部。</p>
      {health.autoArchivedGames.length > 0 && health.undoBatchId !== null ? <div className="space-y-1 rounded-md border border-border bg-muted/40 p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium text-primary">本次自动归档 {health.autoArchived} 部（安装目录已缺失，标记为已卸载）</p>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => {
            if (health.undoBatchId !== null) void undoHealthCheck(health.undoBatchId);
          }}>撤销本次自动归档</Button>
        </div>
        <ul className="divide-y divide-border">{health.autoArchivedGames.map(game => <li key={game.id} className="py-1"><p className="font-medium">{game.title}</p><p className="break-all text-muted-foreground">{game.installPath}</p></li>)}</ul>
      </div> : null}
      <p className="text-muted-foreground">安装路径需检查 {health.missingInstall} · 启动文件缺失 {health.missingExe} · 封面丢失 {health.missingCover} · 路径重复 {health.duplicateInstall}</p>
      {health.issues.length > 0 ? <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">{health.issues.map(issue => <li key={issue.id} className="space-y-1 p-2"><p className="font-medium">{issue.title} · {issue.problems.map(problem => problem === 'missingInstall' && issue.installProblem ? installProblemLabels[issue.installProblem] : problemLabels[problem]).join('、')}</p><p className="break-all text-muted-foreground">{issue.installPath}</p>{issue.problems.includes('missingCover') && issue.coverPath ? <p className="break-all text-muted-foreground">封面：{issue.coverPath}</p> : null}</li>)}</ul> : <p className="text-primary">没有发现待处理的问题。</p>}
    </div> : null}
    {checks ? <div className="space-y-2 text-xs"><p>已检查 {checks.length} 部，正常 {checks.filter(row => row.state === 'ok').length} 部，已归档 {checks.filter(row => row.state === 'archived').length} 部，需检查 {checks.filter(row => row.state !== 'ok' && row.state !== 'archived').length} 部。</p><ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">{checks.filter(row => row.state !== 'ok').map(row => <li key={row.id} className="space-y-1 p-2"><p className="font-medium">{row.title} · {stateLabels[row.state]}</p><p className="break-all text-muted-foreground">{row.exePath || row.installPath || '未设置安装路径（无游戏文件）'}</p></li>)}</ul></div> : null}
    <div className="space-y-3 border-t border-border pt-4"><h3 className="text-sm font-medium">游戏搬盘后的批量修复</h3><p className="text-xs text-muted-foreground">更新路径记录，不移动游戏文件。</p>
      <Field label="原游戏根目录"><PathInput label="原游戏根目录" kind="directory" value={oldRoot} disabled={busy} onChange={value => updateRoot('old', value)} /></Field>
      <Field label="新游戏根目录"><PathInput label="新游戏根目录" kind="directory" value={newRoot} disabled={busy} onChange={value => updateRoot('new', value)} /></Field>
      <Button size="sm" variant="outline" disabled={busy || !oldRoot.trim() || !newRoot.trim()} onClick={() => void inspect()}>预览路径变更</Button>
    </div>
    {preview ? <div className="space-y-3"><ul className="max-h-80 divide-y divide-border overflow-y-auto rounded-md border border-border">{preview.map(row => <li key={row.id} className="space-y-1 p-3 text-xs"><label className="flex gap-2"><input type="checkbox" aria-label={`修复${row.title}`} disabled={!row.ready || busy} checked={selected.has(row.id)} onChange={event => { setSelected(current => { const next = new Set(current); if (event.target.checked) next.add(row.id); else next.delete(row.id); return next; }); }} /><span className="font-medium">{row.title}</span></label><p className="break-all text-muted-foreground">原目录：{row.oldInstallPath}</p><p className="break-all">新目录：{row.newInstallPath}</p><p className="break-all text-muted-foreground">启动：{row.newExePath || '未设置'}{row.newWorkdir ? ` · 工作目录：${row.newWorkdir}` : ''}</p>{row.newSavePath ? <p className="break-all text-muted-foreground">存档：{row.newSavePath}</p> : null}<p className={row.ready ? 'text-primary' : 'text-destructive'}>{row.message}</p></li>)}</ul><Button size="sm" disabled={busy || selected.size === 0} onClick={() => setConfirm(true)}>更新选中的 {selected.size} 部游戏</Button></div> : null}
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    <ConfirmDialog open={confirm} title="确认更新游戏路径？" description={`将更新选中的 ${selected.size} 部游戏。启动程序与工作目录会再次检查，记录 ID、标签和游玩历史保留。`} confirmText="确认修复" onCancel={() => setConfirm(false)} onConfirm={() => void apply()} />
    <DuplicateMergePanel />
  </div>;
}
