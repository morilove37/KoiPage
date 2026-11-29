import { useEffect, useMemo, useRef, useState } from "react";
import { useLibraryDataStore } from "@/features/library/data-store";
import { errorMessage } from "@/features/io/io";
import { tagsList } from "@/lib/db";
import type { Tag } from "@/types/game";

const EMPTY_TAGS: Tag[] = [];

type TagLookup = {
  key: string;
  tags: Tag[] | null;
  error: string | null;
};

export function useDetailTags(gameId: number | null, assignedTags: number[] | undefined) {
  const cachedTags = useLibraryDataStore(state => state.loaded ? state.tags : null);
  const cacheRevision = useLibraryDataStore(state => state.revision);
  const refreshingCache = useLibraryDataStore(state => state.refreshing);
  const cachedIds = useMemo(() => new Set(cachedTags?.map(tag => tag.id)), [cachedTags]);
  const missingIds = assignedTags?.filter(id => !cachedIds.has(id)).join(",") ?? "";
  const [lookup, setLookup] = useState<TagLookup | null>(null);
  const tagRead = useRef<{ key: string; promise: Promise<Tag[]> } | null>(null);
  const [revision, setRevision] = useState(0);
  const retry = () => setRevision(value => value + 1);
  // On a cold detail link, read only the catalogue. A freshly assigned tag may
  // also be absent while the shared library is processing the write signal.
  const key = gameId !== null && (!cachedTags || missingIds)
    ? `${gameId}:${cacheRevision}:${revision}:${missingIds}`
    : null;
  const current = key !== null && lookup?.key === key ? lookup : null;
  const waitingForCache = cachedTags !== null && refreshingCache;

  useEffect(() => {
    if (key === null || current || waitingForCache) return;
    const promise = tagRead.current?.key === key ? tagRead.current.promise : tagsList();
    tagRead.current = { key, promise };
    let active = true;
    void promise.then(tags => {
      if (active) setLookup({ key, tags, error: null });
    }).catch(cause => {
      if (active) setLookup({ key, tags: null, error: errorMessage(cause) });
    });
    return () => { active = false; };
  }, [key, current, waitingForCache]);

  return {
    tags: current?.tags ?? cachedTags ?? lookup?.tags ?? EMPTY_TAGS,
    loading: key !== null && current === null,
    error: current?.error ?? null,
    retry,
  };
}
