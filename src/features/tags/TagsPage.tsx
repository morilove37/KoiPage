/**
 * i18n 状态：页面标题、统计摘要、搜索区（含 placeholder / aria-label / 模式切换）、
 * 多选工具条、新建与空态、表头与行内按钮、展开面板说明、删除确认框、以及所有
 * 由页面自己生成的 toast 都已接入 `t()`。
 * 仍保留中文的部分：标签名本身（由 `useLocalizedTags` 的离线词典翻译，与界面
 * 语言是两套机制），以及后端抛出的错误消息（`cause.message` 原样透出）。
 */
import { useToast } from '@/components/Toast';
import { useCallback, useEffect, memo, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { GeometryIcon } from "@/components/ui/geometry-icon";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useTranslate } from "@/lib/i18n";
import { useLocalizedTags } from "@/lib/localization";
import {
  gameUpdate,
  gamesTagsGet,
  tagCreate,
  tagDelete,
  tagUpdate,
} from "@/lib/db";
import { useAppStore } from "@/store/app";
import { isFavorite } from "@/types/game";
import type { Game, Tag } from "@/types/game";

import { GameCard } from "@/features/library/GameCard";
import { GameRow } from "@/features/library/GameRow";
import { ensureLibraryData, removeCachedTags, setLibraryGames, useLibraryDataStore } from "@/features/library/data-store";
import {
  filterTagsByQuery,
  normalizeTagQuery,
  readTagSearchMode,
  tagMatchesKeywords,
  tagQueryKeywords,
  writeTagSearchMode,
} from "@/features/tags/tag-search";
import type { TagSearchMode } from "@/features/tags/tag-search";
import {
  filterGamesByGroups,
  groupTagsByKeyword,
  matchedTagIds,
} from "@/features/tags/tag-game-results";
import { BackToTop } from "@/components/ui/back-to-top";
import TagAliasDialog from "./TagAliasDialog";
import "./tag-games-disclosure.css";

/**
 * Join tag names for a one-line notice, capping the list so a cleanup of 80
 * orphans does not push the whole page down.
 *
 * 连接符按语言切换：中文用「、」，英文用「, 」——中文顿号出现在英文句子里
 * 会像乱码。`more` 是「等 N 个」的整段后缀，由调用方从字典取，避免在这里
 * 拼出半中半英的句子。
 */
function summariseNames(
  names: readonly string[],
  joiner: string,
  more?: (count: number) => string,
  limit = 6,
): string {
  const shown = names.slice(0, limit).join(joiner);
  return names.length > limit && more ? `${shown}${more(names.length)}` : shown;
}

type ResultProps = {
  games: Game[];
  grid: boolean;
  gameTags: (id: number) => Tag[];
  toggleFavorite: (game: Game) => void;
  highlightTagIds?: readonly number[];
};

const RESULT_BATCH = 18;

function TagResults({ games, grid, gameTags, toggleFavorite, highlightTagIds }: ResultProps) {
  const [limit, setLimit] = useState(RESULT_BATCH);
  const t = useTranslate();
  const Item = grid ? GameCard : GameRow;
  return <>
    <div data-tag-game-grid={grid ? "" : undefined} className={grid
      ? "grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-4"
      : "overflow-hidden rounded-lg border border-border bg-card"}>
      {games.slice(0, limit).map(game => (
        <Item key={game.id} game={game} tags={gameTags(game.id)}
          highlightTagIds={highlightTagIds} onToggleFavorite={toggleFavorite} />
      ))}
    </div>
    {games.length > limit && <Button variant="outline" className="self-center" onClick={() => setLimit(value => value + RESULT_BATCH)}>
      {t("player.showMore")} · {limit} / {games.length}
    </Button>}
  </>;
}

type TagEntryProps = Omit<ResultProps, "games"> & {
  tag: Tag;
  label: string;
  hue: number;
  used: number;
  maxUsage: number;
  expanded: boolean;
  selecting: boolean;
  selected: boolean;
  deleting: boolean;
  located: boolean;
  editor: ReactNode;
  toggleExpanded: (id: number) => void;
  toggleSelected: (id: number) => void;
  startEdit: (tag: Tag) => void;
  setAliasTag: (tag: Tag) => void;
  requestDelete: (tag: Tag) => void;
  games?: Game[];
};

