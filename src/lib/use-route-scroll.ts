import { useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

export interface ScrollPosition {
  top: number;
  left: number;
}

export type NavigationKind = "POP" | "PUSH" | "REPLACE";

/**
 * `/library` and `/folders` own their own virtualized scroll restoration in
 * `useLibraryPageState.ts`. Touching `main.scrollTop` there would race with
 * their virtual window sizing.
 */
export function isSelfManagedScrollRoute(pathname: string): boolean {
  return pathname === "/library" || pathname === "/folders";
}

/** Detail pages open fresh at top on PUSH/REPLACE, and restore on POP (Back). */
export function isDetailRoute(pathname: string): boolean {
  return /^\/library\/[^/]+$/.test(pathname) || /^\/friends\/[^/]+$/.test(pathname);
}

/**
 * Decide whether arriving at `pathname` should restore a remembered scroll
 * position instead of resetting to `(0, 0)`. Non-empty hashes let section nav
 * components handle their own anchor scrolling.
 */
export function shouldRestoreRouteScroll(pathname: string, navigationType: NavigationKind, hash = ""): boolean {
  if (hash) return false;
  if (isSelfManagedScrollRoute(pathname)) return false;
  if (navigationType === "POP") return true;
  return !isDetailRoute(pathname);
}

/** Bounded LRU map for saved scroll offsets across route transitions. */
export function createScrollStore(maxEntries = 80) {
  const entries = new Map<string, ScrollPosition>();
  return {
    get(key: string): ScrollPosition | undefined {
      return entries.get(key);
    },
    set(key: string, value: ScrollPosition): void {
      entries.delete(key);
      entries.set(key, value);
      if (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
    },
    clear(): void {
      entries.clear();
    },
    get size(): number {
      return entries.size;
    },
  };
}

const routeScrollStore = createScrollStore(80);

/**
 * Restores and remembers scroll position of the shell's `<main>` scroller
 * across non-library routes. If async panels make the page shorter than the
 * saved offset on the first paint, retries briefly until the content grows or
 * the user starts interacting.
 */
export function useRouteScrollRestoration(mainRef: RefObject<HTMLElement | null>): void {
  const { pathname, search, hash } = useLocation();
  const navigationType = useNavigationType();
  const routeKey = `${pathname}${search}`;
  const restoredKeyRef = useRef<string | null>(null);
  const restoringRef = useRef(false);

  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el || isSelfManagedScrollRoute(pathname)) {
      restoredKeyRef.current = null;
      restoringRef.current = false;
      return;
    }

    if (hash) {
      // Leave hash anchor jumps (e.g. SettingsSectionNav) untouched.
      restoredKeyRef.current = routeKey;
      restoringRef.current = false;
      return;
    }

    const target: ScrollPosition = shouldRestoreRouteScroll(pathname, navigationType, hash)
      ? (routeScrollStore.get(routeKey) ?? { top: 0, left: 0 })
      : { top: 0, left: 0 };

    const applyScroll = () => {
      el.scrollTo({ top: target.top, left: target.left, behavior: "instant" });
    };

    applyScroll();
    restoredKeyRef.current = routeKey;

    if (target.top <= 0 || el.scrollHeight - el.clientHeight >= target.top) {
      restoringRef.current = false;
      return;
    }

    restoringRef.current = true;
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      restoringRef.current = false;
      window.clearTimeout(deadline);
      observer.disconnect();
      resizeObserver?.disconnect();
      el.removeEventListener("wheel", stop);
      el.removeEventListener("pointerdown", stop);
      el.removeEventListener("touchstart", stop);
      window.removeEventListener("keydown", stop);
    };

    const retry = () => {
      if (stopped) return;
      applyScroll();
      if (Math.abs(el.scrollTop - target.top) <= 2) {
        stop();
      }
    };

    const observer = new MutationObserver(retry);
    observer.observe(el, { childList: true, subtree: true });
    const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(retry) : null;
    if (resizeObserver && el.firstElementChild) {
      resizeObserver.observe(el.firstElementChild);
    }
    const deadline = window.setTimeout(stop, 800);
    el.addEventListener("wheel", stop, { passive: true });
    el.addEventListener("pointerdown", stop, { passive: true });
    el.addEventListener("touchstart", stop, { passive: true });
    window.addEventListener("keydown", stop);

    return stop;
  }, [mainRef, pathname, routeKey, hash, navigationType]);

  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el || isSelfManagedScrollRoute(pathname)) return;
    const onScroll = () => {
      if (restoredKeyRef.current !== routeKey || restoringRef.current) return;
      routeScrollStore.set(routeKey, { top: el.scrollTop, left: el.scrollLeft });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [mainRef, pathname, routeKey]);
}
