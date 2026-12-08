import { useEffect, useRef } from "react";

/**
 * Reveal more rows when a sentinel scrolls into view.
 *
 * The library already renders in batches (`render-window.ts`); until now the
 * only way to see batch 2 was to find and click a button at the bottom, which
 * defeats the point of an infinite grid. This hook turns the same button into a
 * fallback for browsers without `IntersectionObserver` and for keyboard users.
 *
 * `rootMargin` pre-loads one viewport ahead so the reveal lands before the user
 * reaches the end, which is what makes scrolling feel continuous rather than
 * stop-and-go.
 *
 * 和虚拟滚动的关系：两者管的是不同的东西，叠着用。这个 hook 决定「数据里有多少条
 * 参与渲染」（分批放行，避免一次过滤几千条），`virtual-window.ts` 决定「已放行的
 * 这批里真正挂载多少个 DOM」（只挂视口附近）。只做分批，几千部时 DOM 还是会堆满；
 * 只做虚拟化，一次性 slice 几千条仍然要付出排序/过滤开销。所以谁都不替代谁。
 */
export function useInfiniteReveal(
  target: React.RefObject<HTMLElement | null>,
  canReveal: boolean,
  reveal: () => void,
): void {
  // The callback identity changes on every render (it closes over the current
  // count), so keep it in a ref rather than re-creating the observer.
  const latest = useRef(reveal);
  latest.current = reveal;

  useEffect(() => {
    const element = target.current;
    if (!element || !canReveal) return;
    if (typeof IntersectionObserver !== "function") return;

    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) latest.current();
    }, { rootMargin: "600px 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [target, canReveal]);
}
