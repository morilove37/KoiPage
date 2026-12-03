import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { mediaError, mediaUrl, openMediaSource } from "./api";
import { canRetryLocalDecode, type GameMedia } from "./model";
import { useSoundtrack } from "./soundtrack-store";

export function MediaPreview({ item, onClose }: { item: GameMedia; onClose: () => void }) {
  const [compatible, setCompatible] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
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
        if (!Hls.isSupported()) throw new Error("当前播放器无法打开这个 Steam 视频。");
        const player = new Hls({ enableWorker: true });
        dispose = () => player.destroy();
        player.on(Hls.Events.ERROR, (_event, data) => {
          if (active && data.fatal) setError("Steam 视频暂时无法播放。");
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
  }, [item, compatible]);

  const openSource = () => void openMediaSource(item).catch((cause) => setError(mediaError(cause)));

  return (
    <div className="space-y-2 rounded-xl border border-border bg-background p-3" aria-label="影音预览">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto min-w-0 text-sm font-medium">{item.title}</p>
        {item.source === "file" && !compatible ? <Button size="sm" variant="ghost" onClick={() => setCompatible(true)}>兼容播放</Button> : null}
        <Button size="sm" variant="ghost" onClick={openSource}>{item.source === "file" ? "用系统播放器打开" : "打开来源 ↗"}</Button>
        <Button size="sm" variant="ghost" onClick={onClose}>关闭播放器</Button>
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
            setError("视频无法播放。");
          }
        }}
      />
      {preparing ? <p role="status" className="text-sm text-muted-foreground">正在转换为播放器兼容格式…</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}