const TagEntry = memo(function TagEntry({
  tag, label, hue, used, maxUsage, expanded, selecting, selected, deleting, located, editor,
  toggleExpanded, toggleSelected, startEdit, setAliasTag, requestDelete, games, grid, gameTags, toggleFavorite,
}: TagEntryProps) {
  const t = useTranslate();
  const editing = Boolean(editor);
  const panelId = `tag-games-${tag.id}`;
  return (
    <div className="border-b border-border last:border-b-0">
      {/*
        The whole row is the toggle. It is a real focusable element with
        `aria-expanded`/`aria-controls`, while its inner buttons stop the
        click from bubbling so 编辑/删除 never also flips the panel. The
        keyboard check ignores events from those buttons and from the
        rename input.
      */}
      <div
        id={`tag-${tag.id}`}
        data-hue={hue}
        role={editing ? undefined : "button"}
        tabIndex={editing ? undefined : 0}
        aria-current={located ? "location" : undefined}
        aria-expanded={editing || selecting ? undefined : expanded}
        aria-pressed={selecting ? selected : undefined}
        aria-controls={expanded ? panelId : undefined}
        title={
          editing
            ? undefined
            : selecting ? t("tags.selectTag", { name: label }) : t(expanded ? "tags.collapseTag" : "tags.expandTag", { name: label })
        }
        onClick={() => {
          if (!editing && !deleting) { if (selecting) toggleSelected(tag.id); else toggleExpanded(tag.id); }
        }}
        onKeyDown={(event) => {
          if (editing || event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (!deleting) { if (selecting) toggleSelected(tag.id); else toggleExpanded(tag.id); }
          }
        }}
        className={cn(
          "tag-entry scroll-mt-4 transition-colors",
          editing
            ? ""
            : "cursor-pointer hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          expanded ? "bg-accent/30" : "",
          selecting && selected ? "bg-primary/10 ring-1 ring-inset ring-primary/50" : "",
          located ? "bg-primary/10 ring-2 ring-inset ring-primary" : "",
        )}
      >
        {selecting && <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={selected} disabled={deleting}
          aria-label={t("tags.selectTagAria", { name: label })} onClick={event => event.stopPropagation()} onChange={() => toggleSelected(tag.id)} />}
        {editor ?? (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {!selecting && <span className="tag-games-indicator" aria-hidden="true"><GeometryIcon name="arrow-left" className="size-4 rotate-180" /></span>}
              <span className="tag-name" title={tag.name}>{label}</span>
              {located ? <span className="shrink-0 text-xs text-primary">{t("tags.located")}</span> : null}
            </div>
            <span className="tags-usage">
              <span className="tag-meter" aria-hidden="true"><span style={{ width: `${used / maxUsage * 100}%` }} /></span>
              <span>{used > 0 ? t("tags.usedCount", { count: used }) : t("tags.unused")}</span>
            </span>
            <div className="tags-actions">
              <Button
                size="sm"
                variant="outline"
                disabled={selecting || deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  startEdit(tag);
                }}
              >
                {t("common.edit")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                title={t("tags.aliasHint")}
                disabled={selecting || deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  setAliasTag(tag);
                }}
              >
                {t("tags.alias")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:bg-destructive/10"
                disabled={selecting || deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  requestDelete(tag);
                }}
              >
                {t("common.delete")}
              </Button>
            </div>
          </>
        )}
      </div>

      {expanded && <div id={panelId} className="tag-games-disclosure flex flex-col gap-2 border-t border-border/60 bg-accent/20 px-3 py-3">
        <p className="text-xs text-muted-foreground">
          {games?.length ? t("tags.taggedGames", { count: games.length }) : t("tags.noGames")}
        </p>
        {games?.length ? <TagResults games={games} grid={grid} gameTags={gameTags} toggleFavorite={toggleFavorite} /> : null}
      </div>}
    </div>
  );
});

