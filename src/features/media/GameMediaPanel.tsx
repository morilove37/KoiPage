import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CoverImage } from "@/components/ui/cover-image";
import { Dialog } from "@/components/ui/dialog";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useLibraryDataStore } from "@/features/library/data-store";
import type { Game } from "@/types/game";
import {
  addPvLink, importMedia, mediaError, mediaList, notifyMediaListChanged, onMediaListChanged, openMediaSource, relinkMedia,
  removeMedia, saveCandidate, scanLocalMedia, searchMedia,
} from "./api";
import { MediaPreview } from "./MediaPreview";
import type { GameMedia, MediaKind, OnlineCandidate } from "./model";
import { playAreaActionLabel, playAreaMode } from "./player-state";
import { useSoundtrack } from "./soundtrack-store";

const sourceName = {
  file: "本地文件",
  steam: "Steam 官方预告",
  direct: "视频直链",
  link: "网页链接",
};

function nativeAudio(item: GameMedia) {
  return item.kind === "ost" && item.source === "file";
}

function candidateItem(candidate: OnlineCandidate, gameId: number): GameMedia {
  return {
    id: -1, gameId, kind: "pv", album: null, source: "steam",
    title: candidate.title, value: candidate.value, webUrl: candidate.webUrl,
  };
}

type PlayerView = { kind: MediaKind; selectKind: (kind: MediaKind) => void };

