import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { useSocietyLogo } from "@/features/library/society-logo-store";
import { coverSrc } from "@/lib/asset";
import { cn } from "@/lib/utils";
import { formatPlayTime } from "@/types/game";
import type { GroupSummary } from "./api";
import { completionRate, initials, releaseSpan, sortGroups } from "./society-model";
import "./society-gallery.css";

const PAGE = 18;

type SortKey = "games" | "hours" | "name";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "games", label: "作品数" },
  { key: "hours", label: "总时长" },
  { key: "name", label: "名称" },
];

const METRICS = ["作品", "通关", "时长", "均分"] as const;

function LogoMark({ name }: { name: string }) {
  const { logo, loading } = useSocietyLogo(name);
  // A newly resolved path can still render after an older image failed.
  const [failedPath, setFailedPath] = useState<string | null>(null);
  const path = logo?.path ?? null;
  const showImage = Boolean(path) && failedPath !== path;

  return (
    <div aria-hidden="true" className="relative grid h-11 w-[5.25rem] shrink-0 place-items-center rounded-md border border-border/50 bg-muted/45">
      {showImage ? (
        <img
          key={path}
          src={coverSrc(path)}
          alt=""
          draggable={false}
          loading="lazy"
          onError={() => setFailedPath(path)}
          className="absolute inset-0 h-full w-full object-contain p-1"
        />
      ) : (
        <span className={cn("text-xs font-semibold text-muted-foreground", loading && "motion-safe:animate-pulse opacity-60")}>
          {initials(name)}
        </span>
      )}
    </div>
  );
}

function SocietyRow({ group }: { group: GroupSummary }) {
  const rate = completionRate(group);
  const span = releaseSpan(group.firstRelease, group.lastRelease);
  const values = [
    `${group.games} 部`,
    <>
      {Math.round(rate * 100)}%
      <span aria-hidden="true" className="mt-0.5 block h-0.5 w-10 max-w-full rounded-full bg-border">
        <span className="block h-full rounded-full bg-primary" style={{ width: `${rate * 100}%` }} />
      </span>
    </>,
    formatPlayTime(group.seconds),
    group.averageRating === null ? <><span aria-hidden="true">—</span><span className="sr-only">未评分</span></> : group.averageRating.toFixed(1),
  ];

  return (
    <li className="society-directory__row group relative px-3 py-2.5 transition-colors duration-160 hover:bg-accent/40 motion-reduce:transition-none">
      <div className="flex min-w-0 items-center gap-3">
        <LogoMark name={group.name} />
        <div className="min-w-0">
          <Link
            to={`/folders?society=${encodeURIComponent(group.name)}`}
            title={group.name}
            className={cn(
              "block text-sm font-semibold leading-5 group-hover:text-primary",
              "after:absolute after:inset-0 focus-visible:text-primary focus-visible:outline-none",
              "focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring",
            )}
          >
            <span className="line-clamp-2 [overflow-wrap:anywhere]">{group.name}</span>
          </Link>
          {span ? <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">{span}</p> : null}
        </div>
      </div>
      <dl className="society-directory__metrics min-w-0 text-xs">
        {METRICS.map((label, index) => (
          <div className="min-w-0" key={label}>
            <dt className="society-directory__metric-label text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums [overflow-wrap:anywhere]">{values[index]}</dd>
          </div>
        ))}
      </dl>
      <GeometryIcon name="arrow-left" className="society-directory__arrow size-3.5 rotate-180 text-muted-foreground group-hover:text-primary" />
    </li>
  );
}

export function SocietyGallery({ groups }: { groups: readonly GroupSummary[] }) {
  const [sort, setSort] = useState<SortKey>("games");
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => { setLimit(PAGE); }, [groups]);

  const sorted = useMemo(() => sortGroups(groups, sort), [groups, sort]);
  // Each mounted row can ask the serial logo resolver for an image.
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
    <div className="society-directory min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground tabular-nums">共 {groups.length} 个厂商</span>
        <div className="flex flex-wrap items-center gap-0.5 rounded-lg border border-border/60 bg-muted/30 p-0.5" role="group" aria-label="厂商排序">
          {SORTS.map((option) => (
            <Button
              key={option.key}
              type="button"
              size="sm"
              variant="ghost"
              aria-pressed={sort === option.key}
              onClick={() => setSort(option.key)}
              className="h-7 rounded-md px-2.5 text-muted-foreground shadow-none aria-pressed:bg-primary/10 aria-pressed:text-primary [.glass_&]:backdrop-blur-none"
            >
              {option.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="overflow-clip rounded-xl border border-border/70 bg-muted/10">
        <div aria-hidden="true" className="society-directory__row society-directory__header border-b border-border/60 bg-muted/25 px-3 py-2 text-xs font-medium text-muted-foreground">
          <span>厂商</span>
          <div className="society-directory__metrics">
            {METRICS.map((label) => <span key={label}>{label}</span>)}
          </div>
        </div>
        <ul aria-label="厂商档案" className="divide-y divide-border/60">
          {visible.map((group) => (
            <SocietyRow key={group.name} group={group} />
          ))}
        </ul>
      </div>
      {remaining > 0 ? (
        <div className="flex justify-center">
          <Button type="button" size="sm" variant="outline" onClick={() => setLimit((current) => current + PAGE)}>
            显示更多（还有 {remaining} 个）
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default SocietyGallery;
