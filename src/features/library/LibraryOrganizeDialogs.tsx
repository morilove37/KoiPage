import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { LabeledSelect } from '@/components/ui/select';
import { useTranslate } from '@/lib/i18n';
import { useLocalizedTags } from '@/lib/localization';
import { matchesPinyinSearch, needsSearchIndex, pinyinReadyVersion, subscribePinyinReady } from '@/lib/pinyin-search';
import { tagCreate } from '@/lib/db';
import type { Game, Tag } from '@/types/game';

import { folderPath, getFolderMode } from './folders';
import type { LibraryFolder } from './folders';

/**
 * D4：右键菜单 / 批量整理的三个弹窗（加入文件夹、快速编辑标签、删除确认）。
 *
 * 从 LibraryPage 拆出来独立成文件：三个弹窗各自持有临时状态（目标文件夹、
 * 勾选的标签、搜索词），放在页面组件里会让整页跟着每次勾选重渲染。
 */

export interface BatchFolderDialogProps {
  open: boolean;
  folders: LibraryFolder[];
  /** 将被加入的游戏数量，用于标题与完成提示。 */
  count: number;
  /** 从某个文件夹里右键时预选当前文件夹之后的下一个可用目标；空表示不预选。 */
  initialFolderId?: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (folderId: string) => void;
}

export function BatchFolderDialog({ open, folders, count, initialFolderId = '', busy, onClose, onConfirm }: BatchFolderDialogProps) {
  const t = useTranslate();
  const [folderId, setFolderId] = useState(initialFolderId);
  useEffect(() => {
    if (open) setFolderId(initialFolderId);
  }, [open, initialFolderId]);
  // 只列能直接装游戏的文件夹：纯容器 / 混合节点会悄悄把游戏塞进隐藏的子列表。
  const assignable = useMemo(() => folders.filter((folder) => {
    const mode = getFolderMode(folders, folder.id);
    return mode !== 'folders' && mode !== 'mixed';
  }), [folders]);
  const valid = assignable.some((folder) => folder.id === folderId);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('library.batchAddToFolderTitle', { count })}
      description={t('library.batchAddToFolderDesc')}
      className="max-w-md"
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="button" disabled={!valid || busy} loading={busy} onClick={() => valid && onConfirm(folderId)}>
            {t('library.batchFolderConfirm')}
          </Button>
        </>
      }
    >
      {assignable.length > 0 ? (
        <LabeledSelect
          label={t('library.batchFolderTarget')}
          className="w-full"
          value={valid ? folderId : ''}
          onValueChange={setFolderId}
          options={[
            { value: '', label: t('library.batchFolderChoose') },
            ...assignable.map((folder) => ({
              value: folder.id,
              label: folderPath(folders, folder.id).map((item) => item.name).join(' / '),
            })),
          ]}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{t('library.noFoldersAvailable')}</p>
      )}
    </Dialog>
  );
}

export interface QuickTagEditGame {
  id: number;
  title: string;
  tagIds: readonly number[];
}

export interface QuickTagPatch {
  addTagIds?: number[];
  removeTagIds?: number[];
}

export interface QuickTagEditDialogProps {
  open: boolean;
  games: QuickTagEditGame[];
  tags: Tag[];
  busy: boolean;
  onClose: () => void;
  onApply: (patch: QuickTagPatch, ids: number[]) => void;
}

/**
 * 快速编辑标签。
 *
 * 单选时列表就是这部游戏当前的标签集合，勾选/取消后保存即写入。
 * 多选时每个标签三态呈现：全部拥有（已选）、部分拥有（显示 n/m）、都没有。
 * 点击的语义统一为「让所有选中游戏都拥有 / 都不拥有这个标签」，
 * 于是部分拥有的标签点一下是补全而不是移除，不会误删其他游戏的标签。
 */
