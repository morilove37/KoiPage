import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { coverSrc } from "@/lib/asset";
import { cn } from "@/lib/utils";
import { useSocietyLogo } from "@/features/library/society-logo-store";
import type { GroupSummary } from "./api";
import { completionRate, initials, releaseSpan, sortGroups } from "./society-model";

/** Cards requested on first paint; each "show more" adds the same amount. */
const PAGE = 18;

type SortKey = "games" | "hours" | "name";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "games", label: "作品数" },
  { key: "hours", label: "总时长" },
  { key: "name", label: "名称" },
];

/** Same wording as `formatPlayTime`, duplicated so the card stays self-contained. */
function duration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 分钟";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
  return `${minutes} 分钟`;
}

function percent(value: number): number {
  return Math.round(value * 100);
}

/**
 * The society's own logo, or a two-letter badge while it is missing.
 *
 * `useSocietyLogo` may hit the network through the backend's serial resolver,
 * so this component is only ever mounted for cards that are actually rendered.
 *
 * 容器压到 40px 高（`h-10`）是为了让超宽横幅型 Logo（实测最宽 1428×608，
 * 宽高比约 2.35:1）在卡片里完整可见。
 *
 * 图片用**固定** `h-9`（36px）+ `w-auto`，不用 `h-full`：容器是 flex/grid 时，
 * 百分比高度在 auto 行里会退化成图片的固有高度（实测 250px 的正方形 Logo 直接
 * 撑出容器，再被 `overflow-hidden` 裁掉上下一大半）。固定高度加上 `w-auto` 和
 * `object-contain`，宽高比任何一端都不会被压变形，也不会被裁。
 */
function LogoMark({ name }: { name: string }) {
  const { logo, loading } = useSocietyLogo(name);
  // Remember which path failed, not merely "something failed": a late lookup
  // that finally resolves a logo must still get its chance to render.
  const [failedPath, setFailedPath] = useState<string | null>(null);
  const path = logo?.path ?? null;
  const showImage = Boolean(path) && failedPath !== path;

  return (
    <div className={cn("h-10 w-full overflow-hidden rounded-md bg-muted/60", "flex items-center justify-center px-2 py-0.5")}>
      {showImage ? (
        <img
          key={path}
          src={coverSrc(path)}
          alt=""
          draggable={false}
          loading="lazy"
          onError={() => setFailedPath(path)}
          className="h-9 w-auto max-w-full object-contain"
        />
      ) : (
        <span
          aria-hidden="true"
          className={cn("text-xs font-semibold text-muted-foreground", loading && "animate-pulse opacity-60")}
        >
          {initials(name)}
        </span>
      )}
    </div>
  );
}

function SocietyCard({ group, onOpen }: { group: GroupSummary; onOpen: (name: string) => void }) {
  const rate = completionRate(group);
  const span = releaseSpan(group.firstRelease, group.lastRelease);
  return (
    <button
      type="button"
      onClick={() => onOpen(group.name)}
      title={group.name}
      className={cn(
        "flex w-full flex-col gap-2.5 rounded-lg border border-border bg-card p-3 text-left",
        "transition hover:border-primary/40 hover:bg-accent/40",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
    >
      <LogoMark name={group.name} />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{group.name}</p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {group.games} 部作品 · 通关 {percent(rate)}%
        </p>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className="h-full rounded-full bg-primary" style={{ width: `${rate * 100}%` }} />
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
        <span>{duration(group.seconds)}</span>
        {group.averageRating !== null ? (
          <>
            <span aria-hidden="true">·</span>
            <span>平均 {group.averageRating.toFixed(1)} 分</span>
          </>
        ) : null}
        {span ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{span}</span>
          </>
        ) : null}
      </div>
    </button>
  );
}

/**
 * Developer roll-up as a card grid of society logos.
 *
 * Cards are paginated rather than virtualised: every mounted card asks the
 * backend for a logo, and that resolver is serial, so 60 simultaneous lookups
 * would queue behind each other and stall the panel.
 */
export function SocietyGallery({ groups, onOpen }: { groups: readonly GroupSummary[]; onOpen: (name: string) => void }) {
  const [sort, setSort] = useState<SortKey>("games");
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => { setLimit(PAGE); }, [groups]);

  const sorted = useMemo(() => sortGroups(groups, sort), [groups, sort]);
  const visible = sorted.slice(0, limit);
  const remaining = Math.max(0, sorted.length - visible.length);

  if (groups.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        还没有厂商数据。给游戏补上开发商后，这里会按厂商汇总。
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">共 {groups.length} 个厂商</span>
        <div className="flex items-center gap-1" role="group" aria-label="排序方式">
          {SORTS.map((option) => (
            <Button
              key={option.key}
              size="sm"
              variant={sort === option.key ? "outline" : "ghost"}
              aria-pressed={sort === option.key}
              onClick={() => setSort(option.key)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="max-h-[32rem] overflow-y-auto pr-1">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((group) => (
            <SocietyCard key={group.name} group={group} onOpen={onOpen} />
          ))}
        </div>
        {remaining > 0 ? (
          <div className="mt-3 flex justify-center">
            <Button size="sm" variant="ghost" onClick={() => setLimit((current) => current + PAGE)}>
              显示更多（还有 {remaining} 个）
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default SocietyGallery;
