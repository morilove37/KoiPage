import { useTranslate } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { useLibraryDataStore } from "@/features/library/data-store";
import { cn } from "@/lib/utils";
import {
  mediaError,
  mediaLyrics,
  mediaProgressClear,
  mediaProgressGet,
  mediaProgressSave,
  mediaUrl,
  openMediaSource,
} from "./api";
import { canRetryLocalDecode, nextTrackIndex, playbackTime } from "./model";
import { activeLine, parseLrc, type LyricLine } from "./lyrics";
import { useSoundtrack } from "./soundtrack-store";

const progressStyles = "h-5 min-w-12 flex-1 cursor-pointer appearance-none rounded-full bg-transparent bg-center bg-no-repeat outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-primary";

/** Below this a saved mark just means "opened it once", so we start over. */
const RESUME_MIN_SECONDS = 5;
/** A mark this close to the end would immediately fire `onEnded` again. */
const RESUME_TAIL_SECONDS = 10;
/** Writes are throttled: `timeupdate` fires ~4×/s and each write is an IPC. */
const SAVE_INTERVAL_MS = 5000;

/** Reads the saved mark, treating "barely started" as "not started". */
async function savedPosition(mediaId: number): Promise<number> {
  try {
    const saved = await mediaProgressGet(mediaId);
    if (!saved || saved.positionSeconds < RESUME_MIN_SECONDS) return 0;
    return saved.positionSeconds;
  } catch {
    // A resume point is a convenience; losing it must never block playback.
    return 0;
  }
}

