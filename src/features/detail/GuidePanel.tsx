import { formatDateTime } from "../../lib/date-format.ts";
import { useTranslate } from "@/lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/features/io/io";
import { invoke } from "@/lib/logging";
import { useProtectedCover } from "@/lib/protected-cover";

export interface GuidePanelProps {
  gameId: number;
  twodfanId: string | null;
  /** Prefilled into the manual 2DFan search when the game is not bound yet. */
  gameTitle?: string;
  onBindSubject: (subjectId: string) => void;
  /** Clears the 2DFan binding; omitted callers fall back to onBindSubject(""). */
  onUnbindSubject?: () => void;
  onOpenUrl?: (url: string) => void;
}

/**
 * Cross-tab cache (keep-alive) for the guide panel.
 *
 * GameDetailPage unmounts the guide tab whenever another tab is opened. Without
 * this cache every return trip threw away the loaded topic list, the expanded
 * post and the scroll position. Keyed by gameId (and subject for bound data)
 * so stale data never leaks between games.
 */
interface BoundTopicsSnapshot {
  topics: TwodfanTopic[];
  loading: boolean;
  error: string;
  openTopicId: number | null;
  content: TwodfanTopicContent | null;
  contentLoading: boolean;
  contentError: string;
  scrollTop: number;
}
interface SubjectSearchSnapshot {
  query: string;
  searching: boolean;
  searched: boolean;
  results: TwodfanCandidate[];
  error: string;
  autoState: "running" | "bound" | "skipped";
  autoReason: string;
  autoUnreachable: boolean;
  /** Bound data is tied to this subject; the list is reused until it changes. */
  boundSubject: string | null;
}
const boundTopicsCache = new Map<string, BoundTopicsSnapshot>();
const subjectSearchCache = new Map<number, SubjectSearchSnapshot>();
const BOUND_TOPICS_CACHE_LIMIT = 12;
const SUBJECT_SEARCH_CACHE_LIMIT = 12;

function rememberBoundTopics(key: string, snapshot: BoundTopicsSnapshot): void {
  boundTopicsCache.delete(key);
  boundTopicsCache.set(key, snapshot);
  while (boundTopicsCache.size > BOUND_TOPICS_CACHE_LIMIT) {
    const oldest = boundTopicsCache.keys().next().value;
    if (oldest === undefined) break;
    boundTopicsCache.delete(oldest);
  }
}

function rememberSubjectSearch(gameId: number, snapshot: SubjectSearchSnapshot): void {
  subjectSearchCache.delete(gameId);
  subjectSearchCache.set(gameId, snapshot);
  while (subjectSearchCache.size > SUBJECT_SEARCH_CACHE_LIMIT) {
    const oldest = subjectSearchCache.keys().next().value;
    if (oldest === undefined) break;
    subjectSearchCache.delete(oldest);
  }
}

/** Test-only: forget every cached guide snapshot. */
export function resetGuidePanelCacheForTests(): void {
  boundTopicsCache.clear();
  subjectSearchCache.clear();
}

/** One 2DFan topic as listed for a bound subject. */
interface TwodfanTopic {
  topicId: number;
  kind: string | null;
  title: string;
  author: string | null;
  publishedAt: string | null;
  url: string;
}

type TopicBlockKind = "paragraph" | "line" | "table" | "image" | "heading";

/**
 * One rendered piece of a topic body.
 *
 * Every payload field is optional: the scraper emits `text` for prose blocks,
 * `src` for images and `rows` for tables, so each kind has to tolerate the
 * other two being absent.
 */
interface TopicBlock {
  kind: TopicBlockKind;
  text?: string | null;
  src?: string | null;
  rows?: string[][] | null;
}

interface TwodfanTopicContent {
  topicId: number;
  title: string;
  author: string | null;
  publishedAt: string | null;
  url: string;
  pageCount: number;
  blocks: TopicBlock[];
}

interface TwodfanCandidate {
  externalId: string;
  title: string;
  originalTitle: string | null;
  releaseDate: string | null;
  coverUrl: string | null;
}

interface TwodfanSearchResult {
  candidates: TwodfanCandidate[];
}

/** Reply from `twodfan_autobind`. */
interface AutobindResult {
  subjectId: string | null;
  title: string | null;
  reason: string | null;
  /** True when 2DFan could not be reached at all, rather than "no match". */
  transportError?: boolean;
}

