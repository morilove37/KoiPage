import { useEffect, useState } from 'react';
import { metadataCoverPreview } from './db';

const MAX_PROTECTED_COVER_CACHE = 60;
const protectedCoverCache = new Map<string, string>();
const protectedCoverInflight = new Map<string, Promise<string>>();

function getCachedProtectedCover(url: string): string | undefined {
  const hit = protectedCoverCache.get(url);
  if (!hit) return undefined;
  // Refresh LRU recency.
  protectedCoverCache.delete(url);
  protectedCoverCache.set(url, hit);
  return hit;
}

function setCachedProtectedCover(url: string, objectUrl: string): string {
  const existing = protectedCoverCache.get(url);
  if (existing && existing !== objectUrl) {
    URL.revokeObjectURL(objectUrl);
    protectedCoverCache.delete(url);
    protectedCoverCache.set(url, existing);
    return existing;
  }
  protectedCoverCache.set(url, objectUrl);
  while (protectedCoverCache.size > MAX_PROTECTED_COVER_CACHE) {
    const oldestKey = protectedCoverCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = protectedCoverCache.get(oldestKey);
    protectedCoverCache.delete(oldestKey);
    if (oldestUrl) URL.revokeObjectURL(oldestUrl);
  }
  return objectUrl;
}

function loadProtectedCover(url: string): Promise<string> {
  const cached = getCachedProtectedCover(url);
  if (cached) return Promise.resolve(cached);
  const pending = protectedCoverInflight.get(url);
  if (pending) return pending;
  const request = metadataCoverPreview(url)
    .then(bytes => setCachedProtectedCover(url, URL.createObjectURL(new Blob([bytes]))))
    .finally(() => { protectedCoverInflight.delete(url); });
  protectedCoverInflight.set(url, request);
  return request;
}

/** 2DFan's CDN requires its site as Referer, which a WebView cannot set. */
export function useProtectedCover(src: string | undefined) {
  const protectedSource = Boolean(src && /^https:\/\/img\.achost\.top\//i.test(src));
  const [local, setLocal] = useState<string | undefined>(() =>
    protectedSource && src ? getCachedProtectedCover(src) : undefined,
  );
  const [pending, setPending] = useState(() =>
    Boolean(protectedSource && src && !getCachedProtectedCover(src)),
  );
  useEffect(() => {
    if (!protectedSource || !src) return;
    const cached = getCachedProtectedCover(src);
    if (cached) {
      setLocal(cached);
      setPending(false);
      return;
    }
    let cancelled = false;
    setPending(true);
    void loadProtectedCover(src).then(objectUrl => {
      if (!cancelled) setLocal(objectUrl);
    }).catch(() => { if (!cancelled) setLocal(undefined); })
      .finally(() => { if (!cancelled) setPending(false); });
    return () => { cancelled = true; };
  }, [src, protectedSource]);
  return { src: protectedSource ? local : src, pending: protectedSource && pending };
}
