import { defineConfig } from "vite";
import { fileURLToPath, URL } from "node:url";
import { spectrogramKernel } from "./scripts/spectrogram-kernel.mjs";
import base from "./vite.config.js";

// The Web Display build: the read-only Workspace as a browser page that PLVS serves to a
// tablet or phone on the LAN. It shares sources, plugins and aliases with `vite.config.js`, but
// - exposes only VITE_ variables, so `isTauri()` stays false even inside `tauri build`, where
//   TAURI_ENV_* is set;
// - marks the bundle as the Web Display (`isWebDisplay()` in `src/ipc/env.js`);
// - writes to dist/web-display/ after the desktop build, so Tauri embeds it with the app;
// - uses relative asset URLs, so PLVS can serve the folder under any path.
const { test: _test, build: _build, server: _server, envPrefix: _envPrefix, ...shared } = base;

export default defineConfig({
  ...shared,
  envPrefix: ["VITE_"],
  define: {
    "import.meta.env.VITE_PLVS_WEB_DISPLAY": JSON.stringify("1"),
    "import.meta.env.PLVS_SPECTROGRAM_KERNEL": JSON.stringify(await spectrogramKernel()),
  },
  base: "./",
  server: {
    port: Number(process.env.PLVS_WEB_DISPLAY_DEV_PORT ?? 1499),
    strictPort: true,
    // Developing against a running desktop: forward the display socket to its Web Display port.
    proxy: {
      "/ws": {
        target: `ws://127.0.0.1:${process.env.PLVS_WEB_DISPLAY_PORT ?? 8799}`,
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist/web-display",
    emptyOutDir: true,
    // iPadOS and iOS Safari 16 and Chromium-based tablets.
    target: ["safari16", "chrome105"],
    minify: !process.env.TAURI_DEBUG,
    sourcemap: !!process.env.TAURI_DEBUG || process.env.PLVS_BUILD_SOURCEMAP === "1",
    rollupOptions: {
      input: {
        "web-display": fileURLToPath(new URL("./web-display.html", import.meta.url)),
      },
    },
    chunkSizeWarningLimit: 900,
  },
});
