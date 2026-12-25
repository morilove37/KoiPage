import { ToastNotice } from "@/components/Toast";
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Ref } from "react";

import { Button } from "@/components/ui/button";
import { CoverImage } from "@/components/ui/cover-image";
import { EmptyState } from "@/components/ui/empty-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatPlayTime, GAME_STATUS_LABELS, type GameStatus } from "@/types/game";

import { AddToBacklogDialog, addManyToBacklog } from "./AddToBacklogDialog";
import { backlogClear, backlogList, backlogMove, backlogRemove, type BacklogEntry } from "./api";
import { canMoveDown, canMoveUp, dedupeById, moveById, newBacklogGameIds, normalizePositions } from "./model";
import { setQueuedGameIds, subscribeQueuedGameWrites } from "./queue-store";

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
 * 面板内显示错误，失败后重读队列以同步已完成的写入。拖放入口还会在队列面板之外
 * 显示提示，方便从列表底部操作。
 */
export type AppendBacklogGames = (ids: readonly number[]) => Promise<number>;

let backlogWork: Promise<void> = Promise.resolve();

function runBacklogWork<T>(work: () => Promise<T>): Promise<T> {
  const run = backlogWork.then(work);
  backlogWork = run.then(() => undefined, () => undefined);
  return run;
}

export function BacklogPanel({ className, appendRef = null }: { className?: string; appendRef?: Ref<AppendBacklogGames> }) {
  const [items, setItems] = useState<BacklogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** 在途写操作数：>0 时所有按钮禁用，避免用户点出一串排队请求。 */
  const [pending, setPending] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const readRevision = useRef(0);

  const updateEntries = useCallback((next: BacklogEntry[]) => {
    setItems(dedupeById(next));
    setQueuedGameIds(next);
    setError(null);
    setLoading(false);
  }, []);

  const load = useCallback(async () => {
    const revision = ++readRevision.current;
    try {
      const next = await runBacklogWork(backlogList);
      if (revision === readRevision.current) updateEntries(next);
    } catch (cause) {
      if (revision === readRevision.current) {
        setError(cause instanceof Error ? cause.message : String(cause));
        setLoading(false);
      }
    }
  }, [updateEntries]);

  useEffect(() => {
    const revision = readRevision;
    void load();
    return () => { revision.current += 1; };
  }, [load]);

  // 菜单/详情页加入队列后要立刻反映到这里的顺序与序号。它们写的是共享快照，
  // 面板订阅写入事件重读一次，避免两份队列长期不同步。
  useEffect(() => subscribeQueuedGameWrites(() => { void load(); }), [load]);

  /**
   * 把一个写操作排进队列，返回它自己的 Promise。
   *
   * 前一次失败不能把队列掐断（那样后续点击全都不执行），所以串联用的链吞掉
   * 异常，而调用方拿到的是原始 Promise，仍然能 catch 到自己的错误。
   */
  const enqueue = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    readRevision.current += 1;
    setPending((count) => count + 1);
    const run = runBacklogWork(work);
    const done = () => setPending((count) => count - 1);
    void run.then(done, done);
    return run;
  }, []);

  const apply = (work: () => Promise<BacklogEntry[]>) => {
    void enqueue(work).then(
      updateEntries,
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
    setQueuedGameIds([]);
    void enqueue(() => backlogClear()).then(
      updateEntries,
      (cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
        void load();
      },
    );
  };

  /**
   * 批量加入。
   *
   * 走面板自己的串行队列而不是并发：后端每次写都会重排整条队列的 position，
   * 并发时回包顺序不定，最后一次回包可能缺了别人的插入，列表会少一部。
   * 返回 false 让选择框留在原地显示错误，用户不必重新勾一遍。
   */
  const appendGames = useCallback<AppendBacklogGames>(async (ids) => {
    try {
      return await enqueue(async () => {
        const current = await backlogList();
        const additions = newBacklogGameIds(ids, current);
        const next = additions.length ? await addManyToBacklog(additions) : current;
        updateEntries(next);
        return additions.length;
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      void load();
      throw cause;
    }
  }, [enqueue, load, updateEntries]);
  useImperativeHandle(appendRef, () => appendGames, [appendGames]);

  const addGames = async (ids: number[]): Promise<boolean> => {
    try { await appendGames(ids); return true; }
    catch { return false; }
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
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => setPickerOpen(true)}>
            添加游戏
          </Button>
          {items.length > 0 ? (
            <Button size="sm" variant="ghost" loading={busy} onClick={() => clear()}>
              清空
            </Button>
          ) : null}
        </div>
      </header>

      {error ? (
        <ToastNotice message={error} />
      ) : null}

      {loading ? (
        <div role="status" aria-busy="true">
          <span className="sr-only">正在读取队列…</span>
          <SkeletonRows count={3} className="overflow-hidden rounded-lg border border-border" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          compact
          icon="bookmark"
          title="待玩队列还是空的"
          description="可以从游戏库拖入游戏，或现在挑选几部排进通关计划。"
          action={
            <Button size="sm" disabled={busy || loading} onClick={() => setPickerOpen(true)}>
              添加游戏
            </Button>
          }
        />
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
                <Tooltip content={busy ? "正在处理当前操作，请稍候" : !canMoveUp(items, item.id) ? "已经在队首" : "上移"} side="top">
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`把《${item.title}》上移`}
                    disabled={!canMoveUp(items, item.id) || busy}
                    onClick={() => move(item.id, -1)}
                  >
                    ↑
                  </Button>
                </Tooltip>
                <Tooltip content={busy ? "正在处理当前操作，请稍候" : !canMoveDown(items, item.id) ? "已经在队尾" : "下移"} side="top">
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`把《${item.title}》下移`}
                    disabled={!canMoveDown(items, item.id) || busy}
                    onClick={() => move(item.id, 1)}
                  >
                    ↓
                  </Button>
                </Tooltip>
                <Tooltip content={busy ? "正在处理当前操作，请稍候" : "移出待玩"} side="top">
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`把《${item.title}》移出待玩`}
                    disabled={busy}
                    onClick={() => remove(item.id)}
                  >
                    ×
                  </Button>
                </Tooltip>
              </div>
              {index === 0 ? (
                <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">下一个</span>
              ) : null}
            </li>
          ))}
        </ol>
      )}

      <AddToBacklogDialog
        open={pickerOpen}
        queued={items}
        onClose={() => setPickerOpen(false)}
        onSubmit={addGames}
      />
    </section>
  );
}

export default BacklogPanel;
