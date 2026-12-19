import { formatLocalDate } from "../../lib/date-format.ts";
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { CoverImage } from '@/components/ui/cover-image';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import type { Game } from '@/types/game';
import { birthdayDate, birthdayLabel, buildBirthdayEntries } from './model';
import type { BirthdayEntry } from './model';
import { BirthdayDetailDialog, BirthdayListDialog } from './BirthdayDialogs';
import { useBirthdays, useLocalBirthdayDay } from './useBirthdays';

function BirthdayCardRow({ entry, highlight, onClick }: {
  entry: BirthdayEntry;
  highlight?: boolean;
  onClick: () => void;
}) {
  const { character } = entry;
  const games = character.games.map(g => g.title).join(' / ');
  const soon = entry.days > 0 && entry.days <= 3;

  return (
    <button
      type="button"
      onClick={onClick}
      className="home-birthday-row"
      data-today={highlight ? "true" : undefined}
      data-soon={soon ? "true" : undefined}
    >
      <span className="home-birthday-avatar">
        <CoverImage
          path={character.avatarPath}
          alt=""
          className="h-full w-full object-cover object-top"
          fallbackClassName="home-birthday-avatar-fallback"
          fallbackText={character.name.slice(0, 1)}
        />
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className="home-birthday-name">{character.name}</span>
        {games ? <span className="home-birthday-game">{games}</span> : null}
        {entry.observed ? <span className="home-birthday-note">平年于 3 月 1 日庆祝</span> : null}
      </span>
      <span className="home-birthday-meta">
        <span className="home-birthday-badge">{birthdayLabel(entry)}</span>
        <span className="home-birthday-date">{birthdayDate(character)}</span>
      </span>
    </button>
  );
}

