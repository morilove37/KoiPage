import { useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useLibraryDataStore } from '@/features/library/data-store';
import { gamesList } from '@/lib/db';
import type { Game } from '@/types/game';

import { backlogAdd, type BacklogEntry } from './api';
import { filterQueueCandidates } from './model';

/**
 * 「添加游戏」选择框。
 *
 * 待玩面板是唯一知道自己当前顺序的地方，所以写操作交给调用方（面板把批量加入
 * 排进它自己的串行队列），这里只负责选人。加入顺序按用户勾选的先后，而不是
 * 库里的排列顺序：勾选顺序就是用户心里想的排队顺序。
 *
 * 候选来自一次独立的 `games_list` 而不是库的缓存：缓存超过分页阈值时只保留
 * 已翻到的页，用它当候选会让「添加游戏」漏掉还没翻到的游戏。
 */
export function AddToBacklogDialog({ open, queued, onClose, onSubmit }: {
  open: boolean;
  queued: readonly BacklogEntry[];
  onClose: () => void;
  onSubmit: (ids: number[]) => Promise<boolean>;
}) {
  const cachedGames = useLibraryDataStore((state) => state.games);
  const [library, setLibrary] = useState<Game[]>(cachedGames);
  const [reading, setReading] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    // 每次打开都重置：上一次的勾选和搜索词留在这里，会让用户以为已经选好了。
    setSearch('');
    setSelected([]);
    setError('');
    setSaving(false);
    setLibrary(cachedGames);
    setReading(true);
    let active = true;
    void gamesList()
      .then((rows) => { if (active) setLibrary(rows); })
      .catch(() => { /* 读失败就沿用缓存里的行，用户仍能选到已加载的部分 */ })
      .finally(() => { if (active) setReading(false); });
    return () => { active = false; };
    // cachedGames 只在打开那一刻取一次快照，之后的库变化由这次读取覆盖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const matching = useMemo(
    () => filterQueueCandidates(library, queued, search)
      .sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN', { numeric: true })),
    [library, queued, search],
  );
  const chosen = useMemo(() => new Set(selected), [selected]);
  const locked = saving;

  const toggle = (id: number) => {
    setSelected((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));
  };

  const save = async () => {
    if (locked || selected.length === 0) return;
    setError('');
    setSaving(true);
    try {
      if (await onSubmit(selected)) onClose();
      else setError('加入待玩队列失败，请重试。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '加入待玩队列失败，请重试。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="添加到待玩队列"
      description="勾选要排队通关的游戏，按勾选顺序追加到队尾。已在队列中的游戏不会重复出现。"
      onClose={() => { if (!locked) onClose(); }}
      className="max-w-2xl"
      footer={
        <>
          <span className="mr-auto text-xs text-muted-foreground" aria-live="polite">
            已选 {selected.length} 部 · 候选 {matching.length} 部
          </span>
          <Button variant="outline" disabled={locked} onClick={onClose}>取消</Button>
          <Button disabled={locked || selected.length === 0} onClick={() => void save()}>
            {saving ? '加入中…' : `加入队列${selected.length > 0 ? `（${selected.length}）` : ''}`}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Input
          autoFocus
          aria-label="搜索要加入待玩的游戏"
          placeholder="搜索标题 / 原名 / 开发商"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          disabled={locked}
        />
        <div className="flex items-center gap-2 text-xs">
          <span className="mr-auto text-muted-foreground">
            {reading ? '正在读取游戏库…' : `库中共 ${library.length} 部`}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={locked || !matching.some((game) => !chosen.has(game.id))}
            onClick={() => setSelected((current) => {
              const next = new Set(current);
              matching.forEach((game) => next.add(game.id));
              return [...next];
            })}
          >
            全选
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={locked || !matching.some((game) => chosen.has(game.id))}
            onClick={() => setSelected((current) => current.filter((id) => !matching.some((game) => game.id === id)))}
          >
            取消选择
          </Button>
        </div>
        <div className="h-[min(20rem,42vh)] overflow-y-auto [scrollbar-gutter:stable] rounded-lg border border-border divide-y divide-border" aria-label="可加入待玩的游戏">
          {matching.map((game) => (
            <label key={game.id} className="flex cursor-pointer items-center gap-3 px-3 py-3 hover:bg-accent/50">
              <input
                type="checkbox"
                aria-label={`选择${game.title}`}
                checked={chosen.has(game.id)}
                disabled={locked}
                onChange={() => toggle(game.id)}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm" title={game.title}>{game.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{game.developer ?? '未知社团'}</span>
              </span>
            </label>
          ))}
          {!matching.length ? (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {library.length === 0
                ? '游戏库暂无游戏，请先添加游戏。'
                : search.trim() ? '没有匹配的游戏，请更换关键词。' : '库里的游戏都已在待玩队列中。'}
            </p>
          ) : null}
        </div>
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      </div>
    </Dialog>
  );
}

/** 批量加入的默认实现：串行调用，最后一次回包就是完整队列。 */
export async function addManyToBacklog(ids: readonly number[]): Promise<BacklogEntry[]> {
  let queue: BacklogEntry[] = [];
  for (const id of ids) queue = await backlogAdd(id);
  return queue;
}
