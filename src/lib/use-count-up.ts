import { useEffect, useRef, useState } from "react";

/**
 * Counts a number up from 0 the first time it is shown, then follows later
 * changes directly. Honors `prefers-reduced-motion` by returning the target
 * immediately, so dashboards never animate for users who opted out.
 */
export function useCountUp(target: number, durationMs = 700): number {
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const played = useRef(false);
  const [value, setValue] = useState(reduced || target <= 0 ? target : 0);

  useEffect(() => {
    if (played.current || reduced || target <= 0) {
      // Data that arrives later (target still 0 on first render) keeps its one-time count-up.
      if (reduced) played.current = true;
      setValue(target);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / durationMs);
      // easeOutCubic: fast start, gentle landing.
      setValue(Math.round(target * (1 - (1 - progress) ** 3)));
      if (progress < 1) {
        frame = requestAnimationFrame(tick);
      } else {
        // Mark played only after finishing so React 18 StrictMode's remount runs cleanly.
        played.current = true;
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, durationMs, reduced]);

  return value;
}
