import { useToast } from "@/components/Toast";
import { useCallback, useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { useTranslate } from "@/lib/i18n";
import { invoke } from "@/lib/logging";
import { LogSettings } from "./LogSettings";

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

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * 维护与诊断：数据库整理、封面缓存清理、运行日志与诊断包。
 *
 * （每日自动备份已迁至「备份与数据」，让所有备份能力收拢在一起。）
 */
export function MaintenanceSettings() {
  const t = useTranslate();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [diagnostics, setDiagnostics] = useState<DiagnosticsReport | null>(null);
  const [maintain, setMaintain] = useState<MaintainReport | null>(null);
  const [confirmMaintain, setConfirmMaintain] = useState(false);

  const [covers, setCovers] = useState<CoverCacheStats | null>(null);
  const [confirmClean, setConfirmClean] = useState(false);

  const loadCovers = useCallback(async () => {
    try {
      setCovers(await invoke<CoverCacheStats>("cover_cache_stats"));
    } catch (cause) {
      setError(message(cause));
    }
  }, []);

  useEffect(() => {
    void loadCovers();
  }, [loadCovers]);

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
      title: t("settingsUi.maintenance.diagnosticsSaveTitle"),
      defaultPath: `KoiPage-诊断-${date}.txt`,
      filters: [{ name: t("settingsUi.maintenance.diagnosticsFilterName"), extensions: ["txt"] }],
    });
    if (!path) return;
    const report = await invoke<DiagnosticsReport>("diagnostics_export", { path });
    setDiagnostics(report);
    toast(t("settingsUi.maintenance.diagnosticsSavedToast", { size: size(report.bytes) }));
  });

  const maintainDatabase = () => run("maintain", async () => {
    const report = await invoke<MaintainReport>("db_maintain");
    setMaintain(report);
    setConfirmMaintain(false);
    toast(report.integrityOk
      ? report.freedBytes > 0
        ? t("settingsUi.maintenance.maintainOkFreedToast", { size: size(report.freedBytes) })
        : t("settingsUi.maintenance.maintainOkNothingToast")
      : t("settingsUi.maintenance.maintainIntegrityFailedToast"));
  });

  const cleanCovers = () => run("clean", async () => {
    const result = await invoke<CoverCacheClean>("cover_cache_clean");
    setConfirmClean(false);
    await loadCovers();
    toast(result.removed > 0
      ? t("settingsUi.maintenance.cleanedToast", { count: result.removed, size: size(result.freedBytes) })
      : t("settingsUi.maintenance.nothingToCleanToast"));
  });

  const rebuildCovers = () => run("rebuild", async () => {
    const result = await invoke<CoverCacheRebuild>("cover_cache_rebuild", { force: false });
    await loadCovers();
    toast(result.failed > 0
      ? t("settingsUi.maintenance.rebuiltWithFailuresToast", { built: result.built, skipped: result.skipped, failed: result.failed })
      : t("settingsUi.maintenance.rebuiltToast", { built: result.built, skipped: result.skipped }));
  });

  return (
    <div className="space-y-5">
      {/* Database --------------------------------------------------------- */}
      <div className="space-y-2">
        <h3 className="text-sm font-medium">{t("settingsUi.maintenance.databaseTitle")}</h3>
        <p className="text-xs text-muted-foreground">
          {t("settingsUi.maintenance.databaseDescription")}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" loading={busy === "maintain"} onClick={() => setConfirmMaintain(true)}>
            {t("settingsUi.maintenance.maintainButton")}
          </Button>
        </div>
        {maintain ? (
          <p className="text-xs text-muted-foreground">
            {maintain.integrityOk ? t("settingsUi.maintenance.integrityOk") : t("settingsUi.maintenance.integrityFailed")} · {size(maintain.bytesBefore)} → {size(maintain.bytesAfter)}
            {maintain.freedBytes > 0 ? ` · ${t("settingsUi.maintenance.released", { size: size(maintain.freedBytes) })}` : ""} · {t("settingsUi.maintenance.duration", { seconds: (maintain.durationMs / 1000).toFixed(1) })}
          </p>
        ) : null}
      </div>

      {/* Cover cache ------------------------------------------------------ */}
      <div className="space-y-2 border-t border-border pt-5">
        <h3 className="text-sm font-medium">{t("settingsUi.maintenance.coverCacheTitle")}</h3>
        <p className="text-xs text-muted-foreground">
          {t("settingsUi.maintenance.coverCacheDescription")}
        </p>
        {covers ? (
          <dl className="space-y-1 text-xs text-muted-foreground">
            <div><dt className="inline">{t("settingsUi.maintenance.coversLabel")}</dt><dd className="inline">{t("settingsUi.maintenance.countAndSize", { count: covers.originals, unit: t("settingsUi.maintenance.unitImages"), size: size(covers.originalBytes) })}</dd></div>
            <div><dt className="inline">{t("settingsUi.maintenance.thumbnailsLabel")}</dt><dd className="inline">{t("settingsUi.maintenance.countAndSize", { count: covers.thumbnails, unit: t("settingsUi.maintenance.unitImages"), size: size(covers.thumbnailBytes) })}</dd></div>
            <div><dt className="inline">{t("settingsUi.maintenance.orphansLabel")}</dt><dd className="inline">{t("settingsUi.maintenance.countAndSize", { count: covers.orphans, unit: t("settingsUi.maintenance.unitFiles"), size: size(covers.orphanBytes) })}</dd></div>
            <div><dt className="inline">{t("settingsUi.maintenance.directoryLabel")}</dt><dd className="inline break-all">{covers.directory}</dd></div>
          </dl>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" loading={busy === "clean"} disabled={!covers?.orphans} onClick={() => setConfirmClean(true)}>
            {t("settingsUi.maintenance.cleanOrphansButton")}
          </Button>
          <Button size="sm" variant="ghost" loading={busy === "rebuild"} onClick={() => void rebuildCovers()}>
            {t("settingsUi.maintenance.rebuildThumbnailsButton")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void loadCovers()}>
            {t("settingsUi.maintenance.recountButton")}
          </Button>
        </div>
      </div>

      {/* Logs & Diagnostics ----------------------------------------------- */}
      <div id="settings-logs" className="space-y-4 border-t border-border pt-5">
        <div className="space-y-2">
          <h3 className="text-sm font-medium">{t("settingsUi.maintenance.logsTitle")}</h3>
          <LogSettings />
        </div>
        <div className="space-y-2 rounded-lg border border-border/80 bg-muted/20 p-3">
          <p className="text-xs font-medium">{t("settingsUi.maintenance.exportDiagnosticsTitle")}</p>
          <p className="text-xs text-muted-foreground">
            {t("settingsUi.maintenance.exportDiagnosticsDescription")}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" loading={busy === "diagnostics"} onClick={() => void exportDiagnostics()}>
              {t("settingsUi.maintenance.exportDiagnosticsButton")}
            </Button>
          </div>
          {diagnostics ? (
            <p className="break-all text-xs text-muted-foreground">
              {t("settingsUi.maintenance.diagnosticsResult", { path: diagnostics.path, size: size(diagnostics.bytes), logFiles: diagnostics.logFiles, games: diagnostics.games, sessions: diagnostics.sessions })}
            </p>
          ) : null}
        </div>
      </div>

      {error ? <p role="alert" className="break-all text-xs text-destructive">{error}</p> : null}

      <ConfirmDialog
        open={confirmMaintain}
        busy={busy === "maintain"}
        title={t("settingsUi.maintenance.confirmMaintainTitle")}
        description={t("settingsUi.maintenance.confirmMaintainDescription")}
        confirmText={t("settingsUi.maintenance.confirmMaintainAction")}
        onConfirm={() => void maintainDatabase()}
        onCancel={() => { if (busy === null) setConfirmMaintain(false); }}
      />
      <ConfirmDialog
        open={confirmClean}
        destructive
        busy={busy === "clean"}
        title={t("settingsUi.maintenance.confirmCleanTitle")}
        description={covers
          ? t("settingsUi.maintenance.confirmCleanDescription", { count: covers.orphans, size: size(covers.orphanBytes) })
          : undefined}
        confirmText={t("settingsUi.maintenance.confirmCleanAction")}
        onConfirm={() => void cleanCovers()}
        onCancel={() => { if (busy === null) setConfirmClean(false); }}
      />
    </div>
  );
}