/**
 * Shown whenever a 2DFan request fails outright.
 *
 * 2DFan is frequently unreachable from mainland networks, and the failure looks
 * identical to "the title has no match", so the user needs the one action that
 * actually helps: retry behind a proxy.
 */
function ProxyHint() {
  const t = useTranslate();
  return (
    <p className="text-[11px] leading-relaxed text-muted-foreground">{t("guide.ifSearchesKeepFailingTryA")} </p>
  );
}

/** `author · publishedAt`, omitting whichever side is missing. */
function topicMeta(item: { author: string | null; publishedAt: string | null }): string {
  const author = item.author?.trim() ?? "";
  const published = item.publishedAt ? formatTimestamp(item.publishedAt) : "";
  return [author, published].filter(part => part.length > 0).join(" · ");
}

/**
 * Reformat a scraped timestamp for display.
 *
 * 2DFan sometimes yields a bare date (`2024-05-01`) and sometimes a full ISO
 * instant; only the latter is re-formatted, so a date-only value never gains a
 * bogus midnight-plus-timezone clock time.
 */
function formatTimestamp(value: string): string {
  if (!value.includes("T") && !value.includes(":")) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : formatDateTime(date, { hour12: false });
}

export function GuidePanel({ gameId, twodfanId, gameTitle, onBindSubject, onUnbindSubject, onOpenUrl }: GuidePanelProps) {
  const t = useTranslate();
  const [rebinding, setRebinding] = useState(false);
  // A different game (or a changed binding) always leaves the "change binding"
  // search view, so stale bound data never shows under a new subject.
  useEffect(() => { setRebinding(false); }, [gameId, twodfanId]);
  const unbind = () => {
    // A fresh, unbound game should start from its prefilled title, not from
    // whatever was searched before the old binding.
    subjectSearchCache.delete(gameId);
    if (onUnbindSubject) onUnbindSubject();
    else onBindSubject("");
  };
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("guide.item2dfanGuides")}</CardTitle>
      </CardHeader>
      <CardContent>
        {twodfanId && !rebinding
          ? <BoundTopics
              key={`${gameId}:${twodfanId}`}
              gameId={gameId}
              subjectId={twodfanId}
              onOpenUrl={onOpenUrl}
              onChangeBinding={() => setRebinding(true)}
              onUnbind={unbind}
            />
          : <SubjectSearch
              key={gameId}
              gameId={gameId}
              defaultQuery={gameTitle ?? ""}
              onBindSubject={subjectId => { setRebinding(false); onBindSubject(subjectId); }}
              onCancelRebind={twodfanId && rebinding ? () => setRebinding(false) : undefined}
            />}
      </CardContent>
    </Card>
  );
}

interface BoundTopicsProps {
  gameId: number;
  subjectId: string;
  onChangeBinding: () => void;
  onUnbind: () => void;
  onOpenUrl?: (url: string) => void;
}

