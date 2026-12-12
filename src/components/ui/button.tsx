import { forwardRef } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Visual weight of a {@link Button}. */
export type ButtonVariant =
  | "default"
  | "secondary"
  | "outline"
  | "ghost"
  | "destructive";

/** Size of a {@link Button}. */
export type ButtonSize = "sm" | "md" | "lg" | "icon";

const VARIANTS: Record<ButtonVariant, string> = {
  default: "border border-transparent bg-primary text-primary-foreground hover:bg-primary/90",
  secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
  outline:
    "border border-border bg-card/60 text-foreground hover:border-primary/35 hover:bg-accent hover:text-accent-foreground",
  ghost: "bg-transparent hover:bg-accent hover:text-accent-foreground",
  destructive:
    "bg-destructive text-destructive-foreground hover:bg-destructive/90",
};

/**
 * Variants whose own background would otherwise sit as an opaque slab on top
 * of a glass pane. A translucent share of the accent tint keeps the frosted
 * look while preserving the visual weight difference between variants.
 *
 * These are gated on `[.glass_&]` — the arbitrary variant Tailwind emits for
 * "an ancestor carries `.glass`" — so they are inert under light/dark.
 */
const GLASS_VARIANTS: Record<ButtonVariant, string> = {
  // The pane behind a button already blurs the backdrop. Keep dense rows
  // inexpensive and avoid a second halo around each transparent action.
  default: "[.glass_&]:bg-primary/95 [.glass_&]:hover:bg-primary",
  secondary: "[.glass_&]:bg-white/10 [.glass_&]:hover:bg-white/15",
  outline: "[.glass_&]:bg-white/5 [.glass_&]:hover:bg-white/10",
  ghost: "[.glass_&]:shadow-none [.glass_&]:hover:bg-white/10",
  destructive: "[.glass_&]:bg-destructive/95 [.glass_&]:hover:bg-destructive",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-xs",
  md: "h-9 px-4 text-sm",
  lg: "h-10 px-6 text-sm",
  icon: "h-9 w-9",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner and blocks interaction. */
  loading?: boolean;
  children?: ReactNode;
}

/**
 * The class list a {@link Button} renders.
 *
 * Router `<Link>`s cannot be a `Button`, but they still have to look like one —
 * a plain underlined text link next to real buttons reads as an afterthought.
 * Exporting the treatment (instead of duplicating the utility soup at each call
 * site) keeps both paths in sync when the visual language changes.
 */
export function buttonClassName({
  variant = "default",
  size = "md",
  className,
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
} = {}) {
  return cn(
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-xl font-medium",
    "whitespace-nowrap outline-none",
    // Shared press feedback and reduced-motion handling live in index.css.
    "tap",
    "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
    "disabled:pointer-events-none disabled:opacity-50",
    VARIANTS[variant],
    SIZES[size],
    // A subtle inner highlight so primary buttons read as raised on the
    // glass theme without every caller having to opt in.
    "shadow-[inset_0_1px_0_0_hsl(0_0%_100%_/_0.12)]",
    GLASS_VARIANTS[variant],
    className,
  );
}

// Animate only the decorative layer, leaving button positioning and focus rings intact.
function showPress(button: HTMLButtonElement, point?: { clientX: number; clientY: number }) {
  if (!button.animate || !matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
  const rect = button.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = point ? point.clientX - rect.left : rect.width / 2;
  const y = point ? point.clientY - rect.top : rect.height / 2;
  const radius = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y));
  const at = `at ${x}px ${y}px`;
  button.animate([
    { clipPath: `circle(0px ${at})`, opacity: 0.21 },
    { clipPath: `circle(${radius}px ${at})`, opacity: 0 },
  ], { pseudoElement: "::after", duration: 380, easing: "cubic-bezier(.2,.65,.25,1)" });
}

/**
 * Themed button. Forwards every native `<button>` prop, so `title`, `type`,
 * `disabled` and event handlers behave as usual.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    { className, variant = "default", size = "md", loading, disabled, children, ...props },
    ref,
  ) {
    return (
      <button
        ref={ref}
        disabled={disabled || loading}
        className={buttonClassName({ variant, size, className: cn("relative press-wave", className) })}
        {...props}
        onPointerDown={event => {
          props.onPointerDown?.(event);
          if (event.isPrimary && event.button === 0 && !event.defaultPrevented) showPress(event.currentTarget, event);
        }}
        onClick={event => {
          if (!event.detail) showPress(event.currentTarget);
          props.onClick?.(event);
        }}
      >
        {loading ? (
          <span
            aria-hidden
            className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
          />
        ) : null}
        {children}
      </button>
    );
  },
);

export default Button;
