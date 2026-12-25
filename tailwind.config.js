/**
 * Tailwind configuration.
 *
 * Both glass variants use dark surfaces. Keep the OS dark class separate
 * so the midnight palette can still be selected independently.
 *
 * Everything motion-related lives here as named `keyframes` / `animation`
 * utilities so components never need inline `style` objects.
 *
 * @type {import('tailwindcss').Config}
 */
// Glass tokens already include alpha. Multiply it for utilities like
// bg-muted/40 instead of emitting an invalid second slash in hsl().
function surfaceColor(token) {
  return ({ opacityValue, opacityVariable } = {}) => {
    const color = `hsl(var(--${token}))`;
    return opacityVariable || opacityValue == null
      ? color
      : `color-mix(in srgb, ${color} calc(${opacityValue} * 100%), transparent)`;
  };
}

export default {
  darkMode: ["class", ":is(.dark, .glass)"],
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        border: surfaceColor("border"),
        input: surfaceColor("input"),
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: surfaceColor("secondary"),
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: surfaceColor("muted"),
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: surfaceColor("accent"),
          foreground: "hsl(var(--accent-foreground))",
        },
        card: {
          DEFAULT: surfaceColor("card"),
          foreground: "hsl(var(--card-foreground))",
        },
        /**
         * Glass surfaces. Only meaningful under the `glass` theme — the
         * variables themselves are declared in `src/index.css` so they can
         * carry alpha (`hsl(var(--glass))`).
         */
        glass: {
          DEFAULT: "hsl(var(--glass))",
          strong: "hsl(var(--glass-strong))",
          tile: "hsl(var(--glass-tile-bg))",
          border: "hsl(var(--glass-border))",
          highlight: "hsl(var(--glass-highlight))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
        // Roomier corner used by glass panes so they read as a lens/droplet.
        xl: "calc(var(--radius) + 6px)",
      },
      /**
       * Motion budget: 120–220 ms. Anything longer feels sluggish in a desktop
       * app, so these tokens are the ceiling rather than a suggestion.
       */
      transitionDuration: {
        120: "120ms",
        160: "160ms",
        180: "180ms",
        220: "220ms",
      },
      transitionTimingFunction: {
        // Slight overshoot-free "settle": fast out, gentle in.
        smooth: "cubic-bezier(0.22, 1, 0.36, 1)",
        snap: "cubic-bezier(0.4, 0, 0.2, 1)",
      },
      keyframes: {
        /** Plain fade for route content, scrims and lazy-load fallbacks. */
        "fade-in": {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
        /** Scrim fade-out for closing dialogs. */
        "fade-out": {
          from: { opacity: "1" },
          to: { opacity: "0" },
        },
        /** Dialog panel: fade + small scale-up (never from 0 — that reads as a pop). */
        "dialog-in": {
          from: { opacity: "0", transform: "translateY(3px) scale(0.985)" },
          to: { opacity: "1", transform: "none" },
        },
        /** Dialog panel exit: symmetric fade + gentle shrink. */
        "dialog-out": {
          from: { opacity: "1", transform: "none" },
          to: { opacity: "0", transform: "translateY(3px) scale(0.985)" },
        },
        /** Themed tooltip bubble entrance. */
        "tooltip-in": {
          from: { opacity: "0", transform: "scale(0.96)" },
          to: { opacity: "1", transform: "none" },
        },
        /** Skeleton sweep: background-position travels across the element. */
        shimmer: {
          "100%": { transform: "translateX(100%)" },
        },
        /** Indeterminate progress bar fill. */
        "progress-slide": {
          from: { transform: "translateX(-100%)" },
          to: { transform: "translateX(320%)" },
        },
        /** Slow, organic drift for the glass background blobs. */
        "blob-drift-a": {
          "0%, 100%": { transform: "translate3d(0, 0, 0) scale(1)" },
          "50%": { transform: "translate3d(6%, -5%, 0) scale(1.12)" },
        },
        "blob-drift-b": {
          "0%, 100%": { transform: "translate3d(0, 0, 0) scale(1.08)" },
          "50%": { transform: "translate3d(-7%, 6%, 0) scale(0.94)" },
        },
        "blob-drift-c": {
          "0%, 100%": { transform: "translate3d(0, 0, 0) scale(0.96)" },
          "50%": { transform: "translate3d(4%, 7%, 0) scale(1.1)" },
        },
      },
      animation: {
        "fade-in": "fade-in 160ms ease-out both",
        "fade-out": "fade-out 140ms ease-in both",
        "dialog-in": "dialog-in 160ms cubic-bezier(0.22, 1, 0.36, 1) backwards",
        "dialog-out": "dialog-out 140ms cubic-bezier(0.4, 0, 1, 1) both",
        "tooltip-in": "tooltip-in 120ms cubic-bezier(0.22, 1, 0.36, 1) both",
        shimmer: "shimmer 1.6s ease-in-out infinite",
        "progress-slide": "progress-slide 1.25s cubic-bezier(0.4, 0, 0.2, 1) infinite",
        "blob-a": "blob-drift-a 22s ease-in-out infinite",
        "blob-b": "blob-drift-b 28s ease-in-out infinite",
        "blob-c": "blob-drift-c 34s ease-in-out infinite",
      },
      boxShadow: {
        /** Lift for a hovered interactive surface. */
        lift: "0 8px 24px -6px rgb(0 0 0 / 0.35)",
        /** Coloured float shadow — never pure black, that kills the glass look. */
        glass:
          "0 8px 32px -8px var(--glass-shadow), inset 0 1px 0 0 var(--glass-highlight)",
        "glass-lg":
          "0 18px 48px -12px var(--glass-shadow), inset 0 1px 0 0 var(--glass-highlight)",
      },
      backdropBlur: {
      // 与 glass-appearance / index.css 的 --glass-blur 保持同一来源：
      // 用户调整玻璃模糊时会同步影响 backdrop-blur-glass 工具类。
      glass: "24px",
      "glass-strong": "28px",
      },
    },
  },
  plugins: [],
};
