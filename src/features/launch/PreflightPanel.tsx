import { useTranslate, currentTranslate } from "@/lib/i18n";
/**
 * 启动前体检 — shows every reason a launch might fail before the user commits.
 *
 * The backend `launch_preflight` is read-only and returns findings sorted by
 * severity, so this component is a pure renderer: no checks, no fixes, no
 * navigation. Anything actionable is worded as a `fix` line rather than a
 * button, because jumping to the right tab from inside a dialog would close it
 * mid-thought.
 */

import { useEffect, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { errorMessage } from '@/features/io/io';
import { launchPreflight } from './preflight-api';
import type { PreflightReport } from './preflight-api';

const LEVEL_STYLE = {
  error: 'border-destructive/50 bg-destructive/10',
  warn: 'border-amber-500/50 bg-amber-500/10',
  info: 'border-border bg-muted/40',
} as const;

const LEVEL_LABEL = { error: currentTranslate("preflight.cannotLaunch"), warn: currentTranslate("preflight.needsAttention"), info: currentTranslate("preflight.note") } as const;

export function PreflightPanel({ gameId, open, onReport }: { gameId: number; open: boolean; onReport?: (report: PreflightReport | null) => void }) {
  const t = useTranslate();
  const [report, setReport] = useState<PreflightReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setChecking(true);
    setError(null);
    void launchPreflight(gameId)
      .then(value => { if (alive) { setReport(value); onReport?.(value); } })
      .catch(cause => { if (alive) { setError(errorMessage(cause)); onReport?.(null); } })
      .finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, [open, gameId, onReport]);

  if (error) {
    return <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">{t("preflight.preflightCheckFailed")}{error}
    </div>;
  }

  if (checking && !report) {
    return <p className="text-xs text-muted-foreground">{t("preflight.checkingLaunchEnvironment")}</p>;
  }

  if (!report) return null;

  if (report.ready && report.warnings === 0 && report.items.length === 0) {
    return <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs">
      <span className="font-medium">{t("preflight.ready")}</span>
      <span className="text-muted-foreground">{t("preflight.executableInstallationFolderAndLaunchTools")}</span>
    </div>;
  }

  return <div className="flex flex-col gap-2">
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="font-medium">{t("preflight.preflightCheck")}</span>
      {report.errors > 0 ? <Badge variant="outline" className="border-destructive/60 text-destructive">{report.errors} {t("preflight.issues")}</Badge> : null}
      {report.warnings > 0 ? <Badge variant="secondary">{report.warnings} {t("preflight.warnings")}</Badge> : null}
      {report.ready && report.errors === 0 ? <Badge variant="outline">{t("preflight.readyToLaunch")}</Badge> : null}
      {report.presetName ? <span className="text-muted-foreground">{t("preflight.usingProfile")}{report.presetName}」</span> : null}
    </div>
    <ul className="flex flex-col gap-1.5">
      {report.items.map(item => <li key={item.id} className={`rounded-md border px-3 py-2 text-xs ${LEVEL_STYLE[item.level]}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{item.title}</span>
          <span className="text-muted-foreground">{LEVEL_LABEL[item.level]}</span>
        </div>
        {item.detail ? <p className="mt-0.5 break-all text-muted-foreground">{item.detail}</p> : null}
        {item.fix ? <p className="mt-0.5">{t("preflight.action")}{item.fix}</p> : null}
      </li>)}
    </ul>
  </div>;
}
