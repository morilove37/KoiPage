import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { Input } from "@/components/ui/input";
import { ensureLibraryData, refreshLibraryData, useLibraryDataStore } from "@/features/library/data-store";
import { GameMediaPanel } from "./GameMediaPanel";

const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase();
const batchSize = 80;

export default function PlayerPage() {
  const games = useLibraryDataStore((state) => state.games);
  const loading = useLibraryDataStore((state) => state.loading);
  const error = useLibraryDataStore((state) => state.error);
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(batchSize);
  const kind = params.get("kind") === "ost" ? "ost" : "pv";
  const gameId = Number(params.get("game"));
  const selectedGame = games.find((game) => game.id === gameId) || games[0];

  useEffect(() => { void ensureLibraryData(); }, []);

  const matches = useMemo(() => {
    const term = normalize(query);
    return term ? games.filter((game) => [game.title, game.originalTitle || ""].some((name) => normalize(name).includes(term))) : games;
  }, [games, query]);

  return (
    <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6" data-player-page>
      <header className="page-header -mx-4 -mt-5 mb-2 flex items-center gap-2.5 px-4 pt-5 pb-2 sm:-mx-6 sm:px-6">
        <GeometryIcon name="music" className="size-6 text-primary" />
        <h1 className="text-2xl font-semibold tracking-tight">播放器</h1>
      </header>
      {loading ? <p role="status" className="text-sm text-muted-foreground">正在读取游戏库…</p> : error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">{error}
          <Button variant="outline" size="sm" onClick={() => void refreshLibraryData()}>重试</Button>
        </div>
      ) : !selectedGame ? (
        <div className="rounded-xl border border-border bg-card p-6">
          <p className="mb-3 text-sm text-muted-foreground">游戏库里还没有游戏。</p>
          <Link to="/library" className="text-sm font-medium text-primary hover:underline">打开游戏库</Link>
        </div>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[12.5rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)]">
          <aside aria-label="选择游戏" className="space-y-2 rounded-xl border border-border bg-card p-3 lg:sticky lg:top-[4.25rem]">
            <h2 className="px-1 text-sm font-semibold">游戏</h2>
            <div className="relative">
              <GeometryIcon name="search" className="pointer-events-none absolute left-2 top-2.5 size-4 text-muted-foreground" />
              <Input aria-label="搜索游戏" placeholder="搜索游戏" className="pl-8" value={query} onChange={(event) => {
                setQuery(event.target.value);
                setLimit(batchSize);
              }} />
            </div>
            <div className="max-h-36 overflow-y-auto lg:max-h-[calc(100vh-18rem)]">
              {matches.length ? (
                <ul className="space-y-1">
                  {matches.slice(0, limit).map((game) => (
                    <li key={game.id}>
                      <button
                        type="button"
                        aria-pressed={selectedGame.id === game.id}
                        title={game.title}
                        className="flex w-full min-w-0 items-center gap-2 rounded-md border border-transparent px-2 py-2 text-left text-sm text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:border-primary/20 aria-pressed:bg-primary/10 aria-pressed:text-foreground"
                        onClick={() => setParams({ game: String(game.id), kind }, { replace: true })}
                      >
                        {selectedGame.id === game.id ? <GeometryIcon name="play" className="size-4 text-primary" /> : null}
                        <span className="truncate">{game.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="px-1 py-2 text-sm text-muted-foreground">没有找到此游戏。</p>}
              {matches.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(limit + batchSize)}>显示更多游戏</Button> : null}
            </div>
          </aside>
          <GameMediaPanel key={selectedGame.id} game={selectedGame} player={{
            kind,
            selectKind: (next) => { if (next !== kind) setParams({ game: String(selectedGame.id), kind: next }, { replace: true }); },
          }} />
        </div>
      )}
    </div>
  );
}

