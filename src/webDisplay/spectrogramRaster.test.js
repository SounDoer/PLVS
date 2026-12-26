import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { spectrogramKernel } from "../../scripts/spectrogram-kernel.mjs";
import { createSpectrogramRaster } from "./spectrogramRaster.js";
import { paintSpectrogramImageData } from "../hooks/useSpectrogramCanvas.js";
import { heatmapProjection } from "../math/heatmapProjection.js";

let encoded;
beforeAll(async () => {
  encoded = await spectrogramKernel();
});
beforeEach(() => {
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(data, width, height) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    }
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const W = 17,
  H = 13;
const bands = [{ fCenter: 100 }, { fCenter: 5000 }];
const projection = heatmapProjection(bands, H, 20, 20000, 2);
const palette = Uint8Array.from({ length: 768 }, (_, i) => i % 251);
const rows = Array.from({ length: 90 }, (_, i) => ({
  timestampMs: i * 40,
  dbList: [-90 + i, -10 - i / 2],
  bands,
}));
function render(cache, plan, items, offset) {
  const view = {
    length: items.length,
    timestampAt: (i) => items[i].timestampMs,
    rowAt: (i) => items[i],
  };
  const times = new Float64Array(W);
  const image = cache.imageData;
  const ok = paintSpectrogramImageData(
    image,
    view,
    0,
    items.length - 1,
    offset,
    80 * 40,
    40,
    projection,
    palette,
    -90,
    0,
    W,
    times,
    true,
    null,
    plan
  );
  expect(ok).not.toBe(false);
  return { pixels: image.data, times };
}

it.each(["wasm", "blocked", "missing", "partial"])(
  "matches direct pixels, gaps and times as the dense window changes (%s)",
  (mode) => {
    const raster = createSpectrogramRaster(mode === "blocked" ? "invalid" : encoded);
    const cache = { W, H };
    let traps = 0;
    const wasm = globalThis.WebAssembly;
    if (mode === "missing") vi.stubGlobal("WebAssembly", undefined);
    if (mode === "partial") {
      vi.spyOn(wasm, "Instance").mockImplementation(function (module, imports) {
        const { exports } = new OriginalInstance(module, imports);
        const { batch, scan, cursor } = exports;
        const memory = imports.env.memory;
        if (
          typeof batch !== "function" ||
          !(cursor instanceof WebAssembly.Global) ||
          !(memory instanceof WebAssembly.Memory)
        )
          throw Error("invalid fixture");
        return /** @type {WebAssembly.Instance} */ ({
          exports: {
            scan,
            cursor,
            batch(...args) {
              if (args[1] === 1) return batch(...args);
              traps++;
              // Complete the saves for row 4 before spoiling it and rejecting the write.
              batch(args[0], 5, ...args.slice(2));
              new Uint32Array(memory.buffer, cursor.value, W).fill(0xdeadbeef);
              throw new WebAssembly.RuntimeError("interrupted");
            },
          },
        });
      });
    }
    const items = rows.slice();
    for (let step = 0; step < 25; step++) {
      if (step === 8) items.splice(40, 6);
      if (step === 13) items.splice(40, 0, ...rows.slice(40, 46));
      if (step === 17) items[46] = { ...items[46], dbList: [0, 0] };
      const offset = step * 13;
      const { plan } = raster.prepare(cache, 80, true, true);
      const expected = render(
        { imageData: new ImageData(new Uint8ClampedArray(W * H * 4), W, H) },
        null,
        items,
        offset
      );
      expect(render(cache, plan, items, offset)).toEqual(expected);
    }
    if (mode === "partial") expect(traps).toBe(1);
    expect(raster.bytes).toBeGreaterThan(0);
    raster.release(cache);
    expect(raster.bytes).toBe(0);
  }
);
const OriginalInstance = WebAssembly.Instance;

it("budgets small and large views together and frees space for a returning panel", () => {
  const budget = 2 * 1024 * 1024;
  const raster = createSpectrogramRaster(encoded, budget);
  const panels = Array.from({ length: 4 }, () => ({ W: 540, H: 850, imageData: null }));
  for (let i = 0; i < 4; i++) {
    for (const c of panels) {
      raster.prepare(c, 1355, true, true);
      expect(raster.bytes).toBeLessThanOrEqual(budget);
    }
  }
  expect(panels.filter((p) => p.imageData)).toHaveLength(2);
  const last = panels.pop();
  panels.forEach((c) => raster.release(c));
  expect(raster.prepare(last, 1355, true, true).plan).toBeDefined();
  for (let i = 0; i < 4; i++) raster.prepare(last, 1355, true, false);
  expect(raster.bytes).toBe(0);
  expect(raster.prepare(last, 180, true, true).rows).toBeGreaterThanOrEqual(180);
  expect(raster.bytes).toBeLessThan(budget);
  raster.release(last);
  expect(raster.bytes).toBe(0);
});