export function GameMediaPanel({ game, player }: { game: Pick<Game, "id" | "title" | "originalTitle" | "coverPath" | "vndbId">; player?: PlayerView }) {
  const [items, setItems] = useState<GameMedia[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadRevision, setLoadRevision] = useState(0);
  const playerKind = player?.kind;
  const vndbId = game.vndbId?.trim();
  const [results, setResults] = useState<OnlineCandidate[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** A failed *read* is its own state: the play area must not offer "add media"
   *  as if the list were merely empty, and an action error must not blank it. */
  const [listError, setListError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<GameMedia | null>(null);
  const [linkDraft, setLinkDraft] = useState<{ url: string; title: string } | null>(null);
  const previewArea = useRef<HTMLDivElement>(null);
  const previewVersion = useSoundtrack((state) => state.videoVersion);
  const activeTrack = useSoundtrack((state) => player ? state.tracks[state.index] : undefined);
  const activelyPlaying = useSoundtrack((state) => !!player && state.playing);
  const searchId = useRef(0);

  useEffect(() => onMediaListChanged(game.id, () => setLoadRevision((value) => value + 1)), [game.id]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setListError("");
    void mediaList(game.id)
      .then((rows) => { if (active) setItems(rows); })
      .catch((cause) => { if (active) setListError(mediaError(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [game.id, loadRevision]);

  useEffect(() => { setPreview(null); }, [previewVersion, playerKind]);

  useEffect(() => {
    searchId.current += 1;
    setResults(null);
    setSearchError("");
    setSearching(false);
  }, [vndbId]);

  const pv = items.filter((item) => item.kind === "pv");
  const albums = new Map<string | null, GameMedia[]>();
  for (const item of items) {
    if (item.kind !== "ost") continue;
    const album = albums.get(item.album);
    if (album) album.push(item);
    else albums.set(item.album, [item]);
  }

  async function update(operation: () => Promise<string | null>) {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const message = await operation();
      if (message === null) return;
      notifyMediaListChanged(game.id);
      setNotice(message);
    } catch (cause) {
      setError(mediaError(cause));
    } finally {
      setBusy(false);
    }
  }

  function importFiles(section: MediaKind, directory = false) {
    void update(async () => {
      const added = await importMedia(game.id, section, directory);
      if (added === null) return null;
      return added ? "已添加 " + added + " 项" : "所选文件已经添加。";
    });
  }

  function savePvLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!linkDraft?.url.trim()) return;
    void update(async () => {
      const added = await addPvLink(game.id, linkDraft.url, linkDraft.title);
      setLinkDraft(null);
      return added ? "已添加 PV 链接。" : "这个 PV 链接已经添加。";
    });
  }

  function scanGameFolder() {
    void update(async () => {
      const { pv, ost, found, limited, skipped } = await scanLocalMedia(game.id);
      let message = limited || skipped ? "已扫描的部分未找到影音文件。" : "游戏目录中未找到支持导入的影音文件。";
      if (pv || ost) message = "已添加 " + pv + " 条视频和 " + ost + " 首曲目。";
      else if (found) message = "找到的影音文件已经添加。";
      if (limited) message += " 目录较大，可手动添加其余文件。";
      if (skipped) message += " 部分文件或目录无法读取。";
      return message;
    });
  }

  function play(item: GameMedia, album: GameMedia[] = [item]) {
    setError("");
    if (item.source === "link") {
      void openMediaSource(item).catch((cause) => setError(mediaError(cause)));
      return;
    }
    if (nativeAudio(item)) {
      setPreview(null);
      const tracks = album.filter(nativeAudio);
      useSoundtrack.getState().play(tracks, tracks.indexOf(item));
      return;
    }
    setPreview(item);
    requestAnimationFrame(() => previewArea.current?.scrollIntoView({ block: "nearest" }));
  }

  async function search() {
    if (!vndbId || searching) return;
    const id = ++searchId.current;
    setSearching(true);
    setResults(null);
    setSearchError("");
    try {
      const result = await searchMedia(game.id);
      if (searchId.current === id) setResults(result);
    } catch (cause) {
      if (searchId.current === id) setSearchError(mediaError(cause));
    } finally {
      if (searchId.current === id) setSearching(false);
    }
  }

  function row(item: GameMedia, album?: GameMedia[]) {
    const current = item.id === activeTrack?.id || item.id === preview?.id;
    const playingThis = item.id === activeTrack?.id && activelyPlaying;
    return (
      <li key={item.id} className={"flex flex-wrap items-center gap-1 rounded-md border px-2 py-1.5 " + (current ? "border-primary/40 bg-primary/5" : "border-border")}>
        <div className="mr-auto min-w-32 flex-1">
          <p className="break-words text-sm font-medium">{item.title}</p>
          <p className="text-xs text-muted-foreground">{sourceName[item.source]}</p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => {
          if (player && nativeAudio(item) && item.id === activeTrack?.id) useSoundtrack.getState().togglePlayback();
          else play(item, album);
        }}>
          {player && item.source !== "link" ? <GeometryIcon className="size-4" name={playingThis ? "pause" : "play"} /> : null}
          {item.source === "link" ? "打开链接 ↗" : playingThis ? "暂停" : "播放"}
        </Button>
        {item.source === "file" ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void update(async () => {
            const changed = await relinkMedia(item);
            if (!changed) return null;
            useSoundtrack.getState().remove(item.id);
            setPreview((current) => current?.id === item.id ? null : current);
            return "已更新文件位置。";
          })}>重新定位</Button>
        ) : item.webUrl && item.source !== "link" ? (
          <Button size="sm" variant="ghost" onClick={() => void openMediaSource(item).catch((cause) => setError(mediaError(cause)))}>来源 ↗</Button>
        ) : null}
        <Button size="sm" variant="ghost" disabled={busy} aria-label={"移除 " + item.title} onClick={() => void update(async () => {
          await removeMedia(item);
          useSoundtrack.getState().remove(item.id);
          setPreview((current) => current?.id === item.id ? null : current);
          return "已移除影音关联。";
        })}>移除</Button>
      </li>
    );
  }

  const selectedSoundtrack = player?.kind === "ost" && activeTrack?.gameId === game.id ? activeTrack : undefined;
  const primaryMedia = player?.kind === "pv"
    ? pv.find((item) => item.source !== "link") ?? pv[0]
    : items.find(nativeAudio);

  /**
   * The bottom bar plays one global queue, so the soundtrack of a *different*
   * game can be running while this panel is on screen. Naming it here keeps
   * "what am I looking at" and "what am I hearing" from blurring together.
   */
  const playingElsewhere = activeTrack && activeTrack.gameId !== game.id ? activeTrack : undefined;
  const playingElsewhereTitle = useLibraryDataStore((state) => {
    if (!activeTrack || activeTrack.gameId === game.id) return "";
    return state.games.find((row) => row.id === activeTrack.gameId)?.title ?? "";
  });

  /**
   * The play area's current state. Kept in `player-state.ts` so
   * the precedence (loading → error → empty → external → local) is testable
   * without rendering.
   */
  const mode = playAreaMode({
    loading,
    failed: !!listError,
    kind: player?.kind ?? "pv",
    pvTotal: pv.length,
    pvPlayable: pv.filter((item) => item.source !== "link").length,
    ostTotal: items.filter((item) => item.kind === "ost").length,
    ostPlayable: items.filter(nativeAudio).length,
  });
  const primaryLabel = playAreaActionLabel(mode, player?.kind ?? "pv", {
    soundtrackActive: !!selectedSoundtrack,
    playing: activelyPlaying,
  });
  const showMediaList = !player || mode === "local" || mode === "external";

  function retryMediaList() {
    setLoading(true);
    setListError("");
    setLoadRevision((value) => value + 1);
  }

  function playPrimary() {
    if (selectedSoundtrack) {
      useSoundtrack.getState().togglePlayback();
    } else if (primaryMedia) {
      play(primaryMedia, primaryMedia.kind === "ost" ? albums.get(primaryMedia.album) : undefined);
    }
  }

  /** Cover + title + one primary action, one shape per state. */
  function playArea() {
    if (mode === "loading") {
      return (
        <section aria-label="播放区域" aria-busy="true" className="flex min-h-44 flex-wrap items-center gap-5 rounded-xl border border-border bg-card p-5 sm:p-6">
          <Skeleton variant="shimmer" className="h-24 w-20 shrink-0 rounded-lg sm:h-36 sm:w-28" />
          <div className="min-w-0 flex-[1_1_10rem] space-y-2">
            <Skeleton variant="shimmer" className="h-5 w-2/3" />
            <Skeleton variant="shimmer" className="h-3.5 w-1/3" />
            <Skeleton variant="shimmer" className="mt-3 h-8 w-28 rounded-xl" />
          </div>
          <p role="status" className="sr-only">正在读取影音…</p>
        </section>
      );
    }

    /* A failed read is not "no media": offering to add files here would bury the
       real problem, so the play area states it and offers a retry. */
    if (mode === "error") {
      return (
        <section aria-label="播放区域" className="flex min-h-44 flex-wrap items-center gap-5 rounded-xl border border-border bg-card p-5 sm:p-6">
          <div className="h-24 w-20 shrink-0 overflow-hidden rounded-lg border border-border/70 bg-background sm:h-36 sm:w-28">
            {game.coverPath ? (
              <CoverImage gameId={game.id} path={game.coverPath} alt="" thumbnail className="h-full w-full object-cover opacity-60" />
            ) : (
              <div className="flex h-full items-center justify-center bg-gradient-to-br from-primary/20 to-background text-muted-foreground">
                <GeometryIcon name="music" className="size-10" />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-[1_1_10rem]">
            <h2 className="break-words text-lg font-semibold">{game.title}</h2>
            <p role="alert" className="mt-1 break-words text-sm text-destructive">{listError}</p>
            <Button className="mt-3" size="sm" variant="outline" onClick={retryMediaList}>重试读取</Button>
          </div>
        </section>
      );
    }

    return (
      <section aria-label="播放区域" data-play-mode={mode} className="flex min-h-44 flex-wrap items-center gap-5 overflow-hidden rounded-xl border border-border bg-gradient-to-br from-primary/15 via-card to-card p-5 sm:p-6">
        <div className="h-24 w-20 shrink-0 overflow-hidden rounded-lg border border-border/70 bg-background shadow-sm sm:h-36 sm:w-28">
          {game.coverPath ? (
            <CoverImage gameId={game.id} path={game.coverPath} alt="" thumbnail className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full items-center justify-center bg-gradient-to-br from-primary/20 to-background text-primary">
              <GeometryIcon name={player?.kind === "pv" ? "play" : "music"} className="size-10" />
            </div>
          )}
        </div>
        <div className="min-w-0 flex-[1_1_10rem]">
          {/* The bar above already names the game; this line only has to say what
              state the play area is in. */}
          <p className="text-xs text-muted-foreground">
            {mode === "empty"
              ? (player?.kind === "ost" ? "原声带 · 暂无素材" : "PV · 暂无素材")
              : player?.kind === "ost"
                ? selectedSoundtrack ? "原声带 · " + (activelyPlaying ? "正在播放" : "已暂停") : mode === "local" ? "原声带 · 可播放" : "原声带 · 无本地曲目"
                : mode === "local" ? "PV · 可播放" : "PV · 仅网页链接"}
          </p>
          <h2 className="break-words text-xl font-semibold">{selectedSoundtrack?.title || game.title}</h2>
          {selectedSoundtrack
            ? <p className="mt-0.5 truncate text-sm text-muted-foreground">{selectedSoundtrack.album || game.title}</p>
            : game.originalTitle && game.originalTitle !== game.title ? <p className="mt-0.5 truncate text-sm text-muted-foreground">{game.originalTitle}</p> : null}

          {mode === "empty" ? (
            /* No media at all: the way to get some *is* the main action. */
            <>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button size="sm" disabled={busy} onClick={scanGameFolder}>
                  <GeometryIcon name="folder" className="size-4" />扫描游戏目录
                </Button>
                {player?.kind === "ost" ? (
                  <>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => importFiles("ost")}>添加曲目</Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => importFiles("ost", true)}>导入目录</Button>
                  </>
                ) : (
                  <>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => importFiles("pv")}>添加视频</Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => { setError(""); setLinkDraft({ url: "", title: "" }); }}>添加 PV 链接</Button>
                  </>
                )}
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {player?.kind === "ost"
                  ? "扫描游戏目录可自动找到配乐，也可以手动添加曲目。"
                  : "扫描游戏目录可自动找到视频，也可以添加本地视频或粘贴 PV 链接。"}
              </p>
            </>
          ) : (
            <>
              {primaryLabel ? (
                <Button className="mt-3" size="sm" onClick={playPrimary}>
                  {mode === "local" ? <GeometryIcon name={selectedSoundtrack && activelyPlaying ? "pause" : "play"} className="size-4" /> : null}
                  {primaryLabel}
                </Button>
              ) : null}
              {mode === "external" && !selectedSoundtrack ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  {player?.kind === "ost"
                    ? "没有可在应用内播放的本地曲目，可以添加本地文件或导入目录。"
                    : "这部作品只有网页链接，点开会用浏览器播放；添加本地视频即可在应用内播放。"}
                </p>
              ) : null}
              {selectedSoundtrack ? (
                <p className="mt-2 text-xs text-muted-foreground">{activelyPlaying ? "正在播放" : "已暂停"} · {selectedSoundtrack.album || "游戏原声带"}</p>
              ) : null}
            </>
          )}

          {playingElsewhere ? (
            <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" data-playing-elsewhere="true">
              <GeometryIcon name="music" className="size-3.5" />
              <span className="min-w-0 truncate">
                {activelyPlaying ? "正在播放" : "已暂停"}
                {playingElsewhereTitle ? "《" + playingElsewhereTitle + "》" : "另一部作品"}的原声带
              </span>
              <Link
                to={"/player?game=" + playingElsewhere.gameId + "&kind=ost"}
                className="text-primary hover:underline"
              >切到那部作品 →</Link>
            </p>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-3" data-game-media={game.id}>
      {/* Which game this panel is showing. On the player page the sidebar is the
          only other hint, and on narrow windows it is collapsed. */}
      {player ? <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="mr-auto min-w-0 text-sm" data-browse-game={game.id}>
          <span className="text-muted-foreground">正在浏览 </span>
          <span className="font-medium [overflow-wrap:anywhere]">{game.title}</span>
          <span className="text-muted-foreground"> · {player.kind === "ost" ? "原声带" : "PV"}</span>
        </p>
        <div role="group" aria-label="播放器类型" className="flex gap-1 rounded-lg border border-border bg-card p-1">
          <Button size="sm" variant={player.kind === "pv" ? "secondary" : "ghost"} aria-pressed={player.kind === "pv"} onClick={() => player.selectKind("pv")}>
            <GeometryIcon name="play" className="size-4" />PV
          </Button>
          <Button size="sm" variant={player.kind === "ost" ? "secondary" : "ghost"} aria-pressed={player.kind === "ost"} onClick={() => player.selectKind("ost")}>
            <GeometryIcon name="music" className="size-4" />原声带
          </Button>
        </div>
        {/* Hidden unless the play area has something to play: while reading there
            is nothing to scan for yet, on a failure the retry is the action, and
            when the game is empty the scan button below *is* the main action —
            two scan buttons on one screen reads as a bug. */}
        {mode === "local" || mode === "external" ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={scanGameFolder}>扫描游戏目录</Button>
        ) : null}
      </div> : null}
      <div ref={previewArea}>
        {preview ? <MediaPreview key={preview.source + ":" + preview.value} item={preview} onClose={() => setPreview(null)} /> : null}
        {player && !preview ? playArea() : null}
      </div>
      {/* Action failures (import, relink, open) — dismissible, not a read failure. */}
      {error && !linkDraft ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">{error}
        <Button variant="ghost" size="sm" onClick={() => setError("")}>知道了</Button>
      </div> : null}
      {/* Without the player chrome (detail page) there is no play area to carry
          the read failure, so it is reported here instead. */}
      {listError && !player ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">{listError}
        <Button variant="ghost" size="sm" onClick={retryMediaList}>重试读取</Button>
      </div> : null}
      {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}

      {!player ? <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-4 py-2">
        <p className="mr-auto text-sm text-muted-foreground">直接使用游戏目录中的 PV 和配乐</p>
        <Button size="sm" variant="outline" disabled={busy} onClick={scanGameFolder}>扫描游戏目录</Button>
      </div> : null}

      {showMediaList && playerKind !== "ost" ? <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>PV 观赏</CardTitle>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => importFiles("pv")}>添加视频</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => {
              setError("");
              setLinkDraft({ url: "", title: "" });
            }}>添加 PV 链接</Button>
          </div>
        </CardHeader>
        <CardContent>
          {pv.length ? <ul className="space-y-2">{pv.map((item) => row(item))}</ul>
            : <p className="text-sm text-muted-foreground">{loading ? "正在读取影音…" : "添加本地视频、粘贴 PV 链接，或通过 VNDB 搜索官方 PV。"}</p>}
        </CardContent>
      </Card> : null}

      {showMediaList && playerKind !== "pv" ? <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>游戏原声带</CardTitle>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => importFiles("ost")}>添加曲目</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => importFiles("ost", true)}>导入目录</Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {albums.size ? Array.from(albums, ([album, tracks]) => {
            const playable = tracks.filter(nativeAudio);
            return (
              <section key={album ?? ""} className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">{album || "曲目"}</h3>
                  {playable.length > 1 ? <Button size="sm" variant="ghost" onClick={() => play(playable[0], playable)}>顺序播放</Button> : null}
                </div>
                <ul className="space-y-2">{tracks.map((item) => row(item, tracks))}</ul>
              </section>
            );
          }) : <p className="text-sm text-muted-foreground">{loading ? "正在读取影音…" : "添加曲目，或导入存放原声带的目录。"}</p>}
        </CardContent>
      </Card> : null}

      {playerKind !== "ost" && (!player || (mode !== "loading" && mode !== "error")) ? (
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle>VNDB 官方 PV</CardTitle>
            <Button size="sm" disabled={!vndbId || searching} onClick={() => void search()}>
              {searching ? "搜索中…" : "搜索官方 PV"}
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {!vndbId ? <p className="text-sm text-muted-foreground">先在游戏资料里绑定 VNDB 条目，即可查找对应发行版的 Steam 预告片。</p> : null}
            {searchError ? <p role="alert" className="text-sm text-destructive">{searchError}</p> : null}
            {results?.length === 0 ? <p role="status" className="text-sm text-muted-foreground">这个 VNDB 条目没有找到可播放的 Steam 预告片。</p> : null}
            {results?.length ? (
              <ul className="space-y-2">
                {results.map((candidate) => {
                  const item = candidateItem(candidate, game.id);
                  const added = pv.some((saved) => saved.source === "steam" && saved.value === item.value);
                  return (
                    <li key={candidate.value} className="flex flex-wrap items-center gap-1 rounded-md border border-border px-2 py-1.5">
                      <div className="mr-auto min-w-32 flex-1">
                        <p className="break-words text-sm font-medium">{candidate.title}</p>
                        <p className="text-xs text-muted-foreground">{sourceName.steam} · {candidate.attribution}</p>
                      </div>
                      <Button size="sm" variant="secondary" onClick={() => play(item)}>内播</Button>
                      <Button size="sm" variant="ghost" onClick={() => void openMediaSource(item).catch((cause) => setSearchError(mediaError(cause)))}>来源 ↗</Button>
                      <Button size="sm" variant="outline" disabled={busy || added} onClick={() => void update(async () => {
                        const count = await saveCandidate(game.id, candidate);
                        return count ? "已添加到这款游戏。" : "这个预告片已经添加。";
                      })}>{added ? "已添加" : "添加"}</Button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {linkDraft ? (
        <Dialog open title="添加 PV 链接" description="MP4、WebM 等视频直链可尝试内播。网页链接会用浏览器打开。" onClose={() => { if (!busy) { setLinkDraft(null); setError(""); } }}>
          <form className="space-y-3" onSubmit={savePvLink}>
            <label className="block space-y-1 text-sm">
              <span>HTTPS 链接</span>
              <Input type="url" required placeholder="https://…" value={linkDraft.url} onChange={(event) => setLinkDraft({ ...linkDraft, url: event.target.value })} />
            </label>
            <label className="block space-y-1 text-sm">
              <span>名称（可选）</span>
              <Input maxLength={240} value={linkDraft.title} onChange={(event) => setLinkDraft({ ...linkDraft, title: event.target.value })} />
            </label>
            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
            <div className="flex justify-end">
              <Button type="submit" disabled={busy || !linkDraft.url.trim()}>保存链接</Button>
            </div>
          </form>
        </Dialog>
      ) : null}
    </div>
  );
}

