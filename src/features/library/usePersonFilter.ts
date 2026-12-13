import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { ready } from '@/lib/db';
import { useTranslate } from '@/lib/i18n';
import { invoke } from '@/lib/logging';

export const ROLE_KEYS: Record<string, string> = {
  scenario: 'credits.roleScenario',
  art: 'credits.roleArt',
  music: 'credits.roleMusic',
  director: 'credits.roleDirector',
  chardesign: 'credits.roleChardesign',
  cv: 'credits.roleCv',
};

export const roles: Record<string, string> = {
  scenario: '剧本', art: '原画', music: '音乐', director: '监督', chardesign: '角色设计', cv: '声优',
};
interface Person { kind: string; name: string; count: number }
const empty = new Set<number>();

export function usePersonFilter(value: string | undefined, toast: (message: string) => void) {
  const t = useTranslate();
  const [options, setOptions] = useState<{ value: string; label: string }[]>([]);
  const [hits, setHits] = useState<{ key: string; ids: Set<number> }>();
  const [revision, setRevision] = useState(0);
  const [kind, ...rest] = (value ?? '').split(':');
  const name = rest.join(':');

  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let unlisten: (() => void) | undefined;
    void listen('credits-updated', () => {
      if (!live) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (live) setRevision(r => r + 1);
      }, 600);
    }).then(stop => { if (live) unlisten = stop; else stop(); }).catch(() => {});
    return () => {
      live = false;
      if (timer !== undefined) window.clearTimeout(timer);
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let live = true;
    void ready.then(() => invoke<Person[]>('credits_catalog_list')).then(list => {
      if (live) {
        setOptions(list.map(p => ({
          value: p.kind + ':' + p.name,
          label: t('credits.personOption', {
            role: ROLE_KEYS[p.kind] ? t(ROLE_KEYS[p.kind]) : (roles[p.kind] ?? p.kind),
            name: p.name,
            count: p.count,
          }),
        })));
      }
    }).catch(() => { if (live) toast(t('credits.loadCatalogFailed')); });
    return () => { live = false; };
  }, [t, toast, revision]);

  useEffect(() => {
    if (!value) return;
    let live = true;
    void ready.then(() => invoke<number[]>('credits_games_by_person', { name, kind })).then(ids => {
      if (live) setHits({ key: value, ids: new Set(ids) });
    }).catch(() => { if (live) toast(t('credits.loadGamesFailed')); });
    return () => { live = false; };
  }, [value, kind, name, t, toast, revision]);

  const roleLabel = ROLE_KEYS[kind] ? t(ROLE_KEYS[kind]) : (roles[kind] ?? kind);
  return {
    value,
    options,
    label: `${roleLabel} · ${name}`,
    ids: value ? (hits?.key === value ? hits.ids : empty) : undefined,
  };
}

export type PersonFilter = ReturnType<typeof usePersonFilter>;
