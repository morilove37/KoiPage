import { formatLocalDate } from "../../lib/date-format.ts";
import { useTranslate, currentTranslate } from "@/lib/i18n";
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Tabs } from '@/components/ui/tabs';
import { saveShare } from '@/features/share/io';
import type { Game } from '@/types/game';
import { buildPlayTimeSummary, formatPlayDuration, movePlayTimePeriod, playTimePeriodWindow } from './play-time';
import type { PlayTimeSeries } from './play-time';
import { usePeriodSessions } from './use-period-sessions';

type Metric = { label: string; value: string };
type PlayedWork = { gameId: number; title: string; duration: string; available: boolean };

const exportLimit = 5;

function renderReview(month: string, metrics: Metric[], works: PlayedWork[]): Promise<Blob> {
  const canvas = document.createElement('canvas');
  const entries = works.slice(0, exportLimit);
  canvas.width = 880;
  canvas.height = 332 + entries.length * 58 + (works.length > exportLimit ? 28 : 0);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(currentTranslate("monthlyReview.couldNotCreateRecapImage"));

  const background = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
  background.addColorStop(0, '#fff9fb');
  background.addColorStop(1, '#eae4fa');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const drawText = (value: string, x: number, y: number, size: number, weight: number, color: string, maxWidth = Infinity) => {
    ctx.font = `${weight} ${size}px "Microsoft YaHei UI", sans-serif`;
    ctx.fillStyle = color;
    if (ctx.measureText(value).width > maxWidth) {
      const chars = Array.from(value);
      while (chars.length && ctx.measureText(`${chars.join('')}…`).width > maxWidth) chars.pop();
      value = `${chars.join('')}…`;
    }
    ctx.fillText(value, x, y);
  };

  drawText(currentTranslate("monthlyReview.koipage"), 44, 56, 20, 600, '#755484');
  drawText(currentTranslate("monthlyReview.playRecap", { count: month }), 44, 116, 40, 700, '#32233d');
  metrics.forEach(({ label, value }, index) => {
    const x = 44 + 268 * index;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(x, 146, 256, 96, 14);
    ctx.fill();
    drawText(label, x + 16, 177, 17, 500, '#755484');
    drawText(value, x + 16, 215, 26, 700, '#32233d', 224);
  });
  drawText(currentTranslate("monthlyReview.mostPlayed"), 44, 291, 24, 700, '#32233d');
  entries.forEach(({ title, duration }, index) => {
    const y = 344 + 58 * index;
    drawText(`${index + 1}`, 44, y, 20, 600, '#755484');
    drawText(title, 84, y, 22, 600, '#32233d', 530);
    ctx.textAlign = 'right';
    drawText(duration, 836, y, 20, 600, '#755484', 190);
    ctx.textAlign = 'left';
  });
  if (works.length > exportLimit) drawText(currentTranslate("monthlyReview.moreGames", { count: works.length - exportLimit }), 44, canvas.height - 27, 17, 500, '#755484');
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error(currentTranslate("monthlyReview.couldNotCreatePNG")));
  }, 'image/png'));
}

interface MonthlyReviewProps {
  now: Date;
  setNow: (date: Date) => void;
  refreshKey: string;
  gamesById: ReadonlyMap<number, Game>;
  currentMonth: PlayTimeSeries;
  currentLoading: boolean;
  currentError: string | null;
  retryCurrent: () => void;
  onClose: () => void;
}

