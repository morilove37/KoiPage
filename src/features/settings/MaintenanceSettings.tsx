import { formatDateTime } from "../../lib/date-format.ts";
import { useToast } from "@/components/Toast";
import { useCallback, useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { invoke } from "@/lib/logging";

interface DiagnosticsReport { path: string; bytes: number; logFiles: number; games: number; sessions: number }
interface MaintainReport {
  bytesBefore: number;
  bytesAfter: number;
  freedBytes: number;
  freelistBefore: number;
  integrityOk: boolean;
  durationMs: number;
}
interface CoverCacheStats {
  directory: string;
  originals: number;
  originalBytes: number;
  thumbnails: number;
  thumbnailBytes: number;
  orphans: number;
  orphanBytes: number;
}
interface CoverCacheClean { removed: number; freedBytes: number }
interface CoverCacheRebuild { built: number; skipped: number; failed: number }
interface AutoBackupSettings { enabled: boolean; keep: number; lastAt: string | null; directory: string }
interface AutoBackupEntry { path: string; createdAt: string; bytes: number }
interface AutoBackupRun { created: AutoBackupEntry | null; skipped: string | null; pruned: number }

const MIN_KEEP = 2;
const MAX_KEEP = 60;

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function stamp(iso: string | null): string {
  if (!iso) return "还没有备份过";
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : formatDateTime(parsed);
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Housekeeping: the three things that silently grow over a year of use.
 *
 * They share a section because they are the same chore — "the app is getting
 * big / slow, tidy it up" — and because each one is safe to run at any time.
 */
export function MaintenanceSettings() {
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [diagnostics, setDiagnostics] = useState<DiagnosticsReport | null>(null);
  const [maintain, setMaintain] = useState<MaintainReport | null>(null);
  const [confirmMaintain, setConfirmMaintain] = useState(false);

  const [covers, setCovers] = useState<CoverCacheStats | null>(null);
  const [confirmClean, setConfirmClean] = useState(false);

  const [backup, setBackup] = useState<AutoBackupSettings | null>(null);
  const [entries, setEntries] = useState<AutoBackupEntry[]>([]);
  const [keepDraft, setKeepDraft] = useState("");

  const loadCovers = useCallback(async () => {
    try {
      setCovers(await invoke<CoverCacheStats>("cover_cache_stats"));
    } catch (cause) {
      setError(message(cause));
    }
  }, []);

  const loadBackup = useCallback(async () => {
    try {
      const [settings, list] = await Promise.all([
        invoke<AutoBackupSettings>("auto_backup_settings_get"),
        invoke<AutoBackupEntry[]>("auto_backup_list"),
      ]);
      setBackup(settings);
      setKeepDraft(String(settings.keep));
      setEntries(list);
    } catch (cause) {
      setError(message(cause));
    }
  }, []);

  useEffect(() => {
    void loadCovers();
    void loadBackup();
  }, [loadCovers, loadBackup]);

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(null);
    }
  }

  const exportDiagnostics = () => run("diagnostics", async () => {
    const date = new Date().toLocaleDateString("sv-SE");
    const path = await save({
      title: "保存诊断包",
      defaultPath: `KoiPage-诊断-${date}.txt`,
      filters: [{ name: "诊断文本", extensions: ["txt"] }],
    });
    if (!path) return;
    const report = await invoke<DiagnosticsReport>("diagnostics_export", { path });
    setDiagnostics(report);
    toast(`诊断包已保存（${size(report.bytes)}），可直接发给开发者排查问题。`);
  });

  const maintainDatabase = () => run("maintain", async () => {
    const report = await invoke<MaintainReport>("db_maintain");
    setMaintain(report);
    setConfirmMaintain(false);
    toast(report.integrityOk
      ? report.freedBytes > 0
        ? `数据库检查通过，整理后释放 ${size(report.freedBytes)}。`
        : "数据库检查通过，当前没有可释放的空间。"
      : "数据库完整性检查未通过，已跳过整理。请先导出诊断包反馈。");
  });

  const cleanCovers = () => run("clean", async () => {
    const result = await invoke<CoverCacheClean>("cover_cache_clean");
    setConfirmClean(false);
    await loadCovers();
    toast(result.removed > 0
      ? `已清理 ${result.removed} 个无引用的封面，释放 ${size(result.freedBytes)}。`
      : "没有需要清理的封面。");
  });

  const rebuildCovers = () => run("rebuild", async () => {
    const result = await invoke<CoverCacheRebuild>("cover_cache_rebuild", { force: false });
    await loadCovers();
    toast(result.failed > 0
      ? `重建完成：${result.built} 个，跳过 ${result.skipped} 个，${result.failed} 个失败。`
      : `重建完成：新生成 ${result.built} 个缩略图，跳过 ${result.skipped} 个已存在的。`);
  });

  const saveBackup = (enabled: boolean, keep: number) => run("backup", async () => {
    const settings = await invoke<AutoBackupSettings>("auto_backup_settings_set", { enabled, keep });
    setBackup(settings);
    setKeepDraft(String(settings.keep));
    await loadBackup();
    toast(enabled ? "已开启每日自动备份。" : "已关闭自动备份，已有备份保留。");
  });

  const runBackupNow = () => run("run-backup", async () => {
    const result = await invoke<AutoBackupRun>("auto_backup_run", { force: true });
    await loadBackup();
    toast(result.created
      ? `已备份（${size(result.created.bytes)}）${result.pruned > 0 ? `，并按保留份数清掉 ${result.pruned} 份旧备份` : ""}。`
      : result.skipped ?? "本次没有备份。");
  });

  const deleteBackup = (path: string) => run(`delete:${path}`, async () => {
    await invoke<void>("auto_backup_delete", { path });
    await loadBackup();
    toast("已删除这份自动备份。");
  });

  return (
    <div className="space-y-6">
      {/* Diagnostics ------------------------------------------------------ */}
      <div className="space-y-2">
        <p className="text-sm font-medium">诊断包</p>
        <p className="text-xs text-muted-foreground">
          把版本、系统、存储位置、数据库规模、运行状态和最近日志打包成一个文本文件。反馈问题时附上它，比截图更好定位。
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" loading={busy === "diagnostics"} onClick={() => void exportDiagnostics()}>
            导出诊断包
          </Button>
        </div>
        {diagnostics ? (
          <p className="break-all text-xs text-muted-foreground">
            已保存到 {diagnostics.path} · {size(diagnostics.bytes)} · 收录 {diagnostics.logFiles} 个日志文件 · 游戏 {diagnostics.games} 部 · 游玩记录 {diagnostics.sessions} 条
          </p>
        ) : null}
      </div>

      {/* Database --------------------------------------------------------- */}
      <div className="space-y-2 border-t border-border pt-4">
        <p className="text-sm font-medium">数据库整理</p>
        <p className="text-xs text-muted-foreground">
          删除大量游戏后，数据库文件不会自动缩小。整理会先做完整性检查，通过后再回收空页并优化查询统计。数据不会丢失，但需要几秒到几十秒。
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" loading={busy === "maintain"} onClick={() => setConfirmMaintain(true)}>
            检查并整理
          </Button>
        </div>
        {maintain ? (
          <p className="text-xs text-muted-foreground">
            {maintain.integrityOk ? "完整性检查通过" : "完整性检查未通过"} · {size(maintain.bytesBefore)} → {size(maintain.bytesAfter)}
            {maintain.freedBytes > 0 ? ` · 释放 ${size(maintain.freedBytes)}` : ""} · 耗时 {(maintain.durationMs / 1000).toFixed(1)} 秒
          </p>
        ) : null}
      </div>

      {/* Cover cache ------------------------------------------------------ */}
      <div className="space-y-2 border-t border-border pt-4">
        <p className="text-sm font-medium">封面缓存</p>
        <p className="text-xs text-muted-foreground">
          每张封面会额外生成一张小缩略图供列表使用。换过封面或删过游戏后，旧文件会留在缓存目录里。
        </p>
        {covers ? (
          <dl className="space-y-1 text-xs text-muted-foreground">
            <div><dt className="inline">封面：</dt><dd className="inline">{covers.originals} 张 · {size(covers.originalBytes)}</dd></div>
            <div><dt className="inline">缩略图：</dt><dd className="inline">{covers.thumbnails} 张 · {size(covers.thumbnailBytes)}</dd></div>
            <div><dt className="inline">无引用：</dt><dd className="inline">{covers.orphans} 个 · {size(covers.orphanBytes)}</dd></div>
            <div><dt className="inline">目录：</dt><dd className="inline break-all">{covers.directory}</dd></div>
          </dl>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" loading={busy === "clean"} disabled={!covers?.orphans} onClick={() => setConfirmClean(true)}>
            清理无引用封面
          </Button>
          <Button size="sm" variant="ghost" loading={busy === "rebuild"} onClick={() => void rebuildCovers()}>
            重建缩略图
          </Button>
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void loadCovers()}>
            重新统计
          </Button>
        </div>
      </div>

      {/* Auto backup ------------------------------------------------------ */}
      <div className="space-y-2 border-t border-border pt-4">
        <p className="text-sm font-medium">每日自动备份</p>
        <p className="text-xs text-muted-foreground">
          启动应用时若距上次备份超过一天，会在后台把游戏库打包一份放到数据库旁边。备份跟着数据库走，所以数据库搬家时请一并带走。
        </p>
        {backup ? (
          <div className="space-y-3">
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={backup.enabled}
                disabled={busy !== null}
                onChange={(event) => void saveBackup(event.target.checked, backup.keep)}
              />
              <span>开启每日自动备份</span>
            </label>
            <div className="flex flex-wrap items-end gap-2">
              <Field label={`保留份数（${MIN_KEEP}–${MAX_KEEP}）`} className="w-40">
                <Input
                  type="number"
                  min={MIN_KEEP}
                  max={MAX_KEEP}
                  value={keepDraft}
                  disabled={busy !== null}
                  onChange={(event) => setKeepDraft(event.target.value)}
                  onBlur={() => {
                    const next = Number(keepDraft);
                    if (Number.isInteger(next) && next !== backup.keep) void saveBackup(backup.enabled, next);
                    else setKeepDraft(String(backup.keep));
                  }}
                />
              </Field>
              <Button size="sm" variant="outline" loading={busy === "run-backup"} onClick={() => void runBackupNow()}>
                立即备份一次
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">上次备份：{stamp(backup.lastAt)}</p>
            {entries.length === 0 ? (
              <p className="text-xs text-muted-foreground">还没有自动备份。第一次会在下次启动时生成。</p>
            ) : (
              <ul className="max-h-48 space-y-1 overflow-y-auto">
                {entries.map((entry) => (
                  <li key={entry.path} className="flex items-center justify-between gap-2 rounded border border-border/60 px-2 py-1 text-xs">
                    <span className="min-w-0 break-all">{stamp(entry.createdAt)} · {size(entry.bytes)}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="shrink-0 text-destructive"
                      disabled={busy !== null}
                      onClick={() => void deleteBackup(entry.path)}
                    >
                      删除
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <p className="break-all text-xs text-muted-foreground">存放位置：{backup.directory}</p>
          </div>
        ) : null}
      </div>

      {error ? <p role="alert" className="break-all text-xs text-destructive">{error}</p> : null}

      <ConfirmDialog
        open={confirmMaintain}
        busy={busy === "maintain"}
        title="检查并整理数据库？"
        description="请先结束正在运行的游戏。整理期间不要关闭应用。"
        confirmText="开始整理"
        onConfirm={() => void maintainDatabase()}
        onCancel={() => { if (busy === null) setConfirmMaintain(false); }}
      />
      <ConfirmDialog
        open={confirmClean}
        destructive
        busy={busy === "clean"}
        title="清理无引用的封面？"
        description={covers
          ? `将删除 ${covers.orphans} 个文件，释放约 ${size(covers.orphanBytes)}。正在使用的封面不受影响。`
          : undefined}
        confirmText="清理"
        onConfirm={() => void cleanCovers()}
        onCancel={() => { if (busy === null) setConfirmClean(false); }}
      />
    </div>
  );
}
