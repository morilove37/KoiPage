/**
 * Decisions behind the floating "back to top" button, kept out of the component
 * so they can be tested without a DOM.
 *
 * The app shell scrolls `<main>`, not the window, so the component cannot listen
 * on `window`. `nearestScrollParent` finds the element that actually scrolls and
 * the threshold check runs against its `scrollTop`.
 */

/** Scroll distance, in pixels, after which the button appears. */
export const BACK_TO_TOP_THRESHOLD = 600;

/** Whether the button should be on screen for a given scroll offset. */
export function shouldShowBackToTop(
  scrollTop: number,
  threshold: number = BACK_TO_TOP_THRESHOLD,
): boolean {
  return Number.isFinite(scrollTop) && scrollTop > threshold;
}

/** Scrolling animation, downgraded for people who asked for less motion. */
export function scrollBehavior(reduceMotion: boolean): ScrollBehavior {
  return reduceMotion ? "instant" : "smooth";
}

/**
 * The scrolling ancestor of `start`, or the document scroller when nothing above
 * it scrolls.
 *
 * Only `overflow-y` is inspected, never `scrollHeight`: the list is filled
 * asynchronously, so at mount the container is still short and a height test
 * would keep walking past the very element that starts scrolling a moment later.
 */
export function nearestScrollParent(start: HTMLElement | null): HTMLElement | null {
  let node: HTMLElement | null = start;
  while (node) {
    const { overflowY } = window.getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return node;
    node = node.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}