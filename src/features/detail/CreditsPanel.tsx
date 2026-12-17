import { useTranslate } from "@/lib/i18n";
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { listen } from '@tauri-apps/api/event';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ready } from '@/lib/db';
import { invoke } from '@/lib/logging';
import { useAppStore } from '@/store/app';
import { normalizeFilters } from '../library/preferences';
import { ROLE_KEYS } from '../library/usePersonFilter';

interface Credits {
  staff: { personName: string; originalName: string | null; role: string }[];
  cast: { characterName: string; cvName: string; roleType: string }[];
  needsRefresh?: boolean;
}

const roleLabels: Record<string, string> = {
  main: 'credits.protagonist', primary: 'credits.mainCharacter',
  side: 'credits.supportingCharacter', appears: 'credits.cameo',
};

/**
 * A name to show for a staff row.
 *
 * `personName` is the localized (Chinese) name; `originalName` is the untouched
 * source spelling. Older rows — and rows saved while the Bangumi lookup was
 * rate-limited — can still carry a romanized `personName`, so an empty or
 * obviously untranslated value falls back to the original instead of rendering a
 * blank chip.
 */
function displayName(personName: string | null | undefined, originalName: string | null | undefined) {
  const localized = personName?.trim() ?? '';
  const original = originalName?.trim() ?? '';
  if (!localized) return original;
  // A Latin-only "localized" name is the pre-localization row shape.
  const untranslated = /^[\x20-\x7e]+$/.test(localized) && original !== '' && /[^\x20-\x7e]/.test(original);
  return untranslated ? original : localized;
}

export function CreditsPanel({ gameId, bound }: { gameId: number; bound: boolean }) {
  const t = useTranslate();
  const navigate = useNavigate();
  const [data, setData] = useState<Credits>({ staff: [], cast: [] });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(bound);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!bound) return;
    let live = true;
    async function load() {
      await ready;
      if (!live) return;
      if (!attempt) {
        const cached = await invoke<Credits>('game_credits_get', { gameId });
        if (!live) return;
        const hasData = cached.staff.length > 0 || cached.cast.length > 0;
        if (hasData) {
          setData(cached);
        }
        // `needsRefresh` is the backend's own verdict: unsynced, stale schema,
        // `partial` (the Chinese names were cut short by a rate limit), or an
        // expired `error`. Only a recent `empty` is considered settled, so the
        // panel never sits blank waiting for a manual click.
        if (!cached.needsRefresh) {
          return;
        }
        if (!hasData) setBusy(true);
      }
      const fresh = await invoke<Credits>('game_credits_sync', { gameId });
      if (live) {
        setData(fresh);
        setError('');
      }
    }
    void load().catch(reason => { if (live) setError(String(reason)); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [gameId, bound, attempt]);

  useEffect(() => {
    if (!bound) return;
    let live = true;
    let unlisten: (() => void) | undefined;
    void listen<{ gameId: number }>('credits-updated', ({ payload }) => {
      if (!live || payload.gameId !== gameId) return;
      void invoke<Credits>('game_credits_get', { gameId }).then(updated => {
        if (live && (updated.staff.length > 0 || updated.cast.length > 0)) {
          setData(updated);
          setError('');
        }
      }).catch(() => {});
    }).then(stop => { if (live) unlisten = stop; else stop(); }).catch(() => {});
    return () => { live = false; unlisten?.(); };
  }, [gameId, bound]);

  function badge(kind: string, name: string, original?: string | null) {
    const hint = original && original !== name ? `${name}（${original}）` : name;
    return <button type="button" key={name} title={t("credits.viewRelatedGames") + hint}
      className="rounded-full border px-3 py-1 text-sm transition-colors hover:bg-accent"
      onClick={() => {
        useAppStore.getState().setLibraryFilters(normalizeFilters({ person: kind + ':' + name }));
        navigate('/library');
      }}>{name}</button>;
  }

  const isEmpty = data.staff.length === 0 && data.cast.length === 0;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>{t("credits.castAndCredits")}</CardTitle>
        {bound && <Button variant="ghost" disabled={busy} onClick={() => {
          setBusy(true);
          setError('');
          setAttempt(n => n + 1);
        }}>{busy ? t("credits.refreshing") : t("common.refresh")}</Button>}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!bound && <p>{t("credits.linkAVNDBEntryFirst")}</p>}
        {error && <p role="alert" className="break-words text-muted-foreground">{error}</p>}
        {bound && isEmpty && busy && (
          <p role="status" className="text-muted-foreground">{t("credits.refreshing")}</p>
        )}
        {bound && isEmpty && !busy && !error && (
          <p className="text-muted-foreground">{t("credits.noCreditsYet")}</p>
        )}
        {Object.entries(ROLE_KEYS).map(([kind, labelKey]) => {
          const people = new Map<string, string | null>();
          for (const p of data.staff) {
            if (p.role !== kind) continue;
            const name = displayName(p.personName, p.originalName);
            if (name && !people.has(name)) people.set(name, p.originalName);
          }
          return people.size ? (
            <div key={kind} className="flex flex-wrap items-center gap-2">
              <span className="w-16 text-muted-foreground">{t(labelKey)}</span>
              {[...people.entries()].map(([name, original]) => badge(kind, name, original))}
            </div>
          ) : null;
        })}
        {data.cast.length > 0 && (
          <div className="space-y-2 border-t pt-3">
            <h4 className="font-medium">{t("credits.charactersAndVoiceCast")}</h4>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-x-6 gap-y-2">
              {data.cast.map(c => (
                <div key={JSON.stringify([c.characterName, c.cvName])} className="flex flex-wrap items-center justify-between gap-2">
                  <span>{c.characterName} <small className="text-muted-foreground">{roleLabels[c.roleType] ? t(roleLabels[c.roleType]) : c.roleType}</small></span>
                  {c.cvName ? badge('cv', c.cvName) : <span className="text-muted-foreground">{t("credits.noVoiceActorListed")}</span>}
                </div>
              ))}
            </div>
          </div>
        )}
        {bound && !isEmpty && data.needsRefresh && (
          <p className="text-xs text-muted-foreground">{t("credits.syncPartialHint")}</p>
        )}
      </CardContent>
    </Card>
  );
}