export function BirthdayCard({ games }: { games: Game[] }) {
  // 只有收藏列表的身份（id / 外部 id）变化时才换 key；同一列表重渲染不触发重新订阅。
  const libraryKey = useMemo(() => JSON.stringify(games.map(g => [g.id, g.vndbId, g.bangumiId])), [games]);
  const { snapshot, error, starting, refresh, sync, cancel } = useBirthdays(libraryKey);
  const now = useLocalBirthdayDay();
  const [listOpen, setListOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const entries = useMemo(() => buildBirthdayEntries(snapshot?.characters ?? [], now), [snapshot?.characters, now]);
  const today = entries.filter(e => e.days === 0);
  const upcoming = entries.filter(e => e.days > 0);
  const shown = (today.length ? today : upcoming).slice(0, 3);
  const nextUpcoming = today.length > 0 ? upcoming[0] : undefined;
  const character = snapshot?.characters.find(c => c.id === selected);
  const p = snapshot?.progress;
  const failures = snapshot?.sync.filter(s => s.status === 'error').length ?? 0;
  const unmatched = snapshot?.sync.filter(s => s.status === 'unmatched').length ?? 0;
  const matched = (snapshot?.sync.length ?? 0) - unmatched;
  const unknown = snapshot?.characters.filter(c => !c.hidden && (!c.birthdayMonth || !c.birthdayDay)).length ?? 0;
  const hasKnownBirthday = snapshot?.characters.some(c => !c.hidden && c.birthdayMonth && c.birthdayDay) ?? false;
  const updateTimes = snapshot?.sync.flatMap(s => s.syncedAt ? [s.syncedAt] : []).sort() ?? [];
  const syncedAt = updateTimes[updateTimes.length - 1];
  const emptyText = !snapshot ? '正在读取角色生日…' : p?.running ? '正在获取角色资料，已有资料会陆续显示。'
    : !snapshot.enabled && snapshot.characters.length === 0 ? '记住故事里的相遇，也记住她们的生日。'
    : matched === 0 ? '先为游戏匹配 VNDB 或 Bangumi 资料，就能找到关联角色。'
    : failures > 0 && snapshot.characters.length === 0 ? '暂时无法获取角色资料，请检查网络后重试。'
    : snapshot.characters.some(c => c.hidden) && snapshot.characters.every(c => c.hidden) ? '角色都已隐藏，可在全部角色中恢复。'
    : unknown > 0 && !hasKnownBirthday ? `${unknown} 位角色的生日尚未明确，可在全部角色中补充。`
    : '未来 30 天内暂无角色生日。';

  return <>
    <section
      data-birthday-card
      aria-labelledby="home-birthday-heading"
      className="home-birthday-card min-w-0 overflow-hidden bg-card text-card-foreground"
    >
      <header className="home-birthday-header">
        <h2 id="home-birthday-heading" className="flex items-center gap-2 font-semibold">
          <GeometryIcon name="cake" />角色生日
        </h2>
        <button
          type="button"
          className="home-more shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setListOpen(true)}
        >
          全部角色<GeometryIcon name="arrow-left" className="size-3.5 rotate-180" />
        </button>
      </header>

      {shown.length > 0 ? (
        <div className="home-birthday-body">
          <div className="home-birthday-section-head">
            <span className="home-birthday-pill" data-active={today.length > 0 ? "true" : undefined}>
              {today.length ? '今日寿星' : '即将生日'}
            </span>
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {today.length ? `${today.length} 位 · 生日快乐` : `未来 30 天 · ${upcoming.length} 位`}
            </span>
          </div>

          <div className="home-birthday-list">
            {shown.map(entry => (
              <BirthdayCardRow
                key={entry.character.id}
                entry={entry}
                highlight={today.length > 0}
                onClick={() => setSelected(entry.character.id)}
              />
            ))}
          </div>

          {today.length > 3 ? (
            <button
              type="button"
              onClick={() => setListOpen(true)}
              className="home-birthday-expand"
            >
              查看今天全部 {today.length} 位寿星
              <GeometryIcon name="arrow-left" className="size-3.5 rotate-180" />
            </button>
          ) : null}

          {nextUpcoming ? (
            <button
              type="button"
              className="home-birthday-next"
              onClick={() => setSelected(nextUpcoming.character.id)}
            >
              <span className="home-birthday-next-avatar">
                <CoverImage
                  path={nextUpcoming.character.avatarPath}
                  alt=""
                  className="h-full w-full object-cover object-top"
                  fallbackClassName="home-birthday-avatar-fallback text-[11px]"
                  fallbackText={nextUpcoming.character.name.slice(0, 1)}
                />
              </span>
              <span className="min-w-0 flex-1 truncate">
                <span className="mr-1.5 text-muted-foreground">下一位</span>
                <span className="font-medium text-foreground">{nextUpcoming.character.name}</span>
              </span>
              <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">
                {birthdayDate(nextUpcoming.character)}
              </span>
            </button>
          ) : null}
        </div>
      ) : (
        <div className="home-birthday-empty">
          <span className="home-birthday-empty-emblem" aria-hidden="true">
            <GeometryIcon name="cake" />
          </span>
          <p className="max-w-[18rem] text-xs leading-relaxed text-muted-foreground">{emptyText}</p>
          {snapshot && !snapshot.enabled && !p?.running && matched > 0 ? (
            <Button size="sm" variant="outline" loading={starting} onClick={() => void sync(true)}>
              获取角色生日
            </Button>
          ) : null}
          {snapshot && unmatched > 0 && matched === 0 ? (
            <Button size="sm" variant="outline" onClick={() => setListOpen(true)}>
              查看待匹配作品
            </Button>
          ) : null}
        </div>
      )}

      <footer className="home-birthday-footer">
        {p?.running ? (
          <div className="space-y-2">
            <div className="flex min-w-0 items-center gap-2">
              <p role="status" className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground tabular-nums">
                {p.cancelling ? '正在取消…' : `同步 ${p.completed} / ${p.total}${p.current ? ` · ${p.current}` : ''}`}
              </p>
              <button
                type="button"
                disabled={p.cancelling}
                onClick={() => void cancel()}
                className="home-birthday-link shrink-0 disabled:opacity-50"
              >
                取消
              </button>
            </div>
            <div
              role="progressbar"
              aria-label="角色生日同步进度"
              aria-valuenow={p.completed}
              aria-valuemin={0}
              aria-valuemax={p.total}
              className="home-birthday-progress"
            >
              <div
                className="home-birthday-progress-fill"
                style={{ width: `${p.total ? p.completed / p.total * 100 : 0}%` }}
              />
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span className="min-w-0 truncate tabular-nums">
              {syncedAt ? `更新于 ${formatLocalDate(new Date(syncedAt))} · 本地缓存` : '生日资料来自 VNDB / Bangumi'}
            </span>
            {snapshot?.enabled || snapshot?.characters.length ? (
              <button
                type="button"
                disabled={starting || matched === 0}
                onClick={() => void sync(true)}
                className="home-birthday-link shrink-0 disabled:opacity-50"
              >
                {starting ? '准备中…' : '更新资料'}
              </button>
            ) : null}
          </div>
        )}
        {error || failures > 0 || p?.error ? (
          <p role="status" className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
            {error ?? (failures ? `${failures} 部作品同步失败，已有资料仍可查看。` : p?.error)}{' '}
            <button
              type="button"
              className="home-birthday-link hover:underline"
              onClick={() => { if (error) void refresh(); else setListOpen(true); }}
            >
              {error ? '重试' : '查看详情'}
            </button>
          </p>
        ) : null}
      </footer>
    </section>
    {character ? <BirthdayDetailDialog key={character.id} character={character} now={now} onChanged={refresh} onClose={() => setSelected(null)} onBack={listOpen ? () => setSelected(null) : undefined} />
      : listOpen && snapshot ? <BirthdayListDialog snapshot={snapshot} now={now} onChanged={refresh} onClose={() => setListOpen(false)} onSelect={setSelected} /> : null}
  </>;
}
