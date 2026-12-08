import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "./button";
import { GeometryIcon } from "./geometry-icon";
import { useTranslate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  BACK_TO_TOP_THRESHOLD,
  nearestScrollParent,
  scrollBehavior,
  shouldShowBackToTop,
} from "@/lib/back-to-top";

export interface BackToTopProps {
  /** Pixels scrolled before the button appears. */
  threshold?: number;
  label?: string;
  className?: string;
}

/**
 * Floating "back to top" button for lists that outgrow the viewport — the tag
 * page can hold hundreds of rows.
 *
 * The marker span is what the scroll container is found from: at mount the page
 * is still empty, so guessing the scroll parent by content height would be
 * wrong; `overflow-y` alone identifies `<main>`.
 */
export function BackToTop({
  threshold = BACK_TO_TOP_THRESHOLD,
  label,
  className,
}: BackToTopProps) {
  // 纯展示层：调用方没给 label 时才回落到字典默认文案。
  const t = useTranslate();
  const text = label ?? t("ui.backToTop");
  const anchorRef = useRef<HTMLSpanElement>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const node = nearestScrollParent(anchorRef.current);
    scrollerRef.current = node;
    if (!node) return;
    const update = () => setVisible(shouldShowBackToTop(node.scrollTop, threshold));
    update();
    node.addEventListener("scroll", update, { passive: true });
    return () => node.removeEventListener("scroll", update);
  }, [threshold]);

  const toTop = useCallback(() => {
    const target = scrollerRef.current ?? nearestScrollParent(anchorRef.current);
    if (!target) return;
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollTo({ top: 0, behavior: scrollBehavior(reduceMotion) });
  }, []);

  return (
    <>
      <span ref={anchorRef} aria-hidden="true" className="hidden" />
      {visible ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={toTop}
          aria-label={text}
          title={text}
          data-back-to-top
          className={cn(
            "fixed bottom-6 right-6 z-40 gap-1.5 rounded-full px-3 shadow-lg backdrop-blur",
            className,
          )}
        >
          <GeometryIcon name="arrow-up" className="size-3.5" />
          {text}
        </Button>
      ) : null}
    </>
  );
}