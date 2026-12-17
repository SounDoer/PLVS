// Run with node scripts/waveform-shimmer-probe.mjs. Exercise the standalone
// shader on fixed peaks so only the subpixel scroll phase can change the ink.
import process from "node:process";
import { chromium } from "playwright";
import { build } from "vite";

const [bundle] = await build({
  configFile: false,
  logLevel: "error",
  build: {
    write: false,
    lib: {
      entry: "src/components/panels/waveformWebGL.js",
      name: "waveform",
      formats: ["iife"],
    },
  },
});
const browser = await chromium.launch({
  channel: process.platform === "win32" ? "msedge" : undefined,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: bundle.output[0].code });
  const results = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    const renderer = window.waveform.createWaveformWebGL(canvas);
    if (!renderer) throw new Error("Waveform WebGL2 unavailable");
    const gl = canvas.getContext("webgl2");
    return [1, 1.5, 2].map((scale) => {
      const width = (canvas.width = 400 * scale);
      const height = (canvas.height = 56 * scale);
      const pixels = new Uint8Array(width * height * 4);
      let seed = 17;
      const peak = () => 0.2 + 0.48 * ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const lane = {
        mins: Array.from({ length: width + 1 }, () => -peak()),
        maxes: Array.from({ length: width + 1 }, peak),
        bucketCount: width + 1,
        firstBucket: 0,
        lastBucket: width,
        timePixels: width,
        themeColors: { trace: "#ffffff", centroid: "#ffffff" },
      };
      const bands = new Float32Array([height, 56, 0]);
      const style = { timeCss: 400, envelopeWidth: 1, traceWidth: 1.5 };
      const ink = Array.from({ length: 32 }, (_, step) => {
        if (!renderer.draw([{ ...lane, fracPhase: step / 32 }], bands, style))
          throw new Error("Waveform draw failed");
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let total = 0;
        for (let i = 3; i < pixels.length; i += 4) total += pixels[i];
        return total;
      });
      return { scale, variation: 1 - Math.min(...ink) / Math.max(...ink) };
    });
  });
  console.table(results);
  // The single-sample shader varied by 7–20%. Allow some rasterization noise.
  if (results.some(({ variation }) => !(variation < 0.02))) throw new Error("Waveform flicker");
} finally {
  await browser.close();
}
