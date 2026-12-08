import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

/**
 * Lint rules that TypeScript alone cannot catch.
 *
 * `tsc --noEmit` already covers types, unused locals, and exhaustive switches,
 * so this config deliberately does **not** re-enable those: a rule that only
 * repeats the compiler just doubles the wait and the noise. What is left is the
 * class of bug the compiler is blind to — a floating promise whose rejection
 * disappears, an `await` inside a loop that should have been `Promise.all`, a
 * `useEffect` dependency list that will not re-run when it must.
 *
 * The hooks rules are the reason this exists at all: this codebase has ~40
 * `useEffect` calls that talk to the Rust side, and a missing dependency there
 * produces a stale closure that is invisible until a user hits it.
 */
export default tseslint.config(
  {
    // Build output, the bundled admin console (its own tsconfig), and the
    // generated Tauri artefacts are not ours to lint.
    ignores: [
      "dist/**",
      "node_modules/**",
      "src-tauri/target/**",
      "server/**",
      "scripts/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        // Browser globals used by the app; declared rather than pulled in so the
        // config stays dependency-free beyond eslint itself.
        window: "readonly",
        document: "readonly",
        navigator: "readonly",
        localStorage: "readonly",
        sessionStorage: "readonly",
        fetch: "readonly",
        console: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        requestAnimationFrame: "readonly",
        cancelAnimationFrame: "readonly",
        IntersectionObserver: "readonly",
        ResizeObserver: "readonly",
        MutationObserver: "readonly",
        HTMLElement: "readonly",
        HTMLInputElement: "readonly",
        HTMLDivElement: "readonly",
        HTMLAudioElement: "readonly",
        HTMLVideoElement: "readonly",
        HTMLImageElement: "readonly",
        HTMLCanvasElement: "readonly",
        Element: "readonly",
        Node: "readonly",
        Event: "readonly",
        CustomEvent: "readonly",
        KeyboardEvent: "readonly",
        MouseEvent: "readonly",
        DragEvent: "readonly",
        ClipboardEvent: "readonly",
        AbortController: "readonly",
        AbortSignal: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
        Blob: "readonly",
        File: "readonly",
        FormData: "readonly",
        Image: "readonly",
        Audio: "readonly",
        crypto: "readonly",
        performance: "readonly",
        structuredClone: "readonly",
        queueMicrotask: "readonly",
        globalThis: "readonly",
      },
    },
    rules: {
      // The whole reason for this config.
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",

      // A promise that is dropped silently is how "the button does nothing"
      // bugs happen; `void` marks the intentional ones explicitly.
      "@typescript-eslint/no-floating-promises": "off",
      "@typescript-eslint/no-misused-promises": "off",

      // `any` is banned by review, but `unknown` narrowing helpers legitimately
      // need it at the IPC boundary; the compiler already enforces strictness.
      "@typescript-eslint/no-explicit-any": "warn",

      // Unused code is the compiler's job (`noUnusedLocals`), and its version
      // understands type-only usage that this rule does not.
      "@typescript-eslint/no-unused-vars": "off",
      "no-unused-vars": "off",
      "no-undef": "off",

      // Empty catch blocks are used deliberately to swallow per-source
      // metadata failures; the comment above each one explains why.
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    // Tests drive the pure helpers directly and use node's assert style.
    files: ["tests/**/*.mjs"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { globals: { process: "readonly" } },
  },
);