export default function TagsPage() {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const targetValue = searchParams.get("tagId");
  const targetTagId = targetValue !== null && /^[1-9]\d*$/.test(targetValue) && Number.isSafeInteger(Number(targetValue))
    ? Number(targetValue)
    : null;
  const allTags = useLibraryDataStore(state => state.tags);
  const links = useLibraryDataStore(state => state.links);
  const games = useLibraryDataStore(state => state.games);
  const loaded = useLibraryDataStore(state => state.loaded);
  const loading = useLibraryDataStore(state => state.loading);
  const loadError = useLibraryDataStore(state => state.error);
  const [actionError, setError] = useState<string | null>(null);
  // Keep the catalogue visible while unused links are verified against the database.
  const tags = allTags;
  const error = actionError ?? loadError;
  const toast = useToast();
  // 标签名翻译（离线词典）和界面文案翻译是两套机制，前者叫 tagLabel，
  // 后者叫 t，避免两者同名互相遮蔽。
  const { t: tagLabel } = useLocalizedTags(tags.length > 0);
  const t = useTranslate();
  // 摘要里的列表连接符按语言取，中文顿号在英文句子里读起来像乱码。
  const listSeparator = t("tags.listSeparator");
  const moreNames = useCallback(
    (count: number) => ` ${t("tags.moreNames", { count })}`,
    [t],
  );

  /**
   * Search is page-local: it only narrows the rows on screen. Matching runs on
   * both the displayed and the stored name, so it works the same with
   * translation on or off; the rules live in ./tag-search.
   */
  const searchRef = useRef<HTMLInputElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [sort, setSort] = useState("default");
  const [search, setSearch] = useState("");
  /**
   * Several keywords combine as a union by default: tag names are short, so an
   * intersection of two words is usually empty and looks like a broken search.
   * The toggle below the box is the escape hatch for narrowing.
   */
  const [searchMode, setSearchMode] = useState<TagSearchMode>(() => readTagSearchMode());
  const keywords = useMemo(() => tagQueryKeywords(search), [search]);
  const searching = keywords.length > 0;
  const visibleTags = useMemo(
    () => filterTagsByQuery(tags, search, tagLabel, searchMode),
    [tags, search, tagLabel, searchMode],
  );

  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  const [pendingDelete, setPendingDelete] = useState<Tag[] | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const selectedTags = tags.filter(tag => selectedIds.has(tag.id));
  const toggleSelected = useCallback((id: number) => setSelectedIds(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);

  /**
   * Multi-select only covers rows on screen: narrowing the search drops the
   * selected tags it hides, so 全选 / 删除选中 never reach something the user
   * cannot see.
   */
  useEffect(() => {
    if (!selecting) return;
    const visible = new Set(visibleTags.map(tag => tag.id));
    setSelectedIds(current => {
      const next = new Set([...current].filter(id => visible.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [selecting, visibleTags]);

  const [deleting, setDeleting] = useState(false);

  /** Tag whose alias / merge dialog is open. */
  const [aliasTag, setAliasTag] = useState<Tag | null>(null);

  /** Tag ids whose "games using this tag" panel is open. */
  const [expandedTagIds, setExpandedTagIds] = useState<Set<number>>(() => new Set());

  /**
   * Expanded panels render the games with the library's own card / row
   * components, in whichever of the two views the user last picked there.
   */
  const viewMode = useAppStore((state) => state.library.viewMode);
  /**
   * The game-level escape hatch: two genre tags can both be true of a game while
   * no single tag name contains both words, so the intersection the search box
   * computes is empty. Handing the resolved tags to the library keeps that
   * request answerable instead of stopping at "没有匹配".
   */
  const libraryFilters = useAppStore((state) => state.library.filters);
  const setLibraryFilters = useAppStore((state) => state.setLibraryFilters);
  const navigate = useNavigate();

  useEffect(() => { void ensureLibraryData(); }, []);

  /**
   * Arriving from another page always reveals the tag it named: a search left
   * over from an earlier visit must not hide the row that was navigated to.
   */
  useEffect(() => {
    if (targetTagId !== null) setSearch("");
  }, [targetTagId, location.key]);

  // Keep navigation tied to the tag id: translated names can coincide or change.
  // Wait for the async list, then reveal, focus and scroll to its exact row once
  // per navigation. Later edits / translations must not steal the user's scroll.
  const headerRef = useRef<HTMLElement>(null);
  const locatedNavigation = useRef<string | null>(null);
  useEffect(() => {
    if (loading || targetTagId === null || !tags.some(tag => tag.id === targetTagId)) return;
    const navigation = `${location.key}:${targetTagId}`;
    if (locatedNavigation.current === navigation) return;
    setExpandedTagIds(current => current.has(targetTagId) ? current : new Set([...current, targetTagId]));
    setEditingId(null);
    const frame = requestAnimationFrame(() => {
      const row = document.getElementById(`tag-${targetTagId}`);
      if (!row) return;
      row.focus({ preventScroll: true });
      const header = headerRef.current;
      const scroller = header?.closest("main");
      if (header && scroller) {
        const top = scroller.scrollTop + row.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top - header.offsetHeight - 16;
        scroller.scrollTo({ top, behavior: "instant" });
      }
      locatedNavigation.current = navigation;
    });
    return () => cancelAnimationFrame(frame);
  }, [loading, tags, targetTagId, location.key]);

  // Cleanup belongs to an actual visit. The shared startup read only gives
  // this page the rows to render and the associations to check.
  const bootstrapped = useRef(false);
  useEffect(() => {
    if (!loaded || bootstrapped.current) return;
    bootstrapped.current = true;
    const cached = useLibraryDataStore.getState();
    const used = new Set(cached.links.map(([, tagId]) => tagId));
    const candidates = cached.tags.filter(tag => !used.has(tag.id));
    if (!candidates.length) return;
    void (async () => {
      try {
        // Confirm the cached candidates are still unused before deleting them.
        const currentLinks = await gamesTagsGet();
        const stillUsed = new Set(currentLinks.map(([, tagId]) => tagId));
        const orphans = candidates.filter(tag => !stillUsed.has(tag.id));
        const cleaned: string[] = [];
        const failed: string[] = [];
        const results = await Promise.allSettled(orphans.map(tag => tagDelete(tag.id)));
        const removed = new Set<number>();
        results.forEach((result, index) => {
          const tag = orphans[index];
          if (result.status === 'fulfilled') { cleaned.push(tag.name); removed.add(tag.id); }
          else failed.push(tag.name);
        });
        if (cleaned.length > 0) {
          removeCachedTags(removed);
          toast(t("tags.cleaned", {
            count: cleaned.length,
            names: summariseNames(cleaned, listSeparator, moreNames),
          }));
        }
        if (failed.length > 0) {
          setError(t("tags.cleanFailed", {
            count: failed.length,
            names: summariseNames(failed, listSeparator, moreNames),
          }));
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    // `t` 变化只会在切换语言时发生，而 `bootstrapped` 保证清理不会因此重跑；
    // 列进依赖是为了拿到最新的语言而不是闭包里的旧值。
  }, [loaded, toast, t, listSeparator, moreNames]);

  /** tagId -> number of games carrying it. */
  const usageCount = useMemo(() => {
    const counts = new Map<number, number>();
    for (const [, tagId] of links) {
      counts.set(tagId, (counts.get(tagId) ?? 0) + 1);
    }
    return counts;
  }, [links]);

  const sortedTags = useMemo(() => {
    if (sort === "default") return visibleTags;
    const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    return [...visibleTags].sort((a, b) => {
      const difference = (usageCount.get(a.id) ?? 0) - (usageCount.get(b.id) ?? 0);
      if (sort !== "name" && difference) return sort === "most" ? -difference : difference;
      return names.compare(tagLabel(a.name), tagLabel(b.name)) || a.id - b.id;
    });
  }, [visibleTags, sort, usageCount, tagLabel]);
  const maxUsage = useMemo(() => tags.reduce((max, tag) => Math.max(max, usageCount.get(tag.id) ?? 0), 1), [tags, usageCount]);
  const popular = useMemo(() => tags.filter(tag => usageCount.has(tag.id))
    .sort((a, b) => (usageCount.get(b.id) ?? 0) - (usageCount.get(a.id) ?? 0))
    .slice(0, 4), [tags, usageCount]);

  function revealTag(id: number) {
    setExpandedTagIds(current => new Set([...current, id]));
    requestAnimationFrame(() => {
      const row = document.getElementById(`tag-${id}`);
      const header = headerRef.current;
      const main = header?.closest("main");
      if (!main || !header || !row) return;
      row.focus({ preventScroll: true });
      main.scrollBy({
        top: row.getBoundingClientRect().top - header.getBoundingClientRect().bottom - 12,
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
    });
  }

  /** tagId -> the games carrying it, alphabetical, for the expanded panel. */
  const gamesByTag = useMemo(() => {
    const byId = new Map(games.map((game) => [game.id, game]));
    const map = new Map<number, Game[]>();
    for (const [gameId, tagId] of links) {
      const game = byId.get(gameId);
      if (!game) continue;
      const list = map.get(tagId);
      if (list) list.push(game);
      else map.set(tagId, [game]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.title.localeCompare(b.title, "zh-Hans-CN") || a.id - b.id);
    }
    return map;
  }, [games, links]);

  /**
   * One tag per keyword, resolved the way a person would read the query: an
   * exact name wins, otherwise the most used tag containing the word (「恋爱」
   * resolves to the tag that most of the library actually carries). `null` marks
   * a keyword that no tag contains, which makes the game-level jump pointless.
   */
  const keywordTags = useMemo(
    () =>
      keywords.map((keyword) => {
        const candidates = tags.filter((tag) =>
          tagMatchesKeywords(tagLabel(tag.name), tag.name, [keyword], "any"),
        );
        if (candidates.length === 0) return null;
        const exact = candidates.find((tag) => normalizeTagQuery(tagLabel(tag.name)) === keyword);
        if (exact) return exact.id;
        const mostUsed = candidates.reduce((best, tag) =>
          (usageCount.get(tag.id) ?? 0) > (usageCount.get(best.id) ?? 0) ? tag : best,
        );
        return mostUsed.id;
      }),
    [keywords, tags, tagLabel, usageCount],
  );
  /** Only meaningful with two or more keywords; a single one is just a filter. */
  const canFilterGames = keywords.length >= 2 && keywordTags.every((id) => id !== null);

  /**
   * Two or more keywords ask a question about games, not about tag names: no
   * single tag is called 「文字冒险 纯爱」, while plenty of games carry both. So
   * the page answers with the games themselves instead of a list of tags that
   * still needs a click to unfold anything.
   */
  const gameMode = keywords.length >= 2;
  const keywordGroups = useMemo(
    () =>
      gameMode
        ? groupTagsByKeyword(tags, keywords, (tag, keyword) =>
            tagMatchesKeywords(tagLabel(tag.name), tag.name, [keyword], "any"),
          )
        : [],
    [gameMode, keywords, tags, tagLabel],
  );
  const highlightTagIds = useMemo(() => matchedTagIds(keywordGroups), [keywordGroups]);
  const matchedGames = useMemo(() => {
    if (keywordGroups.length === 0) return [];
    return filterGamesByGroups(games, links, keywordGroups)
      .slice()
      .sort((a, b) => a.title.localeCompare(b.title, "zh-Hans-CN") || a.id - b.id);
  }, [games, links, keywordGroups]);

  const filterGamesByKeywords = () => {
    const ids = keywordTags.filter((id): id is number => id !== null);
    if (ids.length < 2) return;
    setLibraryFilters({ ...libraryFilters, activeTagIds: ids, tagMode: "all" });
    navigate("/library");
  };

  /** gameId -> tag ids, and the lookup the library card/row components expect. */
  const tagsByGame = useMemo(() => {
    const map = new Map<number, number[]>();
    for (const [gameId, tagId] of links) {
      const list = map.get(gameId);
      if (list) list.push(tagId);
      else map.set(gameId, [tagId]);
    }
    return map;
  }, [links]);

  const tagById = useMemo(() => {
    const map = new Map<number, Tag>();
    for (const tag of tags) map.set(tag.id, { ...tag, name: tagLabel(tag.name) });
    return map;
  }, [tags, tagLabel]);

  /** The tag chips a game card/row shows, in the user's language. */
  const gameTags = useCallback(
    (gameId: number) =>
      (tagsByGame.get(gameId) ?? [])
        .map((tagId) => tagById.get(tagId))
        .filter((tag): tag is Tag => tag !== undefined),
    [tagsByGame, tagById],
  );

  const toggleExpanded = useCallback((tagId: number) => {
    setExpandedTagIds((current) => {
      const next = new Set(current);
      if (next.has(tagId)) next.delete(tagId);
      else next.add(tagId);
      return next;
    });
  }, []);

  const create = async () => {
    if (creating) return;
    const name = newName.trim();
    if (name === "") {
      setError(t("tags.nameRequired"));
      return;
    }
    if (tags.some((tag) => tag.name === name)) {
      setError(t("tags.nameExists", { name }));
      return;
    }
    setCreating(true);
    setError(null);
    void 0;
    try {
      // Colours are no longer part of the tag feature; new tags stay plain.
      await tagCreate(name, null);
      setNewName("");
      toast(t("tags.created", { name }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreating(false);
    }
  };

  const startEdit = useCallback((tag: Tag) => {
    setEditingId(tag.id);
    setEditName(tag.name);
    setError(null);
  }, []);

  const saveEdit = async () => {
    if (editingId === null || savingEdit) return;
    const name = editName.trim();
    if (name === "") {
      setError(t("tags.nameRequired"));
      return;
    }
    if (tags.some((tag) => tag.id !== editingId && tag.name === name)) {
      setError(t("tags.nameExists", { name }));
      return;
    }
    setSavingEdit(true);
    setError(null);
    try {
      // Rename only: the colour column is left untouched (it is unmanaged now).
      await tagUpdate(editingId, name);
      setEditingId(null);
      toast(t("tags.updated"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSavingEdit(false);
    }
  };

  const remove = async () => {
    if (!pendingDelete?.length || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    setError(null);
    try {
      const results = await Promise.allSettled(pendingDelete.map(tag => tagDelete(tag.id)));
      const removed = new Set(pendingDelete.filter((_, i) => results[i].status === 'fulfilled').map(tag => tag.id));
      const failed = pendingDelete.filter(tag => !removed.has(tag.id));
      removeCachedTags(removed);
      setSelectedIds(current => new Set([...current].filter(id => !removed.has(id))));
      setExpandedTagIds(current => new Set([...current].filter(id => !removed.has(id))));
      if (removed.size) toast(t("tags.deleted", { count: removed.size }));
      if (failed.length) {
        setPendingDelete(failed);
        setDeleteError(t("tags.deleteFailed", {
          count: failed.length,
          names: summariseNames(failed.map(tag => tagLabel(tag.name)), listSeparator, moreNames),
        }));
      } else {
        setPendingDelete(null);
        setSelecting(false);
      }
    } finally {
      setDeleting(false);
    }
  };

  const toggleFavorite = useCallback(async (game: Game) => {
    const next = isFavorite(game) ? 0 : 1;
    // Optimistic, exactly like the library: the star must react instantly.
    setLibraryGames((current) =>
      current.map((item) => (item.id === game.id ? { ...item, favorite: next } : item)),
    );
    try {
      await gameUpdate(game.id, { favorite: next });
    } catch (cause) {
      setLibraryGames((current) =>
        current.map((item) =>
          item.id === game.id ? { ...item, favorite: game.favorite } : item,
        ),
      );
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);
  const requestDelete = useCallback((tag: Tag) => {
    setDeleteError(null);
    setPendingDelete([tag]);
  }, []);

  return (
    <div className="tags-page flex flex-col gap-4 p-5">
      <header ref={headerRef} className="page-header -mx-5 -mt-5 -mb-2 space-y-4 px-5 pt-5 pb-2">
        <div className="tags-heading">
          <span className="tags-symbol"><GeometryIcon name="tags" className="size-6" /></span>
          <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight">{t("page.tags.title")}</h1>
          <p role="status" className="text-xs text-muted-foreground">
            {loading
              ? t("common.loading")
              : gameMode
                ? t("tags.summaryMatched", { tags: tags.length, games: matchedGames.length })
                // `tagSearchSummary()` 里是写死的中文，而那个文件不在本次改动范围，
                // 所以这里用同样的判定条件就地取字典。
                : searching
                  ? t("tags.summaryFiltered", { total: tags.length, matched: visibleTags.length })
                  : t("tags.summary", { count: tags.length })}
          </p>
          </div>
          {!gameMode && !selecting && <Button ref={createButton} aria-expanded={showCreate} aria-controls="tag-create"
            onClick={() => setShowCreate(!showCreate)}>
            <span aria-hidden="true">{showCreate ? "−" : "＋"}</span>{t("tags.create")}
          </Button>}
        </div>

        <div className="tags-tools flex flex-wrap items-center gap-2 border border-border bg-card p-3" data-tag-selection>
          {/* Search -------------------------------------------------------- */}
          <div role="search" className="relative flex min-w-0 flex-1 items-center gap-2">
            <GeometryIcon name="search" className="pointer-events-none absolute left-3 text-muted-foreground" />
            <Input ref={searchRef}
              type="search"
              aria-label={t("tags.search")}
              placeholder={t("tags.searchPlaceholder")}
              maxLength={40}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (!event.nativeEvent.isComposing && event.key === "Escape" && search !== "") {
                  event.preventDefault();
                  setSearch("");
                }
              }}
              className="h-9 min-w-0 rounded-xl pl-9"
            />
            {search !== "" ? (
              <Button size="sm" variant="ghost" onClick={() => { setSearch(""); searchRef.current?.focus(); }}>{t("common.clear")}</Button>
            ) : null}
            {keywords.length >= 2 ? (
              <Button
                size="sm"
                variant={searchMode === "all" ? "default" : "outline"}
                aria-pressed={searchMode === "all"}
                title={
                  searchMode === "all"
                    ? t("tags.searchModeAllHint")
                    : t("tags.searchModeAnyHint")
                }
                onClick={() => {
                  const next: TagSearchMode = searchMode === "all" ? "any" : "all";
                  setSearchMode(next);
                  writeTagSearchMode(next);
                }}
              >
                {searchMode === "all" ? t("tags.searchModeAll") : t("tags.searchModeAny")}
              </Button>
            ) : null}
          </div>

          {!gameMode ? (
            <>
              <select className="tags-sort" aria-label={t("tags.sort")} value={sort} onChange={event => setSort(event.target.value)}>
                <option value="default">{t("tags.sortDefault")}</option>
                <option value="most">{t("tags.sortMost")}</option>
                <option value="least">{t("tags.sortLeast")}</option>
                <option value="name">{t("tags.sortName")}</option>
              </select>
              {!selecting && expandedTagIds.size > 0 && <Button size="sm" variant="ghost" onClick={() => setExpandedTagIds(new Set())}>{t("tags.collapseAll")}</Button>}
              <Button size="sm" variant="outline" disabled={loading || deleting || !tags.length || creating || savingEdit} aria-pressed={selecting} onClick={() => {
                setSelecting(!selecting); setSelectedIds(new Set()); setEditingId(null);
              }}>{selecting ? t("tags.cancelSelect") : t("tags.multiSelect")}</Button>
              {selecting && <>
                <span className="text-xs text-muted-foreground">{t("tags.selectedCount", { selected: selectedTags.length, total: visibleTags.length })}</span>
                <Button size="sm" variant="ghost" disabled={deleting || !visibleTags.length} onClick={() => setSelectedIds(new Set(visibleTags.map(tag => tag.id)))}>{searching ? t("tags.selectAllMatching") : t("common.selectAll")}</Button>
                <Button size="sm" variant="ghost" disabled={deleting || !selectedTags.length} onClick={() => setSelectedIds(new Set())}>{t("tags.clearSelection")}</Button>
                <Button size="sm" variant="destructive" disabled={deleting || !selectedTags.length} onClick={() => { setDeleteError(null); setPendingDelete(selectedTags); }}>{t("tags.deleteSelected", { count: selectedTags.length })}</Button>
              </>}
            </>
          ) : null}
        </div>
      </header>

      {error ? (
        <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}
      {!loading && !error && targetTagId !== null && !tags.some(tag => tag.id === targetTagId) ? (
        <p role="status" className="rounded-md border border-border bg-accent px-3 py-2 text-xs">
          {t("tags.missing")}
        </p>
      ) : null}

      {/* Create ---------------------------------------------------------- */}
      {!gameMode && !selecting && showCreate && (
        <div className="tags-create" id="tag-create">
          <Input autoFocus aria-label={t("tags.name")} value={newName} disabled={creating}
            onChange={event => setNewName(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") void create();
              if (event.key === "Escape") { setShowCreate(false); createButton.current?.focus(); }
            }}
            placeholder={t("tags.namePlaceholder")}
          />
          <Button loading={creating} disabled={!newName.trim()} onClick={() => void create()}>{t("tags.createAction")}</Button>
          <Button variant="ghost" onClick={() => { setShowCreate(false); createButton.current?.focus(); }}>{t("common.cancel")}</Button>
        </div>
      )}

      {!loading && !searching && !selecting && popular.length > 0 && (
        <section className="tag-favorites" aria-label={t("tags.mostUsed")}>
          <h2><GeometryIcon name="chart" className="size-4"/>{t("tags.mostUsed")}</h2>
          <div>
            {popular.map((tag, index) => (
              <button type="button" key={tag.id} data-hue={index} disabled={editingId !== null}
                onClick={() => revealTag(tag.id)} title={t("tags.expandTag", { name: tagLabel(tag.name) })}>
                <span className="tag-rank" aria-hidden="true">0{index + 1}</span>
                <strong className="truncate">{tagLabel(tag.name)}</strong>
                <span>{t("tags.usedCount", { count: usageCount.get(tag.id) ?? 0 })}</span>
                <GeometryIcon name="tags" />
              </button>
            ))}
          </div>
        </section>
      )}

      {/* List ------------------------------------------------------------ */}
      {!loading && tags.length === 0 ? (
        <EmptyState
          title={t("tags.emptyTitle")}
          description={t("tags.empty")}
        />
      ) : gameMode ? (
        matchedGames.length === 0 ? (
          <EmptyState
            title={t("tags.gameModeTitle", { query: search.trim() })}
            description={
              keywordGroups.some((group) => group.tags.length === 0)
                ? t("tags.gameModeKeywordHint")
                : t("tags.gameModeHint")
            }
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  size="sm"
                  onClick={() => {
                    setSearchMode("any");
                    writeTagSearchMode("any");
                  }}
                >
                  {t("tags.switchToAny")}
                </Button>
                {canFilterGames ? (
                  <Button size="sm" variant="outline" onClick={filterGamesByKeywords}>
                    {t("tags.filterInLibrary")}
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => setSearch("")}>{t("tags.clearSearch")}</Button>
              </div>
            }
          />
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">
              {t("tags.gameModeResults", { count: matchedGames.length })}
            </p>
            <TagResults key={JSON.stringify([keywords, searchMode])} games={matchedGames} grid={viewMode === "grid"}
              gameTags={gameTags} highlightTagIds={highlightTagIds} toggleFavorite={toggleFavorite} />
          </div>
        )
      ) : !loading && visibleTags.length === 0 ? (
        <EmptyState
          title={t("tags.unmatchedTitle", { query: search.trim() })}
          description={
            searchMode === "all" && keywords.length >= 2
              ? canFilterGames
                ? t("tags.unmatchedAllHint")
                : t("tags.unmatchedHint")
              : t("tags.unmatchedHint")
          }
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              {searchMode === "all" && canFilterGames ? (
                <Button size="sm" onClick={filterGamesByKeywords}>
                  {t("tags.filterInLibraryAction")}
                </Button>
              ) : null}
              <Button size="sm" variant="outline" onClick={() => setSearch("")}>{t("tags.clearSearch")}</Button>
            </div>
          }
        />
      ) : (
        <div className="tags-table overflow-hidden border border-border bg-card">
          <div className="tags-columns">
            <span className="flex-1">{t("tags.headerTag")}</span>
            <span className="tags-usage">{t("tags.headerUsage")}</span>
            <span className="tags-actions">{t("tags.headerActions")}</span>
          </div>

          {sortedTags.map(tag => (
            <TagEntry key={tag.id} tag={tag} label={tagLabel(tag.name)}
              hue={popular.some(item => item.id === tag.id) ? popular.findIndex(item => item.id === tag.id) : tag.id % 6}
              used={usageCount.get(tag.id) ?? 0} maxUsage={maxUsage} located={targetTagId === tag.id}
              selecting={selecting} selected={selectedIds.has(tag.id)} deleting={deleting}
              expanded={expandedTagIds.has(tag.id) && editingId !== tag.id && !selecting}
              toggleSelected={toggleSelected} toggleExpanded={toggleExpanded} startEdit={startEdit}
              setAliasTag={setAliasTag} requestDelete={requestDelete}
              games={gamesByTag.get(tag.id)} grid={viewMode === "grid"} gameTags={gameTags} toggleFavorite={toggleFavorite}
              editor={editingId === tag.id ? (
                <>
                  <div className="flex flex-1 flex-col gap-2">
                    <Input
                      value={editName}
                      onChange={(event) => setEditName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing) return;
                        if (event.key === "Enter") void saveEdit();
                        if (event.key === "Escape") setEditingId(null);
                      }}
                      autoFocus
                    />
                  </div>
                  <div className="tags-actions">
                    <Button
                      size="sm"
                      loading={savingEdit}
                      onClick={() => void saveEdit()}
                    >
                      {t("common.save")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditingId(null)}
                    >
                      {t("common.cancel")}
                    </Button>
                  </div>
                </>
              ) : null}
            />
          ))}
        </div>
      )}

      <BackToTop />

      <TagAliasDialog
        tag={aliasTag}
        tags={tags}
        onClose={() => setAliasTag(null)}
        onAliasesChanged={() => setError(null)}
        onMerged={(removedId, targetId) => {
          removeCachedTags(new Set([removedId]));
          setSelectedIds((current) => new Set([...current].filter((id) => id !== removedId)));
          setExpandedTagIds((current) => new Set([...current].filter((id) => id !== removedId)));
          const name = tags.find((tag) => tag.id === targetId)?.name;
          toast(name ? t("tags.merged", { name: tagLabel(name) }) : t("tags.mergedGeneric"));
        }}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        destructive
        busy={deleting}
        title={pendingDelete && pendingDelete.length > 1
          ? t("tags.deleteManyTitle", { count: pendingDelete.length })
          : t("tags.deleteTitle")}
        description={pendingDelete ? <div className="space-y-2">
          <p>{t("tags.deleteBody", {
            count: pendingDelete.length,
            names: summariseNames(pendingDelete.map(tag => tagLabel(tag.name)), listSeparator, moreNames, 12),
          })}</p>
          <p>{t("tags.deleteConfirm")}</p>
          {deleteError && <p role="alert" className="text-destructive">{deleteError}</p>}
        </div> : undefined}
        confirmText={deleting ? t("tags.deleting") : t("tags.confirmDelete")}
        onConfirm={() => void remove()}
        onCancel={() => { if (!deleting) setPendingDelete(null); }}
      />
    </div>
  );
}
