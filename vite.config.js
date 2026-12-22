import { defineConfig } from "vite";
import { configDefaults } from "vitest/config";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;

// https://v2.tauri.app/start/frontend/vite/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  clearScreen: false,
  server: {
    // A linked worktree's dev app gets its own port from scripts/run-tauri-dev.mjs (ADR 0028).
    port: Number(process.env.PLVS_DEV_PORT ?? 1420),
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // A watched directory cannot be renamed on Windows, and `website:build` replaces
      // `artifacts/website` by rename, so `npm run check` fails beside a running dev app.
      // A linked worktree's dev app writes its app data into `.dev-data` continuously.
      ignored: ["**/src-tauri/**", "**/artifacts/**", "**/.dev-data/**"],
    },
  },
  test: {
    // Opt in to jsdom per file with `/** @vitest-environment jsdom */`. Building a jsdom costs
    // ~1.4s per file, and most suites here are pure logic (math, layout, protocol) that never
    // touch the DOM — defaulting every file to jsdom spent ~115s of aggregate setup to run 0.76s
    // of assertions. A file that needs the DOM and forgets the docblock fails loudly.
    environment: "node",
    globals: true,
    // Vitest sizes its pool from logical cores, which oversubscribes a hybrid CPU: on a
    // 24-thread machine, halving the pool left wall time unchanged and cut per-test time, which
    // is the headroom that keeps tests under the 5s timeout when other programs are busy. CI
    // runners are small and have not shown these timeouts, so they keep the default.
    maxWorkers: process.env.CI ? undefined : "50%",
    // The timeout exists to catch a hung test, not to measure speed. With every core saturated,
    // file-heavy suites that take 0.2s idle were measured at 4.5s, so the 5s default failed tests
    // on machine load alone.
    testTimeout: 15_000,
    // Silences jsdom's "getContext not implemented" stderr spam from canvas-backed components.
    setupFiles: ["./vitest.setup.js"],
    // Nested git worktrees live under one prefix per agent -- see AGENTS.md -- with their own
    // node_modules. Their test files sit outside the default node_modules exclude, and collecting
    // them breaks this repo's suites two ways: importing them pulls in a second React copy, and
    // the `@` alias resolves to this checkout's src, so a worktree's tests run against code they
    // were never written for and fail somewhere that looks unrelated. All three prefixes are
    // listed even where no worktree exists today: a missing one only shows up once a worktree
    // happens to be open. Spread the defaults — setting exclude replaces them, and dropping
    // **/node_modules/** would be far worse than the problem being fixed.
    exclude: [
      ...configDefaults.exclude,
      "**/.claude/**",
      "**/.codex/**",
      "**/.cursor/**",
      // Marketing tooling has its own suite: `npm run test:marketing`.
      "scripts/marketing/**",
      // Generated preview sites can contain JavaScript named `*.test.js`; they are output, not
      // part of PLVS's test suite.
      "**/artifacts/**",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov", "json-summary"],
      include: ["src/**/*.{js,jsx}"],
      exclude: ["src/generated/**", "src/components/ui/**"],
    },
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    // Tauri injects TAURI_ENV_PLATFORM during `tauri build`; plain `vite build` must keep a modern target.
    target: (() => {
      const p = process.env.TAURI_ENV_PLATFORM;
      if (p === "windows") return "chrome105";
      if (p === "darwin" || p === "linux" || p === "android" || p === "ios") return "safari16";
      return undefined;
    })(),
    minify: !process.env.TAURI_DEBUG,
    // PLVS_BUILD_SOURCEMAP is for profiling, and is deliberately not TAURI_DEBUG: that one also
    // turns minification off, which changes the very shape being measured. This keeps the shipped
    // code exactly as it ships and only emits the map beside it, so a recorded frame can be named
    // (`scripts/webview-cpu-profile.mjs --dist`).
    sourcemap: !!process.env.TAURI_DEBUG || process.env.PLVS_BUILD_SOURCEMAP === "1",
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL("./index.html", import.meta.url)),
        "dock-header": fileURLToPath(new URL("./dock-header.html", import.meta.url)),
        "dock-settings": fileURLToPath(new URL("./dock-settings.html", import.meta.url)),
        "dock-update": fileURLToPath(new URL("./dock-update.html", import.meta.url)),
        "tray-workbench": fileURLToPath(new URL("./tray-workbench.html", import.meta.url)),
      },
    },
    // PLVS is a local Tauri app with one primary route; keep the warning for real growth.
    chunkSizeWarningLimit: 900,
  },
});
