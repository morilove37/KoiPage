import { useTranslate } from "@/lib/i18n";
import { useEffect } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { BRAND } from "@/lib/brand";
import { DEVELOPMENT_BUILD, dismissUpdate, installUpdate, scheduleStartupUpdateCheck, useUpdateStore } from "@/lib/updater";

export function UpdateDialog() {
  const t = useTranslate();
  const state = useUpdateStore();
  useEffect(scheduleStartupUpdateCheck, []);
  const busy = state.status === "downloading" || state.status === "installing";
  const progress = state.total && state.total > 0 ? Math.min(100, Math.round(state.downloaded / state.total * 100)) : null;
  return (
    <Dialog
      open={state.dialogOpen}
      onClose={dismissUpdate}
      title={t("update.versionAvailable", { count: state.version ?? "" })}
      description={t("update.currentVersionSaveYourChangesAnd", { count: BRAND.version })}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={dismissUpdate}>{t("update.remindMeLater")}</Button>
        <Button disabled={busy} onClick={() => {
          if (DEVELOPMENT_BUILD) void openUrl(BRAND.releasesUrl).catch(() => {});
          else void installUpdate();
        }}>{DEVELOPMENT_BUILD ? t("update.downloadRelease") : state.status === "installing" ? t("update.installing") : state.status === "downloading" ? t("update.downloading") : t("update.downloadAndInstall")}</Button>
      </>}
    >
      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t("update.releaseNotes")}</h3>
        <p className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{state.notes || t("update.thisReleaseIncludesImprovementsAndBug")}</p>
        {DEVELOPMENT_BUILD ? <p className="text-xs text-muted-foreground">{t("update.developmentBuildsOnlyCheckForUpdates")}</p> : null}
        {busy ? <div role="status" className="space-y-2 text-xs text-muted-foreground">
          <p>{state.status === "installing" ? t("update.installingTheAppWillReopenAutomatically") : t("update.downloadingUpdate", { count: progress === null ? `（${(state.downloaded / 1024 / 1024).toFixed(1)} MB）` : ` ${progress}%` })}</p>
          <progress aria-label={t("update.updateDownloadProgress")} className="h-2 w-full accent-primary" max={100} value={progress ?? undefined} />
        </div> : null}
        {state.error ? <p role="alert" className="text-xs text-destructive">{state.error}</p> : null}
      </div>
    </Dialog>
  );
}
