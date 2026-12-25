import { cloneElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { FocusEvent, PointerEvent, ReactElement, ReactNode, Ref } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";
import { getGlassPortalTarget } from "./glass-theme";

export type TooltipSide = "top" | "bottom" | "left" | "right";

export interface TooltipProps {
  /** Tooltip body. When empty/null/false, renders `children` directly. */
  content: ReactNode;
  /** Optional shortcut badge shown after the text (e.g. `"Alt+B"` or `"?"`). */
  shortcut?: string;
  /** Preferred side relative to the trigger. Flips automatically if clipped. */
  side?: TooltipSide;
  /** Hover delay before appearing (ms). */
  delayMs?: number;
  /** Extra classes for the wrapper `<span>` used when `children` is disabled. */
  wrapperClassName?: string;
  children: ReactElement;
}

const GAP = 8;
const VIEWPORT_MARGIN = 8;

interface Position {
  left: number;
  top: number;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function computePosition(
  trigger: DOMRect,
  tip: { width: number; height: number },
  side: TooltipSide,
  viewport: { width: number; height: number },
): Position {
  let effective = side;
  if (side === "top" && trigger.top - GAP - tip.height < VIEWPORT_MARGIN && trigger.bottom + GAP + tip.height <= viewport.height - VIEWPORT_MARGIN) {
    effective = "bottom";
  } else if (side === "bottom" && trigger.bottom + GAP + tip.height > viewport.height - VIEWPORT_MARGIN && trigger.top - GAP - tip.height >= VIEWPORT_MARGIN) {
    effective = "top";
  } else if (side === "left" && trigger.left - GAP - tip.width < VIEWPORT_MARGIN && trigger.right + GAP + tip.width <= viewport.width - VIEWPORT_MARGIN) {
    effective = "right";
  } else if (side === "right" && trigger.right + GAP + tip.width > viewport.width - VIEWPORT_MARGIN && trigger.left - GAP - tip.width >= VIEWPORT_MARGIN) {
    effective = "left";
  }

  let left = 0;
  let top = 0;
  if (effective === "top") {
    left = trigger.left + trigger.width / 2 - tip.width / 2;
    top = trigger.top - GAP - tip.height;
  } else if (effective === "bottom") {
    left = trigger.left + trigger.width / 2 - tip.width / 2;
    top = trigger.bottom + GAP;
  } else if (effective === "left") {
    left = trigger.left - GAP - tip.width;
    top = trigger.top + trigger.height / 2 - tip.height / 2;
  } else {
    left = trigger.right + GAP;
    top = trigger.top + trigger.height / 2 - tip.height / 2;
  }

  return {
    left: Math.round(clamp(left, VIEWPORT_MARGIN, viewport.width - VIEWPORT_MARGIN - tip.width)),
    top: Math.round(clamp(top, VIEWPORT_MARGIN, viewport.height - VIEWPORT_MARGIN - tip.height)),
  };
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") ref(value);
  else (ref as { current: T | null }).current = value;
}

/**
 * Themed hover/focus tooltip rendered in a portal so glass cards and overflow
 * containers never clip it.
 *
 * When `children` is disabled, wraps it in a `<span>` so pointer events still
 * fire even though disabled buttons set `pointer-events: none` — letting users
 * discover *why* a button is unavailable.
 */
export function Tooltip({
  content,
  shortcut,
  side = "top",
  delayMs = 280,
  wrapperClassName,
  children,
}: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<Position | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);

  const hasContent = content !== null && content !== undefined && content !== "" && content !== false;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hide = useCallback(() => {
    clearTimer();
    setOpen(false);
    setPosition(null);
  }, [clearTimer]);

  const scheduleOpen = useCallback(() => {
    if (!hasContent) return;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setOpen(true);
    }, delayMs);
  }, [clearTimer, delayMs, hasContent]);

  useEffect(() => () => clearTimer(), [clearTimer]);

  useEffect(() => {
    if (!hasContent && open) hide();
  }, [hasContent, open, hide]);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const tip = tipRef.current;
    if (!trigger || !tip) return;
    const rect = trigger.getBoundingClientRect();
    // Use unscaled layout dimensions so animate-tooltip-in's initial scale(0.96) cannot skew centering.
    setPosition(
      computePosition(
        rect,
        { width: tip.offsetWidth, height: tip.offsetHeight },
        side,
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [open, side, content, shortcut]);

  useEffect(() => {
    if (!open) return;
    const onDismiss = () => hide();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    window.addEventListener("blur", onDismiss);
    window.addEventListener("resize", onDismiss);
    document.addEventListener("scroll", onDismiss, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("blur", onDismiss);
      window.removeEventListener("resize", onDismiss);
      document.removeEventListener("scroll", onDismiss, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, hide]);

  if (!hasContent) return children;

  const childProps = children.props as {
    disabled?: boolean;
    title?: string;
    onPointerEnter?: (event: PointerEvent<HTMLElement>) => void;
    onPointerLeave?: (event: PointerEvent<HTMLElement>) => void;
    onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
    onFocus?: (event: FocusEvent<HTMLElement>) => void;
    onBlur?: (event: FocusEvent<HTMLElement>) => void;
    "aria-describedby"?: string;
  };
  const childDisabled = Boolean(childProps.disabled);
  const childRef = (children as unknown as { ref?: Ref<HTMLElement> }).ref;
  const portalTarget = typeof document !== "undefined" ? getGlassPortalTarget() : null;

  const bubble = open && portalTarget
    ? createPortal(
        <div
          ref={tipRef}
          id={id}
          role="tooltip"
          style={position ? { left: position.left, top: position.top } : { left: 0, top: 0, visibility: "hidden" }}
          className={cn(
            "pointer-events-none fixed z-[90] inline-flex max-w-xs items-center gap-1.5 whitespace-nowrap rounded-lg",
            "border border-border bg-popover/95 px-2.5 py-1.5 text-xs font-medium text-popover-foreground shadow-lg backdrop-blur-md",
            "animate-tooltip-in",
            "[.glass_&]:border-[hsl(var(--glass-border))] [.glass_&]:bg-[hsl(var(--glass-strong))] [.glass_&]:shadow-glass",
          )}
        >
          <span>{content}</span>
          {shortcut ? (
            <kbd className="rounded border border-border/80 bg-muted/70 px-1 py-px font-mono text-[10px] leading-none text-muted-foreground">
              {shortcut}
            </kbd>
          ) : null}
        </div>,
        portalTarget,
      )
    : null;

  if (childDisabled) {
    return (
      <>
        <span
          ref={triggerRef}
          tabIndex={0}
          aria-describedby={open ? id : undefined}
          className={cn("inline-flex cursor-not-allowed outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:rounded-xl", wrapperClassName)}
          onPointerEnter={scheduleOpen}
          onPointerLeave={hide}
          onFocus={scheduleOpen}
          onBlur={hide}
        >
          {cloneElement(children, { title: undefined })}
        </span>
        {bubble}
      </>
    );
  }

  const trigger = cloneElement(children, {
    ref: (node: HTMLElement | null) => {
      triggerRef.current = node;
      assignRef(childRef, node);
    },
    title: undefined,
    "aria-describedby": open
      ? [childProps["aria-describedby"], id].filter(Boolean).join(" ")
      : childProps["aria-describedby"],
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      childProps.onPointerEnter?.(event);
      scheduleOpen();
    },
    onPointerLeave: (event: PointerEvent<HTMLElement>) => {
      childProps.onPointerLeave?.(event);
      hide();
    },
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      childProps.onPointerDown?.(event);
      hide();
    },
    onFocus: (event: FocusEvent<HTMLElement>) => {
      childProps.onFocus?.(event);
      if (event.currentTarget.matches?.(":focus-visible")) scheduleOpen();
    },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      childProps.onBlur?.(event);
      hide();
    },
  });

  return (
    <>
      {trigger}
      {bubble}
    </>
  );
}

export default Tooltip;
