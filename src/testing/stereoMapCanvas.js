import { vi } from "vitest";
import { standIn } from "./standIn.js";
import { BUILTIN_THEMES_V2 } from "../theme/builtinThemesV2.js";
import { compileTheme } from "../theme/compileTheme.js";

// jsdom has no canvas layout. Match the chart dimensions used for pointer coordinates.
export function sizeStereoMapCanvas() {
  vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(260);
}

// Record path snapshots and gradient stops only for tests that inspect drawing.
function gradientStub() {
  const stops = [];
  return {
    stops,
    addColorStop: vi.fn((offset, color) => {
      stops.push({ offset, color });
    }),
  };
}

function contextStub() {
  let currentPath = [];
  const filledPaths = [];
  const strokedPaths = [];
  const strokedColors = [];
  const gradients = [];
  const ctx = {
    filledPaths,
    strokedPaths,
    strokedColors,
    gradients,
    fillStyle: "",
    strokeStyle: "",
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: "butt",
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    createLinearGradient: vi.fn(() => {
      const gradient = gradientStub();
      gradients.push(gradient);
      return gradient;
    }),
    beginPath: vi.fn(() => {
      currentPath = [];
    }),
    closePath: vi.fn(() => {
      currentPath.push({ command: "closePath" });
    }),
    moveTo: vi.fn((x, y) => {
      currentPath.push({ command: "moveTo", x, y });
    }),
    lineTo: vi.fn((x, y) => {
      currentPath.push({ command: "lineTo", x, y });
    }),
    fill: vi.fn(() => {
      filledPaths.push(currentPath.map((entry) => ({ ...entry })));
    }),
    stroke: vi.fn(() => {
      strokedPaths.push(currentPath.map((entry) => ({ ...entry })));
      strokedColors.push(ctx.strokeStyle);
    }),
  };
  return ctx;
}

export function mockCanvas() {
  const ctx = contextStub();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
  return ctx;
}

export function mockCanvasPerElement() {
  const ctxByCanvas = new WeakMap();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
    if (!ctxByCanvas.has(this)) ctxByCanvas.set(this, contextStub());
    return ctxByCanvas.get(this);
  });
  return ctxByCanvas;
}

export function mockStereoMapColors() {
  return vi.spyOn(window, "getComputedStyle").mockReturnValue(
    /** @type {ReturnType<typeof window.getComputedStyle>} */ ({
      getPropertyValue: (name) =>
        ({
          "--ui-stereo-map-primary": "#111111",
          "--ui-stereo-map-primary-snap": "#111111",
          "--ui-stereo-map-secondary": "#222222",
          "--ui-stereo-map-secondary-snap": "#222222",
          "--ui-stereo-map-critical-range": "#444444",
          "--ui-stereo-map-warning-range": "#333333",
          "--ui-stereo-map-safe-range": "#555555",
          "--border": "#666666",
        })[name] ?? "",
    })
  );
}
function hexToRgb(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}

export const STEREO_MAP_PRIMARY_CSS = hexToRgb(
  compileTheme(BUILTIN_THEMES_V2["plvs-dark"]).canvas["stereoMap.primary"]
);