/** Bound subject: the topic list, with the body of one topic expanded inline. */
function BoundTopics({ gameId, subjectId, onChangeBinding, onUnbind, onOpenUrl }: BoundTopicsProps) {
  const t = useTranslate();
  const cacheKey = `${gameId}:${subjectId}`;
  const [restored] = useState(() => boundTopicsCache.get(cacheKey) ?? null);
  const [confirmUnbind, setConfirmUnbind] = useState(false);
  const [topics, setTopics] = useState<TwodfanTopic[]>(restored?.topics ?? []);
  const [loading, setLoading] = useState(restored ? restored.loading : true);
  const [error, setError] = useState(restored?.error ?? "");
  const [openTopicId, setOpenTopicId] = useState<number | null>(restored?.openTopicId ?? null);
  const [content, setContent] = useState<TwodfanTopicContent | null>(restored?.content ?? null);
  const [contentLoading, setContentLoading] = useState(restored?.contentLoading ?? false);
  const [contentError, setContentError] = useState(restored?.contentError ?? "");
  const alive = useRef(false);
  const listVersion = useRef(0);
  const contentVersion = useRef(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // Latest snapshot, mirrored on every state change so the unmount cleanup can
  // store it synchronously (state is frozen in the cleanup closure).
  const latestRef = useRef<BoundTopicsSnapshot>({
    topics: restored?.topics ?? [],
    loading: restored ? restored.loading : true,
    error: restored?.error ?? "",
    openTopicId: restored?.openTopicId ?? null,
    content: restored?.content ?? null,
    contentLoading: restored?.contentLoading ?? false,
    contentError: restored?.contentError ?? "",
    scrollTop: restored?.scrollTop ?? 0,
  });
  latestRef.current = { ...latestRef.current, topics, loading, error, openTopicId, content, contentLoading, contentError };

  const loadTopics = useCallback(async (): Promise<void> => {
    const version = ++listVersion.current;
    setLoading(true);
    setError("");
    try {
      const list = await invoke<TwodfanTopic[]>("twodfan_topics_list", { gameId });
      if (alive.current && listVersion.current === version) setTopics(Array.isArray(list) ? list : []);
    } catch (cause) {
      if (alive.current && listVersion.current === version) { setTopics([]); setError(errorMessage(cause)); }
    } finally {
      if (alive.current && listVersion.current === version) setLoading(false);
    }
  }, [gameId]);

  const loadContent = useCallback(async (topicId: number): Promise<void> => {
    const version = ++contentVersion.current;
    setContentLoading(true);
    setContentError("");
    setContent(null);
    try {
      const read = await invoke<TwodfanTopicContent>("twodfan_topic_read", { topicId });
      if (contentVersion.current === version) {
        setContent(read);
        // Cache the body even if the user already hopped to another tab: the
        // request is still for this game's subject and is reused on return.
        latestRef.current = { ...latestRef.current, content: read, contentError: "" };
        rememberBoundTopics(cacheKey, { ...latestRef.current, contentLoading: false });
      }
    } catch (cause) {
      if (alive.current && contentVersion.current === version) setContentError(errorMessage(cause));
    } finally {
      if (alive.current && contentVersion.current === version) setContentLoading(false);
    }
  }, [cacheKey]);

  useEffect(() => {
    const aliveRef = alive;
    const listRef = listVersion;
    const cacheKeyRef = cacheKey;
    aliveRef.current = true;
    // Cached topics stay on screen while the list refreshes in the background.
    void loadTopics();
    return () => {
      aliveRef.current = false;
      listRef.current++;
      // Only the list request is cancelled on unmount; an in-flight body read
      // is allowed to finish and land in the cache. Read the ref at unmount
      // time (not the snapshot captured at mount) so later loads and scrolls
      // are what gets kept.
      rememberBoundTopics(cacheKeyRef, { ...latestRef.current, loading: false });
    };
  }, [loadTopics, cacheKey]);

  useEffect(() => {
    // The page scrolls in GameDetailPage's [data-detail-scroll] container, not
    // inside the panel; remember and restore that container's offset so
    // returning to the guide tab lands where the reader left off.
    const node = rootRef.current;
    const scroller = node?.closest<HTMLElement>("[data-detail-scroll]");
    if (!node || !scroller) return;
    if (restored && restored.scrollTop > 0) scroller.scrollTop = restored.scrollTop;
    const onScroll = () => { latestRef.current = { ...latestRef.current, scrollTop: scroller.scrollTop }; };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [restored]);

  function toggleTopic(topicId: number): void {
    if (openTopicId === topicId) {
      contentVersion.current++;
      setOpenTopicId(null);
      setContent(null);
      setContentError("");
      setContentLoading(false);
      return;
    }
    if (content && content.topicId === topicId) {
      // Back to the post already in memory — no second network round trip.
      contentVersion.current++;
      setOpenTopicId(topicId);
      setContentError("");
      setContentLoading(false);
      return;
    }
    setOpenTopicId(topicId);
    if (content && content.topicId !== topicId) setContent(null);
    void loadContent(topicId);
  }

  return (
    <div
      ref={rootRef}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">{t("guide.selectAGuideFrom2DFanTo")}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" onClick={onChangeBinding}>{t("guide.changeBinding")}</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setConfirmUnbind(true)}>{t("guide.unbind")}</Button>
          <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void loadTopics()}>{t("common.refresh")}</Button>
        </div>
      </div>
      {confirmUnbind ? (
        <div role="alertdialog" aria-label={t("guide.unbindConfirmTitle")} className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2">
          <p className="text-xs leading-relaxed">{t("guide.unbindConfirmDescription")}</p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmUnbind(false)}>{t("common.cancel")}</Button>
            <Button type="button" size="sm" variant="destructive" onClick={() => { setConfirmUnbind(false); onUnbind(); }}>{t("guide.unbind")}</Button>
          </div>
        </div>
      ) : null}
      {loading && topics.length === 0 ? <TopicListSkeleton /> : null}
      {!loading && error ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="break-all text-xs leading-relaxed text-destructive">{error}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void loadTopics()}>{t("common.retry")}</Button>
        </div>
      ) : null}
      {!loading && error ? <ProxyHint /> : null}
      {!loading && !error && topics.length === 0 ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{t("guide.noGuidesForThisGameOn")}</p>
      ) : null}
      {!error && topics.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {topics.map(topic => {
            const expanded = openTopicId === topic.topicId;
            const meta = topicMeta(topic);
            return (
              <li key={topic.topicId} className="rounded-lg border border-border">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => toggleTopic(topic.topicId)}
                  className="flex w-full flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-left tap hover:bg-accent"
                >
                  {topic.kind ? <Badge variant="secondary">{topic.kind}</Badge> : null}
                  <span className="min-w-0 flex-1 break-words text-sm font-medium">{topic.title}</span>
                  {meta ? <span className="text-[11px] text-muted-foreground">{meta}</span> : null}
                </button>
                {expanded ? (
                  <div className="border-t border-border px-3 py-3">
                    {contentLoading ? <p role="status" className="text-xs text-muted-foreground">{t("guide.loadingPost")}</p> : null}
                    {contentError ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <p role="alert" className="break-all text-xs leading-relaxed text-destructive">{contentError}</p>
                        <Button type="button" size="sm" variant="outline" onClick={() => void loadContent(topic.topicId)}>{t("common.retry")}</Button>
                      </div>
                    ) : null}
                    {contentError ? <ProxyHint /> : null}
                    {content && !contentLoading ? (
                      <div className="flex flex-col gap-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-[11px] text-muted-foreground">
                            {[topicMeta(content), content.pageCount > 0 ? t("guide.pages", { count: content.pageCount }) : ""].filter(part => part.length > 0).join(" · ")}
                          </p>
                          {onOpenUrl ? (
                            <Button type="button" size="sm" variant="ghost" onClick={() => onOpenUrl?.(content.url)}>{t("guide.openOn2DFan")}</Button>
                          ) : null}
                        </div>
                        <TopicBlocks blocks={content.blocks ?? []} />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

interface SubjectSearchProps {
  gameId: number;
  /** Prefilled into the search box on first mount (the game's own title). */
  defaultQuery?: string;
  onBindSubject: (subjectId: string) => void;
  /** Present while replacing an existing binding: returns to the topic list. */
  onCancelRebind?: () => void;
}

/**
 * Unbound game: try to bind automatically, then fall back to a manual search.
 *
 * The automatic attempt runs once per mount. It is deliberately silent about
 * progress beyond one status line — when 2DFan is unreachable the command
 * returns a reason and the manual search stays available, which is the only
 * thing the user can act on anyway.
 */
function SubjectSearch({ gameId, defaultQuery = "", onBindSubject, onCancelRebind }: SubjectSearchProps) {
  const t = useTranslate();
  // Restore the last manual search for this game (kept alive across tab
  // switches). A snapshot taken after a successful bind is ignored, otherwise
  // an unbind would resurrect the old "bound" state.
  const [restored] = useState<SubjectSearchSnapshot | null>(() => {
    const cached = subjectSearchCache.get(gameId);
    return cached && !cached.boundSubject ? cached : null;
  });
  const [query, setQuery] = useState(restored ? restored.query : defaultQuery);
  const [searching, setSearching] = useState(restored?.searching ?? false);
  const [searched, setSearched] = useState(restored?.searched ?? false);
  const [results, setResults] = useState<TwodfanCandidate[]>(restored?.results ?? []);
  const [error, setError] = useState(restored?.error ?? "");
  const [autoState, setAutoState] = useState<"running" | "bound" | "skipped">(restored?.autoState ?? "running");
  const [autoReason, setAutoReason] = useState(restored?.autoReason ?? "");
  const [autoUnreachable, setAutoUnreachable] = useState(restored?.autoUnreachable ?? false);
  const alive = useRef(false);
  const searchVersion = useRef(0);
  const boundSubjectRef = useRef<string | null>(null);

  useEffect(() => {
    // Capture the ref objects: the cleanup only needs the identity, and the rule
    // cannot tell a counter bump from a DOM node read. `useRef` never swaps the
    // object, so the captured pair is the same ref the render reads.
    const aliveRef = alive;
    const versionRef = searchVersion;
    aliveRef.current = true;
    return () => { aliveRef.current = false; versionRef.current++; };
  }, []);

  useEffect(() => {
    rememberSubjectSearch(gameId, {
      query, searching, searched, results, error, autoState, autoReason, autoUnreachable,
      boundSubject: boundSubjectRef.current,
    });
  }, [gameId, query, searching, searched, results, error, autoState, autoReason, autoUnreachable]);

  useEffect(() => {
    // Already tried during a previous visit: keep that outcome instead of
    // asking 2DFan again on every tab switch (a manual retry stays available).
    if (restored) return;
    let current = true;
    void (async () => {
      try {
        const result = await invoke<AutobindResult>("twodfan_autobind", { gameId });
        if (!current || !alive.current) return;
        if (result.subjectId) {
          setAutoState("bound");
          boundSubjectRef.current = result.subjectId;
          onBindSubject(result.subjectId);
          return;
        }
        setAutoState("skipped");
        setAutoReason(result.reason ?? "");
        setAutoUnreachable(result.transportError === true);
      } catch (cause) {
        if (!current || !alive.current) return;
        setAutoState("skipped");
        setAutoReason(errorMessage(cause));
        setAutoUnreachable(true);
      }
    })();
    return () => { current = false; };
  }, [gameId, onBindSubject, restored]);

  /** Re-run auto-binding on demand, ignoring the cooldown a previous miss set. */
  const retryAutobind = useCallback(async (): Promise<void> => {
    setAutoState("running");
    setAutoReason("");
    setAutoUnreachable(false);
    try {
      const result = await invoke<AutobindResult>("twodfan_autobind", { gameId, force: true });
      if (!alive.current) return;
      if (result.subjectId) {
        setAutoState("bound");
        boundSubjectRef.current = result.subjectId;
        onBindSubject(result.subjectId);
        return;
      }
      setAutoState("skipped");
      setAutoReason(result.reason ?? "");
      setAutoUnreachable(result.transportError === true);
    } catch (cause) {
      if (!alive.current) return;
      setAutoState("skipped");
      setAutoReason(errorMessage(cause));
      setAutoUnreachable(true);
    }
  }, [gameId, onBindSubject]);

  const search = useCallback(async (): Promise<void> => {
    const keyword = query.trim();
    if (!keyword) return;
    const version = ++searchVersion.current;
    setSearching(true);
    setError("");
    try {
      const result = await invoke<TwodfanSearchResult>("metadata_search", { query: keyword, sources: ["2dfan"], limit: 10 });
      if (alive.current && searchVersion.current === version) {
        setResults(Array.isArray(result?.candidates) ? result.candidates : []);
        setSearched(true);
      }
    } catch (cause) {
      if (alive.current && searchVersion.current === version) {
        setResults([]);
        setSearched(true);
        setError(errorMessage(cause));
      }
    } finally {
      if (alive.current && searchVersion.current === version) setSearching(false);
    }
  }, [query]);

  const trimmed = query.trim();
  return (
    <div className="flex flex-col gap-3">
      {onCancelRebind ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
          <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">{t("guide.pickANewSubjectOr")}</p>
          <Button type="button" size="sm" variant="ghost" onClick={onCancelRebind}>{t("guide.backToCurrentBinding")}</Button>
        </div>
      ) : null}
      {autoState === "running" ? (
        <p role="status" className="text-xs leading-relaxed text-muted-foreground">{t("guide.findingAMatchOn2DFan")}</p>
      ) : null}
      {autoState === "skipped" ? (
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 break-all text-xs leading-relaxed text-muted-foreground">
              {autoReason || t("guide.noAutomaticMatchOn2DFan")}{t("guide.youCanAlsoSearchAndLink")} </p>
            <Button type="button" size="sm" variant="outline" onClick={() => void retryAutobind()}>{t("guide.matchAgain")}</Button>
          </div>
          {autoUnreachable ? <ProxyHint /> : null}
        </div>
      ) : null}
      <p className="text-xs leading-relaxed text-muted-foreground">{t("guide.searchForATitleOn2DFan")}</p>
      <form className="flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); void search(); }}>
        <Input
          className="w-auto min-w-0 flex-1"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={t("guide.enterATitleOn2DFan")}
          aria-label={t("guide.item2dfanTitle")}
        />
        <Button type="submit" size="sm" loading={searching} disabled={!trimmed}>{t("common.search")}</Button>
      </form>
      {searching ? <p role="status" className="text-xs text-muted-foreground">{t("guide.searching2DFan")}</p> : null}
      {error ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="break-all text-xs leading-relaxed text-destructive">{error}</p>
          <Button type="button" size="sm" variant="outline" disabled={!trimmed || searching} onClick={() => void search()}>{t("common.retry")}</Button>
        </div>
      ) : null}
      {error ? <ProxyHint /> : null}
      {!searching && searched && !error && results.length === 0 ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{t("guide.noMatchOn2DFanTryAnother")}</p>
      ) : null}
      {results.length > 0 ? (
        <>
          <ul className="flex max-h-72 flex-col gap-1.5 overflow-y-auto pr-1">
            {results.map(candidate => (
              <li key={candidate.externalId}>
                <button
                  type="button"
                  onClick={() => {
                    // Remember the target before the parent rebinds: the cache
                    // snapshot written on unmount must not be restored later.
                    boundSubjectRef.current = candidate.externalId;
                    rememberSubjectSearch(gameId, {
                      query, searching: false, searched, results, error, autoState, autoReason, autoUnreachable,
                      boundSubject: candidate.externalId,
                    });
                    onBindSubject(candidate.externalId);
                  }}
                  className="flex w-full flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-left tap hover:border-primary/50 hover:bg-accent"
                >
                  <span className="min-w-0 flex-1 break-words text-sm font-medium">{candidate.title}</span>
                  {candidate.releaseDate ? <span className="text-[11px] text-muted-foreground">{candidate.releaseDate}</span> : null}
                </button>
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-muted-foreground">{t("guide.selectAResultToLinkIt")}</p>
        </>
      ) : null}
    </div>
  );
}

/** Renders the parsed body blocks of one topic. */
function TopicBlocks({ blocks }: { blocks: TopicBlock[] }) {
  const t = useTranslate();
  if (blocks.length === 0) {
    return <p className="text-xs text-muted-foreground">{t("guide.thisPostHasNoTextTo")}</p>;
  }
  return (
    <div className="flex flex-col gap-2 text-sm leading-relaxed">
      {blocks.map((block, index) => <TopicBlockView key={index} block={block} />)}
    </div>
  );
}

function TopicBlockView({ block }: { block: TopicBlock }) {
  switch (block.kind) {
    case "paragraph":
      return <p className="break-words">{block.text ?? ""}</p>;
    case "heading":
      return <p className="break-words text-sm font-semibold">{block.text ?? ""}</p>;
    case "line":
      return <p className="my-0.5 break-words">{block.text ?? ""}</p>;
    case "image":
      return <BlockImage src={block.src ?? null} />;
    case "table":
      return <BlockTable rows={block.rows ?? null} />;
    default:
      // Unknown kinds are dropped rather than rendered as raw markup.
      return null;
  }
}

/** 2DFan's CDN needs its site as Referer, so images go through the local cache. */
function BlockImage({ src }: { src: string | null }) {
  const t = useTranslate();
  const resolved = useProtectedCover(src ?? undefined);
  if (!resolved.src) {
    return <p className="text-xs text-muted-foreground">{resolved.pending ? t("guide.loadingImage") : t("guide.couldNotDisplayImage")}</p>;
  }
  return <img src={resolved.src} alt={t("guide.postImage")} loading="lazy" className="max-w-full rounded" />;
}

/** First row is the header; the rest are body rows. */
function BlockTable({ rows }: { rows: string[][] | null }) {
  if (!rows || rows.length === 0) return null;
  const [head, ...body] = rows;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr>
            {head.map((cell, index) => (
              <th key={index} className="border border-border px-2 py-1 text-left font-medium">{cell}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="border border-border px-2 py-1 align-top">{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TopicListSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-2">
      {[0, 1, 2].map(index => (
        <div key={index} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2.5">
          <Skeleton className="h-5 w-12 rounded-full" />
          <Skeleton className="h-3.5 flex-1" />
          <Skeleton className="h-3 w-20" />
        </div>
      ))}
    </div>
  );
}