export function QuickTagEditDialog({ open, games, tags, busy, onClose, onApply }: QuickTagEditDialogProps) {
  const t = useTranslate();
  const { t: translateTag } = useLocalizedTags(open && tags.length > 0);
  const [needle, setNeedle] = useState('');
  const [desired, setDesired] = useState<Set<number>>(() => new Set());
  const [extraTags, setExtraTags] = useState<Tag[]>([]);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const signature = games.map((game) => game.id).join(',');
  useEffect(() => {
    if (!open) return;
    setNeedle('');
    setDesired(new Set());
    setExtraTags([]);
    setNewName('');
    setCreateError(null);
    // 只在打开或目标集合变化时重置；同一次打开期间父组件重渲染不能冲掉用户的勾选。
  }, [open, signature]);

  const allTags = useMemo(() => {
    const known = new Set(tags.map((tag) => tag.id));
    return [...tags, ...extraTags.filter((tag) => !known.has(tag.id))];
  }, [tags, extraTags]);

  const ownedByGame = useMemo(() => games.map((game) => new Set(game.tagIds)), [games]);
  const pinyinReady = useSyncExternalStore(subscribePinyinReady, pinyinReadyVersion, () => 0);

  const rows = useMemo(() => {
    void pinyinReady;
    const lowered = needle.trim().toLowerCase();
    const indexed = needsSearchIndex(lowered);
    const list = allTags.map((tag) => {
      const name = translateTag(tag.name);
      let owned = 0;
      for (const set of ownedByGame) if (set.has(tag.id)) owned += 1;
      return { tag, name, owned, total: games.length };
    }).filter((row) => {
      if (!lowered) return true;
      return row.name.toLowerCase().includes(lowered) || row.tag.name.toLowerCase().includes(lowered)
        || (indexed && matchesPinyinSearch(row.name, lowered));
    });
    // 已全选的最前，其次部分拥有，最后是未关联的；同组内按本地化名称排序。
    return list.sort((a, b) => {
      const rank = (owned: number) => owned === games.length ? 0 : owned > 0 ? 1 : 2;
      return rank(a.owned) - rank(b.owned) || a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
  }, [allTags, ownedByGame, games.length, needle, translateTag, pinyinReady]);

  const toggle = (tagId: number, owned: number) => {
    const currentlyAll = owned === games.length;
    setDesired((current) => {
      const next = new Set(current);
      if (next.has(tagId)) {
        next.delete(tagId);
        // 显式取消一个原本全选的标签 → 变为「全部移除」。
        return next;
      }
      if (currentlyAll) {
        // 用特殊标记记录「从全选改为全部移除」。
        next.add(-tagId);
        return next;
      }
      next.add(tagId);
      return next;
    });
  };

  // desired 里正数表示「确保拥有」，负数表示「确保不拥有」。
  const checkedFor = useCallback((tagId: number, owned: number) => {
    if (desired.has(-tagId)) return false;
    if (desired.has(tagId)) return true;
    return owned === games.length;
  }, [desired, games.length]);

  const changes = useMemo(() => {
    const add: number[] = [];
    const remove: number[] = [];
    for (const tag of allTags) {
      const owned = ownedByGame.filter((set) => set.has(tag.id)).length;
      const want = checkedFor(tag.id, owned);
      if (want && owned < games.length) add.push(tag.id);
      if (!want && owned > 0) remove.push(tag.id);
    }
    return { add, remove };
  }, [allTags, checkedFor, ownedByGame, games.length]);

  const selectedCount = rows.filter((row) => checkedFor(row.tag.id, row.owned)).length;

  const createTag = async () => {
    const name = newName.trim();
    if (!name) { setCreateError(t('library.tagNameRequired')); return; }
    const existing = allTags.find((tag) => tag.name === name || translateTag(tag.name) === name);
    if (existing) {
      setDesired((current) => { const next = new Set(current); next.delete(-existing.id); next.add(existing.id); return next; });
      setNewName('');
      setCreateError(null);
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const created = await tagCreate(name);
      setExtraTags((current) => [...current, created]);
      setDesired((current) => { const next = new Set(current); next.add(created.id); return next; });
      setNewName('');
    } catch (cause) {
      setCreateError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreating(false);
    }
  };

  const title = games.length === 1
    ? t('library.quickTagsTitle', { title: games[0]?.title ?? '' })
    : t('library.quickTagsManyTitle', { count: games.length });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={t('library.quickTagsDesc')}
      className="max-w-md"
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            type="button"
            disabled={busy || (changes.add.length === 0 && changes.remove.length === 0)}
            loading={busy}
            onClick={() => onApply({ addTagIds: changes.add, removeTagIds: changes.remove }, games.map((game) => game.id))}
          >
            {t('library.quickTagsSave')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Input
            aria-label={t('library.quickTagsSearch')}
            placeholder={t('library.quickTagsSearch')}
            value={needle}
            onChange={(event) => setNeedle(event.target.value)}
          />
          <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">{t('library.quickTagsSelected', { count: selectedCount })}</span>
        </div>
        <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto rounded-md border border-border bg-background/60 p-1.5">
          {rows.length === 0 ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">{t('library.quickTagsNone')}</p>
          ) : rows.map((row) => {
            const checked = checkedFor(row.tag.id, row.owned);
            const mixed = checked && row.owned > 0 && row.owned < row.total;
            return (
              <label key={row.tag.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted/60">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={checked}
                  aria-checked={mixed && checked ? 'mixed' : checked}
                  onChange={() => toggle(row.tag.id, row.owned)}
                />
                <span className="truncate">{row.name}</span>
                {row.total > 1 ? (
                  <span className="ml-auto text-xs text-muted-foreground tabular-nums">{row.owned}/{row.total}</span>
                ) : null}
              </label>
            );
          })}
        </div>
        <div className="flex items-center gap-2">
          <Input
            aria-label={t('library.newTagName')}
            placeholder={t('library.newTagPlaceholder')}
            value={newName}
            onChange={(event) => { setNewName(event.target.value); setCreateError(null); }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); void createTag(); }
            }}
          />
          <Button type="button" variant="outline" disabled={creating || !newName.trim()} loading={creating} onClick={() => void createTag()}>
            {t('library.newTagCreate')}
          </Button>
        </div>
        {createError ? <p role="alert" className="text-xs text-destructive">{createError}</p> : null}
      </div>
    </Dialog>
  );
}

