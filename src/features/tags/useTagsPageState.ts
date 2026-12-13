import { summariseNames } from "./tag-summary";
import { useToast } from '@/components/Toast';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { useTranslate } from "@/lib/i18n";
import { useLocalizedTags } from "@/lib/localization";
import { gameUpdate, gamesTagsGet, tagCreate, tagDelete, tagUpdate } from "@/lib/db";
import { useAppStore } from "@/store/app";
import { isFavorite } from "@/types/game";
import type { Game, Tag } from "@/types/game";

import {
  ensureLibraryData,
  loadAllLibraryGames,
  removeCachedTags,
  setLibraryGames,
  useLibraryDataStore,
} from "@/features/library/data-store";
import {
  filterTagsByQuery,
  normalizeTagQuery,
  readTagSearchMode,
  tagMatchesKeywords,
  tagQueryKeywords,
} from "@/features/tags/tag-search";
import type { TagSearchMode } from "@/features/tags/tag-search";
import { filterGamesByGroups, groupTagsByKeyword, matchedTagIds } from "@/features/tags/tag-game-results";

export function useTagsPageState() {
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
  const hasMorePages = useLibraryDataStore(state => state.nextCursor !== null);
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

  useEffect(() => {
    if (!loaded || !hasMorePages || loadError) return;
    void loadAllLibraryGames();
  }, [loaded, hasMorePages, loadError]);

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

  return {
    headerRef, t, loading, gameMode, tags, matchedGames, searching, visibleTags, selecting,
    createButton, showCreate, setShowCreate, searchRef, search, setSearch, keywords, searchMode,
    setSearchMode, sort, setSort, expandedTagIds, setExpandedTagIds, deleting, creating,
    savingEdit, setSelecting, setSelectedIds, setEditingId, selectedTags, setDeleteError,
    setPendingDelete, error, targetTagId, newName, setNewName, create, popular, editingId,
    revealTag, tagLabel, usageCount, keywordGroups, canFilterGames, filterGamesByKeywords,
    viewMode, gameTags, highlightTagIds, toggleFavorite, sortedTags, maxUsage, selectedIds,
    toggleSelected, toggleExpanded, startEdit, setAliasTag, requestDelete, gamesByTag, editName,
    setEditName, saveEdit, aliasTag, setError, toast, pendingDelete, listSeparator, moreNames,
    deleteError, remove,
  } as const;
}
