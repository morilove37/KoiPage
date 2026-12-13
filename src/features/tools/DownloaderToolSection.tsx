import { useTranslate, currentTranslate } from "@/lib/i18n";
import { useEffect, useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface Progress {
  id: string;
  downloaded: number;
  total: number;
  speedBytesPerSec?: number;
}

const ARCHIVE_EXTENSION_RE = /\.(zip|rar|7z|001|z01|r00)$/i;

export interface DownloaderToolSectionProps {
  onImportDownloaded?: (filePath: string) => void;
}

function formatBytes(value: number) {
  if (!value) return currentTranslate("downloaderTool.unknownSize");
  const units = ["B", "KB", "MB", "GB", "TB"];
  let amount = value;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit++;
  }
  return `${amount.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatSpeed(bytesPerSec: number | undefined): string {
  if (!bytesPerSec || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function DownloaderToolSection({ onImportDownloaded }: DownloaderToolSectionProps) {
  const t = useTranslate();
  const urlId = useId();
  const [url, setUrl] = useState("");
  const [connections, setConnections] = useState(8);
  const [destination, setDestination] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [completedPath, setCompletedPath] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen<Progress>("download-progress", (event) => {
      if (alive && event.payload.id === "tools-download") {
        setProgress(event.payload);
      }
    }).then((stop) => {
      if (alive) unlisten = stop;
      else stop();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  async function choosePath() {
    const picked = await save({
      title: t("downloaderTool.chooseDownloadDestination"),
      defaultPath: url.split(/[/?#]/).filter(Boolean).pop() || "download.bin",
    });
    if (picked) setDestination(picked);
  }

  async function startDownload() {
    if (!url.trim() || !destination) return;
    setBusy(true);
    setCancelling(false);
    setCancelled(false);
    setCompletedPath(null);
    setError("");
    setProgress({ id: "tools-download", downloaded: 0, total: 0, speedBytesPerSec: 0 });
    try {
      const savedPath = await invoke<string>("download_file", {
        url: url.trim(),
        destination,
        connections,
        downloadId: "tools-download",
      });
      setCompletedPath(savedPath || destination);
      setProgress((current) =>
        current
          ? {
              ...current,
              downloaded: current.total || current.downloaded,
              speedBytesPerSec: 0,
            }
          : current,
      );
    } catch (reason) {
      const message = String(reason);
      if (message.includes(t("downloaderTool.downloadCanceled"))) {
        setCancelled(true);
        setProgress(null);
      } else {
        setError(message);
      }
    } finally {
      setBusy(false);
      setCancelling(false);
    }
  }

  async function cancelDownload() {
    if (!busy || cancelling) return;
    setCancelling(true);
    try {
      await invoke<boolean>("download_cancel", { downloadId: "tools-download" });
    } catch {
      // If the task just finished on its own, finally() in startDownload cleans up state.
    }
  }

  const percentage = progress?.total
    ? Math.min(100, Math.floor((progress.downloaded / progress.total) * 100))
    : null;
  const speedText = busy ? formatSpeed(progress?.speedBytesPerSec) : "";
  const isArchive = completedPath ? ARCHIVE_EXTENSION_RE.test(completedPath) : false;

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor={urlId} className="mb-1.5 block text-sm font-medium">{t("downloaderTool.downloadURL")}</label>
        <Input
          id={urlId}
          type="url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://example.com/game.zip"
          disabled={busy}
        />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1">
          <label className="mb-1.5 block text-sm font-medium">{t("downloaderTool.saveFile")}</label>
          <div className="flex gap-2">
            <Input
              value={destination}
              onChange={(event) => setDestination(event.target.value)}
              placeholder={t("downloaderTool.chooseSavePath")}
              disabled={busy}
            />
            <Button type="button" variant="outline" onClick={() => void choosePath()} disabled={busy}>{t("downloaderTool.browse")} </Button>
          </div>
        </div>
        <label className="text-sm">{t("downloaderTool.connections")} <select
            aria-label={t("downloaderTool.downloadConnections")}
            value={connections}
            onChange={(event) => setConnections(Number(event.target.value))}
            disabled={busy}
            className="ml-2 h-9 rounded-lg border border-border bg-background px-2"
          >
            {[2, 4, 8, 12, 16].map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        </label>
        {busy ? (
          <Button type="button" variant="outline" onClick={() => void cancelDownload()} disabled={cancelling}>
            {cancelling ? t("downloaderTool.canceling") : t("downloaderTool.cancelDownload")}
          </Button>
        ) : (
          <Button onClick={() => void startDownload()} disabled={!url.trim() || !destination}>{t("downloaderTool.startDownload")} </Button>
        )}
      </div>
      {progress ? (
        <div aria-live="polite" className="space-y-1.5">
          <div className="flex justify-between gap-3 text-xs text-muted-foreground">
            <span>
              {busy ? t("downloaderTool.downloading") : error ? t("downloaderTool.downloadFailed") : t("downloaderTool.downloadComplete")} · {formatBytes(progress.downloaded)} / {formatBytes(progress.total)}
              {speedText ? ` · ${speedText}` : ""}
            </span>
            <span>{percentage === null ? "" : `${percentage}%`}</span>
          </div>
          <progress aria-label={t("downloaderTool.downloadProgress")} className="h-2 w-full accent-primary" max={100} value={percentage ?? undefined} />
        </div>
      ) : null}
      {cancelled ? (
        <p role="status" className="text-xs text-muted-foreground">{t("downloaderTool.downloadCanceledIncompleteFilesRemoved")}</p>
      ) : null}
      {completedPath && !busy && !error && !cancelled ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
          <span className="min-w-0 flex-1 truncate text-muted-foreground" title={completedPath}>{t("downloaderTool.savedTo")} {completedPath}
          </span>
          {onImportDownloaded ? (
            <Button type="button" size="sm" variant="outline" onClick={() => onImportDownloaded(completedPath)}>
              {isArchive ? t("downloaderTool.extractScanAndImport") : t("downloaderTool.scanAndImport")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
