import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
// @ts-expect-error type error without @types/node package
import process from "node:process";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],

  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },

  optimizeDeps: {
    entries: ["index.html"],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 14200,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 14201,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: [
        "**/src-tauri/**",
        "**/.tmp/**",
        "**/dist/**",
        "**/server/**",
        "**/cloudflare/**",
        "**/supabase/**",
      ],
    },
  },

  build: {
    // hls.js is 600 kB and only loads when a Steam trailer is opened, so the
    // default 500 kB warning would fire on a chunk nobody loads on startup.
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        // Splitting the framework out keeps the app chunk small enough that a
        // code change does not invalidate the cached React bytes, which matters
        // because the WebView reloads the whole bundle on every dev rebuild.
        manualChunks: {
          react: ["react", "react-dom", "react-router-dom"],
        },
      },
    },
  },
}));
