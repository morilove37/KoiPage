import { useTranslate } from "@/lib/i18n";
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { Game } from '@/types/game';
import type { LibraryFolder } from './folders';

export function FolderGamePicker({ folder, games, busy, onClose, onSave }: {
  folder: LibraryFolder; games: Game[]; busy: boolean; onClose: () => void; onSave: (ids: number[]) => Promise<boolean>;
}) {
  const t = useTranslate();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<number>>(() => new Set(games.filter(game => folder.gameIds.includes(game.id)).map(game => game.id)));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const locked = busy || saving;
  const existing = useMemo(() => new Set(folder.gameIds), [folder.gameIds]);
  const matching = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return games.filter(game => [game.title, game.originalTitle, game.developer].some(value => value?.toLowerCase().includes(needle)))
      .sort((a,b) => a.title.localeCompare(b.title,'zh-Hans-CN',{numeric:true}));
  }, [games, search]);
  const selectedGames = games.filter(game => selected.has(game.id));
  const added = selectedGames.filter(game => !existing.has(game.id)).length;
  const removed = games.filter(game => existing.has(game.id) && !selected.has(game.id)).length;
  const save = async () => {
    if (locked) return;
    setError('');
    setSaving(true);
    try {
      if (await onSave(selectedGames.map(game => game.id))) onClose(); else setError(t("folderGamePicker.couldNotSaveFolderChangesTry"));
    } catch {
      setError(t("folderGamePicker.couldNotSaveFolderChangesTry"));
    } finally {
      setSaving(false);
    }
  };
  return <Dialog open title={t("folderGamePicker.manageGamesIn", { count: folder.name })} description={t("folderGamePicker.checkGamesToAddThemOr")} onClose={() => { if (!locked) onClose(); }} className="max-w-2xl"
    footer={<><span className="mr-auto text-xs text-muted-foreground" aria-live="polite">{t("collectionImport.selected")} {selectedGames.length} {t("friends.gamesUnit")}<br />{t("saveBackup.added")} {added} {t("folderGamePicker.remove")} {removed} {t("friends.gamesUnit")}</span><Button variant="outline" disabled={locked} onClick={onClose}>{t("common.cancel")}</Button><Button disabled={locked} onClick={() => void save()}>{saving ? t("route.saving") : t("folderGamePicker.saveChanges")}</Button></>}>
    <div className="flex flex-col gap-3">
      <Input autoFocus aria-label={t("folderGamePicker.searchGamesToOrganize")} placeholder={t("folderGamePicker.searchTitleOriginalTitleOrDeveloper")} value={search} onChange={event => setSearch(event.target.value)} disabled={locked} />
      <div className="flex items-center gap-2 text-xs">
        <span className="mr-auto text-muted-foreground">{t("folderGamePicker.showing")} {matching.length} {t("folderGamePicker.alreadyInFolder")} {games.filter(game => existing.has(game.id)).length} {t("friends.gamesUnit")}</span>
        <Button size="sm" variant="outline" disabled={locked || !matching.some(game => !selected.has(game.id))} onClick={() => setSelected(current => new Set([...current,...matching.map(game => game.id)]))}>{t("folderGamePicker.selectAllResults")}</Button>
        <Button size="sm" variant="ghost" disabled={locked || !matching.some(game => selected.has(game.id))} onClick={() => setSelected(current => {
          const next = new Set(current); matching.forEach(game => next.delete(game.id)); return next;
        })}>{t("folderGamePicker.deselectResults")}</Button>
      </div>
      <div className="h-[min(20rem,42vh)] overflow-y-auto [scrollbar-gutter:stable] rounded-lg border border-border divide-y divide-border" aria-label={t("folderGamePicker.availableGames")}>
        {matching.map(game => <label key={game.id} className="flex cursor-pointer items-center gap-3 px-3 py-3 hover:bg-accent/50">
          <input type="checkbox" aria-label={t("folderGamePicker.select", { count: game.title })} checked={selected.has(game.id)} disabled={locked} onChange={() => setSelected(current => {
            const next = new Set(current); if (next.has(game.id)) next.delete(game.id); else next.add(game.id); return next;
          })} />
          <span className="min-w-0 flex-1"><span className="block truncate text-sm" title={game.title}>{game.title}</span><span className="block truncate text-xs text-muted-foreground">{game.developer ?? t("folderGamePicker.unknownStudio")}</span></span>
          {existing.has(game.id) ? <span className="shrink-0 text-xs text-muted-foreground">{t("folderGamePicker.alreadyInFolder2")}</span> : null}
        </label>)}
        {!matching.length ? <p className="p-6 text-center text-sm text-muted-foreground">{games.length ? t("folderGamePicker.noMatchingGamesTryAnotherKeyword") : t("folderGamePicker.yourLibraryIsEmptyAddA")}</p> : null}
      </div>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  </Dialog>;
}
