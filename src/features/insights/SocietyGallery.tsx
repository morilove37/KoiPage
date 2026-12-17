import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { useSocietyLogo } from "@/features/library/society-logo-store";
import { coverSrc } from "@/lib/asset";
import { cn } from "@/lib/utils";
import { useTranslate } from "@/lib/i18n";
import { formatPlayTime } from "@/types/game";
import type { GroupSummary } from "./api";
import { completionRate, galleryPage, initials, ratedCount, releaseSpan, searchGroups, sortGroups, SOCIETY_PAGE_SIZE } from "./society-model";
import "./society-gallery.css";

const PAGE = SOCIETY_PAGE_SIZE;

type SortKey = "games" | "hours" | "rating" | "name";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "games", label: "insights.society.sort.games" },
  { key: "hours", label: "insights.society.sort.hours" },
  { key: "rating", label: "insights.society.sort.rating" },
  { key: "name", label: "insights.society.sort.name" },
];

const METRICS: { key: string; label: string }[] = [
  { key: "games", label: "insights.society.column.games" },
  { key: "completed", label: "insights.society.column.completed" },
  { key: "time", label: "insights.society.column.time" },
  { key: "rating", label: "insights.society.column.rating" },
];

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
  const t = useTranslate();
  const rate = completionRate(group);
  const span = releaseSpan(group.firstRelease, group.lastRelease);
  const rating = typeof group.averageRating === "number" && Number.isFinite(group.averageRating)
    ? group.averageRating
    : null;
  const values = [
    t("insights.society.gamesUnit", { count: group.games }),
    <>
      {Math.round(rate * 100)}%
      <span aria-hidden="true" className="mt-0.5 block h-0.5 w-10 max-w-full rounded-full bg-border">
        <span className="block h-full rounded-full bg-primary" style={{ width: `${rate * 100}%` }} />
      </span>
    </>,
    formatPlayTime(group.seconds),
    rating === null ? <><span aria-hidden="true">—</span><span className="sr-only">{t("insights.society.unrated")}</span></> : rating.toFixed(1),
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
        {METRICS.map((metric, index) => (
          <div className="min-w-0" key={metric.key}>
            <dt className="society-directory__metric-label text-muted-foreground">{t(metric.label)}</dt>
            <dd className="font-medium tabular-nums [overflow-wrap:anywhere]">{values[index]}</dd>
          </div>
        ))}
      </dl>
      <GeometryIcon name="arrow-left" className="society-directory__arrow size-3.5 rotate-180 text-muted-foreground group-hover:text-primary" />
    </li>
  );
}

export function SocietyGallery({ groups }: { groups: readonly GroupSummary[] }) {
  const t = useTranslate();
  const [sort, setSort] = useState<SortKey>("games");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);

  // A new result set, search term or order starts from the first page again;
  // otherwise "继续查看" would jump to an arbitrary offset in the new ordering.
  useEffect(() => { setLimit(PAGE); }, [groups, query, sort]);

  const matched = useMemo(() => searchGroups(groups, query), [groups, query]);
  const sorted = useMemo(() => sortGroups(matched, sort), [matched, sort]);
  // Rated societies first, unrated ones last (see sortGroups). The count lets
  // the header say how many of the matches actually carry a score.
  const rated = useMemo(() => ratedCount(matched), [matched]);
  // Each mounted row can ask the serial logo resolver for an image.
  const { visible, remaining } = useMemo(() => galleryPage(sorted, limit), [sorted, limit]);
  const trimmed = query.trim();
  const searching = trimmed !== "";

  if (groups.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {t("insights.society.empty")}
      </p>
    );
  }

  return (
    <div className="society-directory min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
          {searching
            ? t("insights.society.countFiltered", { found: matched.length, total: groups.length })
            : t("insights.society.count", { count: groups.length })}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("insights.society.searchPlaceholder")}
              aria-label={t("insights.society.searchLabel")}
              className="h-8 w-44 rounded-lg border border-border/60 bg-background/60 pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:w-52"
            />
            <GeometryIcon name="search" aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            {searching ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={t("insights.society.clearSearch")}
                title={t("insights.society.clearSearch")}
                className="absolute right-1.5 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <GeometryIcon name="close" aria-hidden="true" className="size-3" />
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-0.5 rounded-lg border border-border/60 bg-muted/30 p-0.5" role="group" aria-label={t("insights.society.sortLabel")}>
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
                {t(option.label)}
              </Button>
            ))}
          </div>
        </div>
      </div>

      {sort === "rating" && sorted.length > 0 ? (
        <p className="text-[11px] text-muted-foreground">{t("insights.society.ratingHint", { rated, total: sorted.length })}</p>
      ) : null}

      {sorted.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border/70 px-4 py-6 text-center text-xs text-muted-foreground">
          <p>{t("insights.society.noMatch", { query: trimmed })}</p>
          <Button type="button" size="sm" variant="outline" className="mt-3 h-7 text-xs" onClick={() => setQuery("")}>
            {t("insights.society.showAll")}
          </Button>
        </div>
      ) : (
        <>
          <div className="overflow-clip rounded-xl border border-border/70 bg-muted/10">
            <div aria-hidden="true" className="society-directory__row society-directory__header border-b border-border/60 bg-muted/25 px-3 py-2 text-xs font-medium text-muted-foreground">
              <span>{t("insights.society.column.publisher")}</span>
              <div className="society-directory__metrics">
                {METRICS.map((metric) => <span key={metric.key}>{t(metric.label)}</span>)}
              </div>
            </div>
            <ul aria-label={t("insights.society.listLabel")} className="divide-y divide-border/60">
              {visible.map((group) => (
                <SocietyRow key={group.name} group={group} />
              ))}
            </ul>
          </div>
          {remaining > 0 ? (
            <div className="flex justify-center">
              <Button type="button" size="sm" variant="outline" onClick={() => setLimit((current) => current + PAGE)}>
                {t("insights.society.more", { remaining })}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

export default SocietyGallery;