export default function SoundtrackPlayer() {
  const t = useTranslate();
  const soundtrack = useSoundtrack();
  const track = soundtrack.tracks[soundtrack.index];
  const { request, pauseVersion, playPauseVersion, toggleVersion } = soundtrack;
  /**
   * Which game this track belongs to.
   *
   * The bar is global: it keeps playing while the user browses another title, so
   * "what I'm hearing" has to name its own game or the track title alone reads as
   * belonging to whatever page is open. The selector returns a plain string, so a
   * library refresh that changes unrelated rows does not re-render this bar.
   */
  const trackGameTitle = useLibraryDataStore((state) => {
    const playing = state.games.find((game) => game.id === track?.gameId);
    return playing?.title ?? "";
  });
  /** On the player page, the game being browsed — used to flag a mismatch. */
  const location = useLocation();
  const browsedGameId = useLibraryDataStore((state) => {
    if (location.pathname !== "/player") return null;
    const fromUrl = Number(new URLSearchParams(location.search).get("game"));
    // Same fallback as PlayerPage: no `game` in the URL means the first game.
    return Number.isFinite(fromUrl) && fromUrl > 0 ? fromUrl : state.games[0]?.id ?? null;
  });
  const playingOtherGame = !!track && browsedGameId !== null && browsedGameId !== track.gameId;
  const audioRef = useRef<HTMLAudioElement>(null);
  const lastToggle = useRef(toggleVersion);
  const volumeRef = useRef(0.8);
  const previousVolume = useRef(0.8);
  const loadingRef = useRef(false);
  const [volume, setVolume] = useState(0.8);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState("");
  const [compatibleRequest, setCompatibleRequest] = useState<number | null>(null);
  const [preparing, setPreparing] = useState(false);
  /** Position restored from the database, applied once metadata is known. */
  const resumeAt = useRef(0);
  const lastSave = useRef(0);
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [showLyrics, setShowLyrics] = useState(false);
  const compatible = track?.value.startsWith("cue://") || compatibleRequest === request;

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !track) return;
    let active = true;
    setPosition(0);
    setDuration(0);
    setError("");
    resumeAt.current = 0;
    lastSave.current = 0;
    loadingRef.current = true;
    setPreparing(compatible);
    audio.volume = volumeRef.current;
    void mediaUrl(track, compatible).then(async (url) => {
      if (!active) return;
      audio.src = url;
      // Ask for the saved mark before playing: seeking after `play()` starts
      // would be audible, and on a 40-minute OST track that matters.
      resumeAt.current = await savedPosition(track.id);
      if (useSoundtrack.getState().pauseVersion === playPauseVersion) {
        await audio.play();
      }
    }).catch((cause: unknown) => {
      if (!active || (cause instanceof DOMException && ["AbortError", "NotAllowedError"].includes(cause.name))) return;
      if (!compatible && cause instanceof DOMException && cause.name === "NotSupportedError") {
        setCompatibleRequest(request);
        return;
      }
      setError(mediaError(cause));
    }).finally(() => {
      if (active) {
        loadingRef.current = false;
        setPreparing(false);
      }
    });
    return () => {
      active = false;
      loadingRef.current = false;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    };
  }, [track, request, playPauseVersion, compatible]);

  useEffect(() => { audioRef.current?.pause(); }, [pauseVersion]);

  /**
   * Lyrics are fetched lazily, on first expand.
   *
   * Every track would otherwise cost an IPC + a file read just to discover
   * that most OST folders have no `.lrc` beside them at all.
   */
  useEffect(() => {
    if (!showLyrics || !track || track.source !== "file") {
      setLyrics([]);
      return;
    }
    let active = true;
    void mediaLyrics(track).then((text) => {
      if (active) setLyrics(text ? parseLrc(text) : []);
    }).catch(() => {
      if (active) setLyrics([]);
    });
    return () => { active = false; };
  }, [showLyrics, track]);

  /**
   * Persist the playback mark.
   *
   * A timer beats hooking `timeupdate`: that event fires ~4×/s, and every
   * write is an IPC round-trip into SQLite. Pausing also writes immediately,
   * so closing the player mid-track still lands on the exact second.
   */
  useEffect(() => {
    if (!track) return;
    const mediaId = track.id;
    const save = (force: boolean) => {
      const audio = audioRef.current;
      if (!audio || !audio.getAttribute("src") || audio.error) return;
      const at = audio.currentTime;
      if (!Number.isFinite(at) || at < RESUME_MIN_SECONDS) return;
      const now = Date.now();
      if (!force && now - lastSave.current < SAVE_INTERVAL_MS) return;
      lastSave.current = now;
      const total = Number.isFinite(audio.duration) ? audio.duration : null;
      void mediaProgressSave(mediaId, at, total).catch(() => undefined);
    };
    const timer = window.setInterval(() => save(false), SAVE_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
      save(true);
    };
  }, [track]);

  useEffect(() => {
    if (lastToggle.current === toggleVersion) return;
    lastToggle.current = toggleVersion;
    const audio = audioRef.current;
    if (!audio || loadingRef.current) return;
    if (!audio.getAttribute("src") || audio.error) {
      const current = useSoundtrack.getState();
      current.play(current.tracks, current.index);
      return;
    }
    if (!audio.paused) {
      audio.pause();
    } else {
      void audio.play().catch((cause) => {
        if (!(cause instanceof DOMException && cause.name === "AbortError")) setError(mediaError(cause));
      });
    }
  }, [toggleVersion]);

  function setAudioVolume(value: number) {
    setVolume(value);
    volumeRef.current = value;
    if (value > 0) previousVolume.current = value;
    if (audioRef.current) audioRef.current.volume = value;
  }

  if (!track) return null;
  const percentage = duration ? Math.min(100, (position / duration) * 100) : 0;
  const playLabel = soundtrack.playing ? t("player.pause") : t("player.play");
  const canStep = (direction: -1 | 1) => nextTrackIndex(soundtrack.index, soundtrack.tracks.length, direction, soundtrack.loop) !== null;
  const currentLine = activeLine(lyrics, position);
  const lyricsAvailable = track.source === "file";

  return (
    <section aria-label={t("app.soundtrackPlayer")} className="shrink-0 space-y-1.5 border-t border-border bg-card px-3 pb-2 pt-2 sm:px-5">
      <audio
        ref={audioRef}
        preload="metadata"
        aria-hidden="true"
        onPlay={() => { setError(""); soundtrack.setPlaying(true); soundtrack.stopVideo(); }}
        onPause={() => soundtrack.setPlaying(false)}
        onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
        onLoadedMetadata={(event) => {
          const audio = event.currentTarget;
          const target = resumeAt.current;
          resumeAt.current = 0;
          if (target <= 0) return;
          // Drop the mark if it would land in the last few seconds: resuming
          // there just replays the outro and immediately advances the track.
          const end = Number.isFinite(audio.duration) ? audio.duration : 0;
          if (end > 0 && target >= end - RESUME_TAIL_SECONDS) return;
          audio.currentTime = target;
          setPosition(target);
        }}
        onDurationChange={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
        onEnded={() => {
          soundtrack.setPlaying(false);
          if (track) void mediaProgressClear(track.id).catch(() => undefined);
          soundtrack.step(1);
        }}
        onError={(event) => {
          const audio = event.currentTarget;
          if (!audio.getAttribute("src")) return;
          soundtrack.setPlaying(false);
          if (!compatible && canRetryLocalDecode(audio.error?.code)) setCompatibleRequest(request);
          else setError(t("soundtrackPlayer.cannotPlayAudio"));
        }}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div className="mr-auto min-w-24 flex-1">
          <Link to={"/player?game=" + track.gameId + "&kind=ost"} className="block truncate text-sm font-medium hover:underline" title={track.title}>{track.title}</Link>
          {/* The bar outlives the page: name the game *and* the album so a track
              from another title is never mistaken for the one on screen. */}
          <p className="truncate text-xs text-muted-foreground" data-playing-game={track.gameId} title={[trackGameTitle, track.album].filter(Boolean).join(" · ")}>
            {[trackGameTitle, track.album].filter(Boolean).join(" · ") || t("gameMedia.gameSoundtrack")}
            {playingOtherGame ? <span className="text-primary"> {t("soundtrackPlayer.playingADifferentGame")}</span> : null}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" disabled={!canStep(-1)} onClick={() => soundtrack.step(-1)}>
            <GeometryIcon name="skip-prev" className="size-4" />{t("player.previous")} </Button>
          <Button size="icon" aria-label={playLabel} title={playLabel} disabled={preparing} onClick={soundtrack.togglePlayback}>
            <GeometryIcon name={soundtrack.playing ? "pause" : "play"} />
          </Button>
          <Button size="sm" variant="ghost" disabled={!canStep(1)} onClick={() => soundtrack.step(1)}>
            <GeometryIcon name="skip-next" className="size-4" />{t("player.next")} </Button>
          <Button size="sm" variant={soundtrack.loop ? "secondary" : "ghost"} aria-pressed={soundtrack.loop} onClick={soundtrack.toggleLoop}>
            <GeometryIcon name="repeat" className="size-4" />{t("player.repeat")} </Button>
          {lyricsAvailable ? (
            <Button
              size="sm"
              variant={showLyrics ? "secondary" : "ghost"}
              aria-pressed={showLyrics}
              aria-expanded={showLyrics}
              onClick={() => setShowLyrics((current) => !current)}
            >{t("player.lyrics")} </Button>
          ) : null}
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Button size="icon" variant="ghost" aria-label={volume ? t("soundtrackPlayer.mute") : t("soundtrackPlayer.unmute")} onClick={() => setAudioVolume(volume ? 0 : previousVolume.current)}>
            <GeometryIcon name="volume" className={volume ? "size-4" : "size-4 opacity-45"} />
          </Button>
          <input type="range" min={0} max={1} step={0.01} value={volume} aria-label={t("player.volume")} className="w-14 cursor-pointer accent-primary sm:w-20" onChange={(event) => setAudioVolume(Number(event.target.value))} />
          <Button size="icon" variant="ghost" onClick={soundtrack.close} aria-label={t("soundtrackPlayer.closeSoundtrackPlayer")} title={t("mediaPreview.closePlayer")}><GeometryIcon name="close" className="size-4" /></Button>
        </div>
      </div>
      <div className="flex items-center gap-2 text-[11px] tabular-nums text-muted-foreground">
        <span>{playbackTime(position)}</span>
        <input
          type="range"
          min={0}
          max={duration || 1}
          step={0.1}
          value={Math.min(position, duration)}
          disabled={!duration}
          aria-label={t("soundtrackPlayer.playbackPosition")}
          aria-valuetext={playbackTime(position) + " / " + playbackTime(duration)}
          className={progressStyles}
          style={{
            backgroundImage: "linear-gradient(to right, hsl(var(--primary)) " + percentage + "%, hsl(var(--muted)) " + percentage + "%)",
            backgroundSize: "100% 6px",
          }}
          onChange={(event) => {
            if (!audioRef.current || !duration) return;
            const next = Number(event.target.value);
            audioRef.current.currentTime = next;
            setPosition(next);
          }}
        />
        <span>{playbackTime(duration)}</span>
      </div>
      {showLyrics && lyricsAvailable ? (
        lyrics.length > 0 ? (
          // `max-h` + scroll keeps the bar from pushing the page around when
          // a full sheet is loaded; `scroll-mt` leaves room for the highlight.
          <ol className="max-h-32 overflow-y-auto rounded border border-border/60 bg-background/40 px-2 py-1 text-xs leading-5">
            {lyrics.map((line, index) => (
              <li
                key={line.at + "-" + index}
                className={cn(
                  "truncate transition-colors",
                  index === currentLine ? "font-medium text-primary" : "text-muted-foreground",
                )}
              >
                <button
                  type="button"
                  className="w-full truncate text-left hover:underline"
                  title={t("soundtrackPlayer.jumpToThisLine")}
                  onClick={() => {
                    const audio = audioRef.current;
                    if (!audio) return;
                    audio.currentTime = line.at;
                    setPosition(line.at);
                  }}
                >
                  {line.text || "♪"}
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-xs text-muted-foreground">{t("soundtrackPlayer.noLyricsYetPutAnLrc")}</p>
        )
      ) : null}
      {preparing ? <p role="status" className="text-xs text-muted-foreground">{t("mediaPreview.convertingToACompatibleFormat")}</p> : null}
      {error ? <p role="status" className="text-xs text-destructive">{error}
        {" "}{!compatible ? <button className="mr-2 text-primary underline" type="button" onClick={() => setCompatibleRequest(request)}>{t("mediaPreview.compatibilityMode")}</button> : null}
        <button className="text-primary underline" type="button" onClick={() => void openMediaSource(track).catch((cause) => setError(mediaError(cause)))}>{t("mediaPreview.openInSystemPlayer")}</button>
      </p> : null}
    </section>
  );
}