export function MonthlyReview({ now, setNow, refreshKey, gamesById, currentMonth, currentLoading, currentError, retryCurrent, onClose }: MonthlyReviewProps) {
  const t = useTranslate();
  const months = [{ value: 'current', label: t("monthlyReview.thisMonth") }, { value: 'previous', label: t("monthlyReview.lastMonth") }];
  const [month, setMonth] = useState('current');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ error: boolean; text: string } | null>(null);
  const previous = month === 'previous';
  const previousMonth = useMemo(() => movePlayTimePeriod(now, 'month', -1, now), [now]);
  const previousResult = usePeriodSessions(playTimePeriodWindow(previousMonth, 'month'), refreshKey, attempt, setNow, previous);
  const loading = previous ? previousResult.loading : currentLoading;
  const error = previous ? previousResult.error : currentError;
  const result = previous && !loading && !error ? buildPlayTimeSummary(previousResult.sessions, now, previousMonth).month : currentMonth;
  const label = formatLocalDate((previous ? previousMonth : now), { year: 'numeric', month: 'long' });
  const metrics = [
    { label: t("monthlyReview.totalPlaytime"), value: formatPlayDuration(result.totalSeconds) },
    { label: t("monthlyReview.daysPlayed"), value: t("monthlyReview.days", { count: result.activeDays }) },
    { label: t("monthlyReview.gamesPlayed"), value: t("tags.usedCount", { count: result.gameCount }) },
  ];
  const works = result.games.map(({ gameId, seconds }) => {
    const game = gamesById.get(gameId);
    return { gameId, title: game?.title ?? t("monthlyReview.removedGame"), duration: formatPlayDuration(seconds), available: Boolean(game) };
  });

  const exportReview = async () => {
    setSaving(true);
    setSaveStatus(null);
    try {
      const image = await renderReview(label, metrics, works);
      if (await saveShare([image], t("monthlyReview.playRecap", { count: label }))) setSaveStatus({ error: false, text: t("monthlyReview.recapImageSaved") });
    } catch (cause) {
      setSaveStatus({ error: true, text: t("monthlyReview.couldNotSave", { count: String(cause) }) });
    } finally {
      setSaving(false);
    }
  };

  return <Dialog open title={t("monthlyReview.monthlyRecap")} workspaceSize="medium" onClose={() => { if (!saving) onClose(); }} footer={
    <Button size="sm" loading={saving} disabled={loading || Boolean(error) || !works.length} onClick={() => void exportReview()}>{t("monthlyReview.exportPNG")}</Button>
  }>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-lg font-semibold" aria-live="polite">{label}</p>
      <Tabs label={t("monthlyReview.recapMonth")} className="w-40" value={month} items={months} onValueChange={value => {
        if (!saving) { setMonth(value); setSaveStatus(null); }
      }} />
    </div>
    {loading ? <p role="status" className="mt-4 text-sm text-muted-foreground">{t("monthlyReview.loadingPlayHistory")}</p>
      : error ? <div role="alert" className="mt-4 space-y-2 text-sm">
        <p className="text-destructive">{t("monthlyReview.couldNotLoadRecap")}{error}</p>
        <Button size="sm" variant="outline" onClick={previous ? () => setAttempt(value => value + 1) : retryCurrent}>{t("common.retry")}</Button>
      </div> : <>
        <dl key={month} className="motion-safe:animate-fade-in mt-4 grid grid-cols-3 gap-2">
          {metrics.map(metric => <div key={metric.label} className="stat-tile rounded-lg border border-border bg-primary/5 px-3 py-3">
            <dt className="text-xs text-muted-foreground">{metric.label}</dt>
            <dd className="mt-1 break-words text-sm font-semibold tabular-nums text-primary">{metric.value}</dd>
          </div>)}
        </dl>
        {works.length ? <>
          <h3 className="mt-4 text-sm font-semibold">{t("monthlyReview.mostPlayed")}</h3>
          <ol key={month} className="motion-safe:animate-fade-in mt-2 divide-y divide-border">
            {works.map((work, index) => <li key={work.gameId} className="flex min-w-0 items-center gap-2 rounded px-1.5 py-2 text-sm transition-colors hover:bg-accent/50">
              <span className="w-6 shrink-0 text-xs tabular-nums text-muted-foreground">{index + 1}.</span>
              {work.available ? <Link to={`/library/${work.gameId}?tab=history`} title={work.title} className="min-w-0 flex-1 truncate rounded hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{work.title}</Link>
                : <span className="min-w-0 flex-1 truncate">{work.title}</span>}
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{work.duration}</span>
            </li>)}
          </ol>
        </> : <p className="mt-4 text-sm text-muted-foreground">{t("monthlyReview.noCompletedSessionsThisMonth")}</p>}
      </>}
    {saveStatus ? <p role={saveStatus.error ? 'alert' : 'status'} className={`mt-3 text-xs ${saveStatus.error ? 'text-destructive' : 'text-muted-foreground'}`}>{saveStatus.text}</p> : null}
  </Dialog>;
}