export interface DeleteGamesDialogProps {
  games: Game[] | null;
  deleting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * 删除确认（右键菜单与批量栏共用一套确认语义）。
 *
 * 标题区分「删除选中 N 部」与「删除某一部」；正文列出游戏名并说明磁盘文件
 * 不会被删除——删的是库记录、标签关联与游玩历史，且不可撤销。
 */
export function DeleteGamesDialog({ games, deleting, onCancel, onConfirm }: DeleteGamesDialogProps) {
  const t = useTranslate();
  const open = Boolean(games && games.length > 0);
  const list = games ?? [];
  const single = list.length === 1;
  const title = single
    ? t('library.deleteConfirmSingleTitle', { title: list[0]?.title ?? '' })
    : t('library.deleteConfirmTitle', { count: list.length });
  return (
    <ConfirmDialog
      open={open}
      title={title}
      description={
        <span className="flex flex-col gap-2">
          <span>
            {single ? t('library.deleteConfirmSingleBody') : t('library.deleteConfirmBody')}
            {' '}
            <strong className="text-foreground">{t('library.deleteConfirmDiskSafe')}</strong>
            {' '}
            {t('library.deleteConfirmIrreversible')}
          </span>
          <span className="max-h-40 overflow-y-auto rounded border border-border bg-background/60 p-2 text-xs">
            {list.slice(0, 30).map((game) => (
              <span key={game.id} className="block truncate">· {game.title}</span>
            ))}
            {list.length > 30 ? (
              <span className="mt-1 block text-muted-foreground">{t('library.andMore', { count: list.length - 30 })}</span>
            ) : null}
          </span>
        </span>
      }
      confirmText={deleting ? t('tags.deleting') : t('route.confirmDeletion')}
      cancelText={t('common.cancel')}
      destructive
      busy={deleting}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
