import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { CoverImage } from "@/components/ui/cover-image";
import { cn } from "@/lib/utils";
import { formatPlayTime, GAME_STATUS_LABELS, type GameStatus } from "@/types/game";

import { backlogClear, backlogList, backlogMove, backlogRemove, type BacklogEntry } from "./api";
import { canMoveDown, canMoveUp, dedupeById, moveById, normalizePositions } from "./model";

function duration(seconds: number): string {
  return formatPlayTime(Math.max(0, Math.round(seconds)));
}

function statusLabel(status: string): string {
  return GAME_STATUS_LABELS[status as GameStatus] ?? status;
}

/**
 * 待玩队列面板。
 *
 * 交互全部是「先改本地、再发 IPC、用回包覆盖」的乐观更新：队列只有几十行，
 * 上下移动一格如果等一次往返再动，按钮会有明显的迟滞感。后端五个命令都返回
 * 完整队列，所以回包可以直接替换本地状态，不需要额外的「重新拉一次」。
 *
 * **所有写操作串行执行**。每个命令都返回「整条队列」，两次操作并行时后到的回包
 * 会把先到的那次结果盖掉——用户连点两下上移，第二次的回包里还没有第一次的移动，
 * 列表会退回一位，看起来像「点了没反应」。排队之后第二次请求在第一次的写事务
 * 之后执行，回包顺序与点击顺序一致，最后一次回包就是最终状态。
 *
 * 错误不进 toast：项目里没有全局提示组件，这里在面板内用一行红字说明，出错的
 * 那次操作会保持原样（本地已改的会被回包或下一次加载纠正）。
 */
export function BacklogPanel({ className }: { className?: string }) {
  const [items, setItems] = useState<BacklogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** 在途写操作数：>0 时所有按钮禁用，避免用户点出一串排队请求。 */
  const [pending, setPending] = useState(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const load = useCallback(async () => {
    try {
      const next = await backlogList();
      setItems(dedupeById(next));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const next = await backlogList();
        if (active) {
          setItems(dedupeById(next));
          setError(null);
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  /**
   * 把一个写操作排进队列，返回它自己的 Promise。
   *
   * 前一次失败不能把队列掐断（那样后续点击全都不执行），所以串联用的链吞掉
   * 异常，而调用方拿到的是原始 Promise，仍然能 catch 到自己的错误。
   */
  const enqueue = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    setPending((count) => count + 1);
    const run = queue.current.then(work, work);
    queue.current = run.catch(() => undefined).finally(() => setPending((count) => count - 1));
    return run;
  }, []);

  const apply = (work: () => Promise<BacklogEntry[]>) => {
    void enqueue(work).then(
      (next) => {
        setItems(dedupeById(next));
        setError(null);
      },
      (cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
        // 后端拒绝时本地可能已经动过，重新拉一次把顺序摆正。
        void load();
      },
    );
  };

  const move = (id: number, delta: number) => {
    const { items: optimistic, moved } = moveById(items, id, delta);
    if (!moved) return;
    setItems(normalizePositions(optimistic));
    apply(() => backlogMove(id, delta));
  };

  const remove = (id: number) => {
    setItems((current) => normalizePositions(current.filter((item) => item.id !== id)));
    apply(() => backlogRemove(id));
  };

  const clear = () => {
    setItems([]);
    void enqueue(() => backlogClear()).then(
      () => setError(null),
      (cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
        void load();
      },
    );
  };

  const busy = pending > 0;

  return (
    <section
      className={cn(
        "rounded-lg border border-border bg-card p-5 text-card-foreground",
        "[.glass_&]:rounded-xl [.glass_&]:bg-[hsl(var(--glass))]",
        "[.glass_&]:backdrop-blur-glass [.glass_&]:backdrop-saturate-150",
        className,
      )}
    >
      <header className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">待玩队列</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            按你排好的顺序通关。这个顺序和库里的排序互不影响。
          </p>
        </div>
        {items.length > 0 ? (
          <Button size="sm" variant="ghost" loading={busy} onClick={() => clear()}>
            清空
          </Button>
        ) : null}
      </header>

      {error ? (
        <p role="alert" className="mb-3 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="text-xs text-muted-foreground">正在读取队列…</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          队列是空的。在游戏详情或库列表里点「加入待玩」，就会出现在这里。
        </p>
      ) : (
        <ol className="flex flex-col gap-1.5">
          {items.map((item, index) => (
            <li
              key={item.id}
              className={cn(
                "flex items-center gap-3 rounded-md border border-border/60 px-2.5 py-2",
                busy && "opacity-70",
              )}
            >
              <span className="w-5 shrink-0 text-center text-xs tabular-nums text-muted-foreground">
                {item.position}
              </span>
              <CoverImage
                path={item.coverPath}
                gameId={item.id}
                alt={item.title}
                loading="lazy"
                thumbnail
                className="h-12 w-9 shrink-0 rounded object-cover"
                fallbackClassName="text-[10px]"
                fallbackText={item.title.slice(0, 2)}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium" title={item.title}>{item.title}</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {statusLabel(item.status)} · {duration(item.playTimeSeconds)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`把《${item.title}》上移`}
                  disabled={!canMoveUp(items, item.id) || busy}
                  onClick={() => move(item.id, -1)}
                >
                  ↑
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`把《${item.title}》下移`}
                  disabled={!canMoveDown(items, item.id) || busy}
                  onClick={() => move(item.id, 1)}
                >
                  ↓
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`把《${item.title}》移出待玩`}
                  disabled={busy}
                  onClick={() => remove(item.id)}
                >
                  ×
                </Button>
              </div>
              {index === 0 ? (
                <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">下一个</span>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export default BacklogPanel;
