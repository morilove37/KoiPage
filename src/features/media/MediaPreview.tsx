import { useTranslate, currentTranslate } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { mediaError, mediaUrl, openMediaSource } from "./api";
import { canRetryLocalDecode, type GameMedia } from "./model";
import { hlsRecoveryAction } from "./hls-recovery";
import { useSoundtrack } from "./soundtrack-store";

export function MediaPreview({ item, onClose }: { item: GameMedia; onClose: () => void }) {
  const t = useTranslate();
  const [compatible, setCompatible] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  /** Bumped by the retry button to re-run the source setup effect. */
  const [attempt, setAttempt] = useState(0);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    let active = true;
    let dispose: (() => void) | undefined;
    setError("");
    setPreparing(compatible);
    void mediaUrl(item, compatible).then(async (url) => {
      if (!active) return;
      if (item.source === "steam" && new URL(url).pathname.endsWith(".m3u8") && !element.canPlayType("application/vnd.apple.mpegurl")) {
        const { default: Hls } = await import("hls.js");
        if (!active) return;
        if (!Hls.isSupported()) throw new Error(currentTranslate("mediaPreview.thisPlayerCannotOpenTheSteam"));
        const player = new Hls({ enableWorker: true });
        dispose = () => player.destroy();
        // Bounded self-recovery: a single transient network or media glitch
        // should not end playback, but a persistent failure must surface the
        // error (and the retry button) instead of looping forever.
        let recoveries = { network: 0, media: 0 };
        player.on(Hls.Events.ERROR, (_event, data) => {
          if (!active || !data.fatal) return;
          const action = hlsRecoveryAction(data.type, recoveries);
          if (action === "startLoad") {
            recoveries = { ...recoveries, network: recoveries.network + 1 };
            player.startLoad();
            return;
          }
          if (action === "recoverMedia") {
            recoveries = { ...recoveries, media: recoveries.media + 1 };
            player.recoverMediaError();
            return;
          }
          setError(currentTranslate("mediaPreview.steamVideoTemporarilyUnavailable"));
        });
        player.loadSource(url);
        player.attachMedia(element);
      } else {
        element.src = url;
      }
    }).catch((cause: unknown) => { if (active) setError(mediaError(cause)); })
      .finally(() => { if (active) setPreparing(false); });
    return () => {
      active = false;
      dispose?.();
      element.pause();
      element.removeAttribute("src");
      element.load();
    };
  }, [item, compatible, attempt]);

  const openSource = () => void openMediaSource(item).catch((cause) => setError(mediaError(cause)));

  return (
    <div className="space-y-2 rounded-xl border border-border bg-background p-3" aria-label={t("mediaPreview.mediaPreview")}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto min-w-0 text-sm font-medium">{item.title}</p>
        {item.source === "file" && !compatible ? <Button size="sm" variant="ghost" onClick={() => setCompatible(true)}>{t("mediaPreview.compatibilityMode")}</Button> : null}
        <Button size="sm" variant="ghost" onClick={openSource}>{item.source === "file" ? t("mediaPreview.openInSystemPlayer") : t("mediaPreview.openSource")}</Button>
        <Button size="sm" variant="ghost" onClick={onClose}>{t("mediaPreview.closePlayer")}</Button>
      </div>
      <video
        ref={video}
        controls
        autoPlay
        preload="metadata"
        aria-label={item.title}
        className="aspect-video max-h-[50vh] w-full rounded-lg bg-black"
        onPlay={() => useSoundtrack.getState().pause()}
        onError={(event) => {
          const element = event.currentTarget;
          if (!element.getAttribute("src")) return;
          if (item.source === "file" && !compatible && canRetryLocalDecode(element.error?.code)) {
            setCompatible(true);
          } else {
            setError(t("mediaPreview.cannotPlayVideo"));
          }
        }}
      />
      {preparing ? <p role="status" className="text-sm text-muted-foreground">{t("mediaPreview.convertingToACompatibleFormat")}</p> : null}
      {error ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          {error}
          <Button size="sm" variant="ghost" onClick={() => { setError(""); setAttempt((value) => value + 1); }}>{t("common.retry")}</Button>
        </p>
      ) : null}
    </div>
  );
}
