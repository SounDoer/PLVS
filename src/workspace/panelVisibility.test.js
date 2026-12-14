import { expect, it } from "vitest";
import { MODULE_CATALOG } from "./moduleCatalog.js";
import { shouldMountSplitBody } from "./panelVisibility.js";

it.each(Object.keys(MODULE_CATALOG))("restores %s when fullscreen closes", (id) => {
  expect(shouldMountSplitBody(id, null)).toBe(true);
});

it.each(["loudness", "waveform", "spatial-scope"])(
  "releases the hidden %s body even when another instance is fullscreen",
  (id) => {
    expect(shouldMountSplitBody(id, id)).toBe(false);
    expect(shouldMountSplitBody(id, "levelMeter-2")).toBe(false);
  }
);

it.each(["levelMeter", "stats", "vectorscope", "spectrum", "spectrogram", "stereo-map", "future"])(
  "keeps %s mounted unless explicitly safe to rebuild",
  (id) => {
    expect(shouldMountSplitBody(id, "loudness")).toBe(true);
  }
);
