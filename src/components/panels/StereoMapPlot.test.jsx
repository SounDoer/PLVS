/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";

import { StereoMapPlot, hitsStereoMapEdge } from "./StereoMapPlot.jsx";

const dprWatch = vi.hoisted(() => ({ onChange: null }));
vi.mock("../../lib/devicePixelRatioWatch.js", () => ({
  watchDevicePixelRatio: (onChange) => {
    dprWatch.onChange = onChange;
    return () => {};
  },
}));

const TEST_CHANNEL_COLORS = {
  primary: "#ff0000",
  secondary: "#0000ff",
  primarySnapshot: "#aa0000",
  secondarySnapshot: "#0000aa",
  grid: "#888888",
  good: "#0000ff",
  warning: "#00ff00",
  critical: "#ff0000",
  goodHistory: "#000088",
  warningHistory: "#008800",
  criticalHistory: "#880000",
};
import { STEREO_MAP_MODES } from "../../math/stereoMapMath.js";
import { applyThemeToDocument } from "../../uiPreferences.js";

import { standIn } from "../../testing/standIn.js";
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
  const filledColors = [];
  const strokedColors = [];
  const filledAlphas = [];
  const strokedAlphas = [];
  const gradients = [];
  const ctx = {
    filledPaths,
    strokedPaths,
    filledColors,
    strokedColors,
    filledAlphas,
    strokedAlphas,
    strokedWidths: [],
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
      filledColors.push(ctx.fillStyle);
      filledAlphas.push(ctx.globalAlpha);
    }),
    stroke: vi.fn(() => {
      strokedPaths.push(currentPath.map((entry) => ({ ...entry })));
      strokedColors.push(ctx.strokeStyle);
      strokedAlphas.push(ctx.globalAlpha);
      ctx.strokedWidths.push(ctx.lineWidth);
    }),
  };
  return ctx;
}

const RANGE = { lowerBound: -1, upperBound: 1 };

/** @param {{ invalidLast?: boolean }} [options] */
function threeBandPoints({ invalidLast = false } = {}) {
  return [
    { value: -0.5, opacity: 1, state: "ok" },
    { value: 0, opacity: 1, state: "ok" },
    invalidLast
      ? { value: 0, opacity: 1, state: "invalid" }
      : { value: 0.5, opacity: 1, state: "ok" },
  ];
}

describe("StereoMapPlot", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 1000,
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 260,
    });
  });

  it("draws one gradient-filled and stroked path per continuous run with Grid off", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, 1000, 10000]}
        points={threeBandPoints()}
        range={RANGE}
        themeColors={TEST_CHANNEL_COLORS}
        energyFadePercent={100}
      />
    );

    // One continuous run of 3 valid bands draws as a single path regardless of band count:
    // 1 curve stroke, 1 fill. This is the point of the gradient rewrite — a run's draw cost
    // no longer scales with how many bands (or how much the value swings between them) it contains.
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
    expect(ctx.fill).toHaveBeenCalledTimes(1);
    // One gradient serves both passes -- the fill's constant factor rides on globalAlpha -- so a
    // run costs one stop per band, not two.
    expect(ctx.gradients).toHaveLength(1);
    expect(ctx.gradients[0].stops).toHaveLength(3);
  });

  it("keeps live and held coordinates separate across changes of grid and zoom", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const plot = (center, max) => (
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, center, 10000]}
        xMinHz={100}
        xMaxHz={max}
        points={threeBandPoints()}
        range={RANGE}
        holdVisible
        holdValues={{ maximum: [1, 1, 1], minimum: [-1, -1, -1] }}
        themeColors={TEST_CHANNEL_COLORS}
      />
    );
    const { rerender } = render(plot(1000, 10000));
    expect(ctx.strokedPaths.at(-1)[1].x).toBeCloseTo(500);
    rerender(plot(100 * Math.sqrt(10), 10000));
    expect(ctx.strokedPaths.at(-1)[1].x).toBeCloseTo(250);
    rerender(plot(100 * Math.sqrt(10), 1000));
    expect(ctx.strokedPaths.at(-1)[1].x).toBeCloseTo(500);
    expect(ctx.strokedPaths.at(-1)[1].y).toBe(130);
    expect(ctx.filledPaths.at(-2)[2].y).toBe(0);
    expect(ctx.filledPaths.at(-1)[2].y).toBe(260);
  });

  it("breaks the curve at an invalid band instead of interpolating across it", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, 1000, 10000]}
        points={threeBandPoints({ invalidLast: true })}
        range={RANGE}
        themeColors={TEST_CHANNEL_COLORS}
      />
    );

    // One run (band0-band1); band2 is invalid so it never contributes a stop.
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
    expect(ctx.fill).toHaveBeenCalledTimes(1);
    expect(ctx.gradients[0].stops).toHaveLength(2);
  });

  it("keeps a run's varying opacity in the stops and only its constant fill factor on globalAlpha", () => {
    // Continuous modes draw one path per run, so opacity that varies *along* the run has to be
    // per-stop: a per-draw alpha would apply one edge's fade to the whole run. The fill's constant
    // factor is the one part that can ride on globalAlpha, which the canvas multiplies in.
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, 1000]}
        points={[
          { value: 0, opacity: 0.3, state: "ok" },
          { value: 0.5, opacity: 0.9, state: "ok" },
        ]}
        range={RANGE}
        themeColors={TEST_CHANNEL_COLORS}
        energyFadePercent={100}
      />
    );

    expect(ctx.strokedAlphas.at(-1)).toBe(1);
    expect(ctx.filledAlphas.at(-1)).toBeCloseTo(0.16, 5);
    const gradient = ctx.gradients[0];
    expect(gradient.stops[0].color).toMatch(/, 0\.3\)$/);
    expect(gradient.stops[1].color).toMatch(/, 0\.9\)$/);
  });

  it("applies Energy Fade Strength at draw time and redraws live", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const props = {
      mode: STEREO_MAP_MODES.CORRELATION,
      bandCentersHz: [100, 1000],
      points: [
        { value: 0, opacity: 0.25, state: "ok" },
        { value: 0.5, opacity: 1, state: "ok" },
      ],
      range: RANGE,
      themeColors: TEST_CHANNEL_COLORS,
    };
    const { rerender } = render(<StereoMapPlot {...props} energyFadePercent={75} />);

    const fadedAlpha = Number(ctx.gradients.at(-1).stops[0].color.match(/, ([\d.]+)\)$/)[1]);
    expect(fadedAlpha).toBeCloseTo(0.25 ** 0.75, 5);

    rerender(<StereoMapPlot {...props} energyFadePercent={0} />);
    const fullAlpha = Number(ctx.gradients.at(-1).stops[0].color.match(/, ([\d.]+)\)$/)[1]);
    expect(fullAlpha).toBe(1);
    expect(ctx.fill).toHaveBeenCalledTimes(2);
  });

  it("keeps fixed fill opacity when theme colors change", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const props = {
      mode: STEREO_MAP_MODES.CORRELATION,
      bandCentersHz: [100, 1000],
      points: threeBandPoints().slice(0, 2),
      range: RANGE,
    };
    const { rerender } = render(<StereoMapPlot {...props} themeColors={TEST_CHANNEL_COLORS} />);
    expect(ctx.filledAlphas.at(-1)).toBeCloseTo(0.16, 5);

    rerender(
      <StereoMapPlot {...props} themeColors={{ ...TEST_CHANNEL_COLORS, primary: "#ffffff" }} />
    );
    expect(ctx.filledAlphas.at(-1)).toBeCloseTo(0.16, 5);
    expect(ctx.fill).toHaveBeenCalledTimes(2);
  });

  it("colors Position mode as a continuous blend between the primary and secondary tokens", () => {
    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue(
      /** @type {ReturnType<typeof window.getComputedStyle>} */ ({
        getPropertyValue: (name) =>
          ({
            "--ui-stereo-map-primary": "#ff0000",
            "--ui-stereo-map-secondary": "#0000ff",
            "--border": "#888888",
          })[name] ?? "",
      })
    );
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.POSITION}
        bandCentersHz={[100, 1000]}
        points={[
          { value: -1, opacity: 1, state: "ok" },
          { value: 1, opacity: 1, state: "ok" },
        ]}
        range={RANGE}
        themeColors={TEST_CHANNEL_COLORS}
      />
    );
    styleSpy.mockRestore();

    // band0 (value -1, channelBlendT=0) is fully secondary (blue); band1 (value 1, t=1) fully
    // primary (red) — a continuous blend expressed as gradient stops, not a per-segment average.
    // The default 50% blend also inserts flat-color boundaries at -0.5 and +0.5.
    const gradient = ctx.gradients[0];
    expect(gradient.stops[0].color).toBe("rgba(0, 0, 255, 1)");
    expect(gradient.stops.at(-1).color).toBe("rgba(255, 0, 0, 1)");
  });

  it("limits Position mixing to Color Blend width and redraws a zero-width hard split", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const props = {
      mode: STEREO_MAP_MODES.POSITION,
      bandCentersHz: [100, 10000],
      points: [
        { value: -1, opacity: 1, state: "ok" },
        { value: 1, opacity: 1, state: "ok" },
      ],
      range: RANGE,
      themeColors: TEST_CHANNEL_COLORS,
    };
    const { rerender } = render(<StereoMapPlot {...props} colorBlendPercent={50} />);

    const halfBlendStops = ctx.gradients.at(-1).stops;
    expect(halfBlendStops.map(({ color }) => color)).toEqual([
      "rgba(0, 0, 255, 1)",
      "rgba(0, 0, 255, 1)",
      "rgba(255, 0, 0, 1)",
      "rgba(255, 0, 0, 1)",
    ]);
    expect(halfBlendStops.map(({ offset }) => offset)).toEqual([
      0,
      expect.closeTo(0.25),
      expect.closeTo(0.75),
      1,
    ]);

    rerender(<StereoMapPlot {...props} colorBlendPercent={0} />);
    const hardSplitStops = ctx.gradients.at(-1).stops;
    expect(hardSplitStops.map(({ color }) => color)).toEqual([
      "rgba(0, 0, 255, 1)",
      "rgba(0, 0, 255, 1)",
      "rgba(255, 0, 0, 1)",
      "rgba(255, 0, 0, 1)",
    ]);
    expect(hardSplitStops.map(({ offset }) => offset)).toEqual([
      0,
      expect.closeTo(0.5),
      expect.closeTo(0.5),
      1,
    ]);
    expect(ctx.fill).toHaveBeenCalledTimes(2);
  });

  it("emits descending Position blend boundaries in left-to-right order", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.POSITION}
        bandCentersHz={[100, 10000]}
        points={[
          { value: 1, opacity: 1, state: "ok" },
          { value: -1, opacity: 1, state: "ok" },
        ]}
        range={RANGE}
        themeColors={TEST_CHANNEL_COLORS}
        colorBlendPercent={50}
      />
    );
    expect(ctx.gradients.at(-1).stops).toEqual([
      { offset: 0, color: "rgba(255, 0, 0, 1)" },
      { offset: expect.closeTo(0.25), color: "rgba(255, 0, 0, 1)" },
      { offset: expect.closeTo(0.75), color: "rgba(0, 0, 255, 1)" },
      { offset: 1, color: "rgba(0, 0, 255, 1)" },
    ]);
  });

  it("keeps the zero-width hard split when a Position band lands exactly on center", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.POSITION}
        bandCentersHz={[100, 1000, 10000]}
        points={[
          { value: -1, opacity: 1, state: "ok" },
          { value: 0, opacity: 1, state: "ok" },
          { value: 1, opacity: 1, state: "ok" },
        ]}
        range={RANGE}
        themeColors={TEST_CHANNEL_COLORS}
        colorBlendPercent={0}
      />
    );

    const centerStops = ctx.gradients[0].stops.filter(({ offset }) =>
      Number.isFinite(offset) ? Math.abs(offset - 0.5) < 1e-10 : false
    );
    expect(centerStops.map(({ color }) => color)).toEqual([
      "rgba(0, 0, 255, 1)",
      "rgba(255, 0, 0, 1)",
    ]);
  });

  it("colors Correlation as Bad at -1 and Good at +1 via the three-stop signal tokens", () => {
    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue(
      /** @type {ReturnType<typeof window.getComputedStyle>} */ ({
        getPropertyValue: (name) =>
          ({
            "--ui-stereo-map-critical-range": "#ff0000",
            "--ui-stereo-map-warning-range": "#00ff00",
            "--ui-stereo-map-safe-range": "#0000ff",
            "--border": "#888888",
          })[name] ?? "",
      })
    );
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));

    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, 1000]}
        points={[
          { value: -1, opacity: 1, state: "ok" },
          { value: -1, opacity: 1, state: "ok" },
        ]}
        range={RANGE}
        themeColors={TEST_CHANNEL_COLORS}
      />
    );
    styleSpy.mockRestore();
    expect(ctx.gradients[0].stops[0].color).toBe("rgba(255, 0, 0, 1)");

    const ctx2 = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx2));
    const styleSpy2 = vi.spyOn(window, "getComputedStyle").mockReturnValue(
      /** @type {ReturnType<typeof window.getComputedStyle>} */ ({
        getPropertyValue: (name) =>
          ({
            "--ui-stereo-map-critical-range": "#ff0000",
            "--ui-stereo-map-warning-range": "#00ff00",
            "--ui-stereo-map-safe-range": "#0000ff",
            "--border": "#888888",
          })[name] ?? "",
      })
    );
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, 1000]}
        points={[
          { value: 1, opacity: 1, state: "ok" },
          { value: 1, opacity: 1, state: "ok" },
        ]}
        range={RANGE}
        themeColors={TEST_CHANNEL_COLORS}
      />
    );
    styleSpy2.mockRestore();
    expect(ctx2.gradients[0].stops[0].color).toBe("rgba(0, 0, 255, 1)");
  });

  it("colors M/S Ratio as a binary primary/secondary split by sign, merging same-color segments", () => {
    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue(
      /** @type {ReturnType<typeof window.getComputedStyle>} */ ({
        getPropertyValue: (name) =>
          ({
            "--ui-stereo-map-primary": "#ff0000",
            "--ui-stereo-map-secondary": "#0000ff",
            "--border": "#888888",
          })[name] ?? "",
      })
    );
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.MS_RATIO_DB}
        bandCentersHz={[100, 500, 1000, 5000]}
        points={[
          { value: -2, opacity: 1, state: "ok" },
          { value: -2, opacity: 1, state: "ok" },
          { value: 2, opacity: 1, state: "ok" },
          { value: 2, opacity: 1, state: "ok" },
        ]}
        range={{ lowerBound: -12, upperBound: 12 }}
        themeColors={TEST_CHANNEL_COLORS}
      />
    );
    styleSpy.mockRestore();

    // Binary mode never builds a gradient. Three segments (band0-1 negative, band1-2 crossing to
    // positive, band2-3 positive) collapse into 2 merged draws: [band0,band1,band2] all resolve to
    // the same "primary" (mid-dominant) color since the crossing segment's midpoint (-2+2)/2=0 is
    // still >= 0... — instead assert on the concrete color sequence and total draw count directly.
    expect(ctx.gradients).toHaveLength(0);
    expect(ctx.fill.mock.calls.length).toBeGreaterThan(0);
    expect(ctx.strokedColors.filter((c) => c === "rgb(255, 0, 0)").length).toBeGreaterThan(0);
    expect(ctx.strokedColors.filter((c) => c === "rgb(0, 0, 255)").length).toBeGreaterThan(0);
    // Fewer draws than the old one-per-segment approach would have needed for 3 segments only if
    // any adjacent segments actually share a color; here segments are: mid(-2,-2)->primary,
    // mid(-2,2)=0->secondary, mid(2,2)->secondary — bands 1-3 merge into one secondary draw.
    expect(ctx.stroke).toHaveBeenCalledTimes(2); // primary run + merged secondary run
  });

  it("draws two directional fills below just the live stroke", () => {
    const ctxPosition = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctxPosition));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.POSITION}
        bandCentersHz={[100, 1000, 10000]}
        points={threeBandPoints()}
        holdValues={{ maximum: [0.5, 0.6, 0.7], minimum: [-0.5, -0.6, -0.7] }}
        holdVisible
        range={RANGE}
      />
    );
    expect(ctxPosition.fill).toHaveBeenCalledTimes(2);
    expect(ctxPosition.strokedWidths).toEqual([1.5]);
    expect(ctxPosition.filledAlphas).toEqual([0.16, 0.16]);
    const ctxOther = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctxOther));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, 1000, 10000]}
        points={threeBandPoints()}
        holdValues={{ maximum: [0.5, 0.6, 0.7], minimum: [0.3, 0.2, 0.1] }}
        holdVisible
        range={RANGE}
      />
    );
    expect(ctxOther.fill).toHaveBeenCalledOnce();
    expect(ctxOther.strokedWidths).toEqual([1.5]);
    expect(ctxOther.strokedAlphas.at(-1)).toBe(1);
  });

  it("omits Hold outlines when holdVisible is false even with Hold data present", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, 1000, 10000]}
        points={threeBandPoints()}
        holdValues={{ maximum: [0.5, 0.6, 0.7], minimum: [0.3, 0.2, 0.1] }}
        holdVisible={false}
        range={RANGE}
      />
    );
    // 1 curve stroke only.
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
  });

  it("breaks Hold fills at invalid (null) values, same as the main curve", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, 1000, 10000]}
        points={threeBandPoints()}
        holdValues={{ maximum: [0.5, null, 0.7], minimum: [0.5, null, 0.7] }}
        holdVisible
        range={RANGE}
      />
    );
    expect(ctx.stroke).toHaveBeenCalledOnce();
    expect(ctx.fill).not.toHaveBeenCalled();
  });

  it("hits sloped edges without bridging gaps or targeting the baseline", () => {
    const hit = (clientY, maximum) =>
      hitsStereoMapEdge(
        {
          clientX: 250,
          clientY,
          currentTarget: {
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 260 }),
          },
        },
        "position",
        [100, 1000, 10000],
        { minimum: maximum, maximum },
        100,
        10000,
        RANGE
      );
    expect(hit(65, [0.2, 0.8, 0.2])).toBe(true);
    expect(hit(104, [0.2, 0.8, 0.2])).toBe(false);
    expect(hit(65, [0.2, null, 0.8])).toBe(false);
    expect(hit(130, [0, 0, 0])).toBe(false);
    expect(hit(0, [2, 2, 2])).toBe(false);
    expect(hit(0, [0, 2, 2])).toBe(true);
    expect(hit(65, [0, 2, 2])).toBe(false);
  });

  it("redraws a gap when a measured zero disappears", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const view = (middle) => (
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, 1000, 10000]}
        points={threeBandPoints()}
        holdVisible
        holdValues={{ maximum: [0.8, middle, 0.8], minimum: [-0.2, -0.2, -0.2] }}
        range={RANGE}
      />
    );
    const { rerender } = render(view(0));
    ctx.clearRect.mockClear();
    rerender(view(null));
    expect(ctx.clearRect).toHaveBeenCalledOnce();
  });

  it("skips redrawing when a rerender changes nothing that affects the picture", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const props = {
      holdVisible: true,
      holdValues: { maximum: [0.5, 0.6, 0.7], minimum: [-0.5, -0.6, -0.7] },
      mode: STEREO_MAP_MODES.CORRELATION,
      bandCentersHz: [100, 1000, 10000],
      points: threeBandPoints(),
      range: RANGE,
    };
    const { rerender } = render(<StereoMapPlot {...props} />);
    const strokeCallsAfterFirst = ctx.stroke.mock.calls.length;
    expect(strokeCallsAfterFirst).toBeGreaterThan(0);

    // Same values, but new array/object identities — mirrors the real parent, which rebuilds
    // `points`/`bandCentersHz` fresh on every render.
    rerender(
      <StereoMapPlot
        {...props}
        bandCentersHz={[...props.bandCentersHz]}
        points={props.points.map((p) => ({ ...p }))}
        range={{ ...RANGE }}
      />
    );

    expect(ctx.stroke.mock.calls.length).toBe(strokeCallsAfterFirst);
    expect(ctx.fill).toHaveBeenCalledTimes(2);
  });

  it("does not re-read layout or resolve colors from the DOM on an unchanged rerender", () => {
    // getComputedStyle/clientWidth force a synchronous layout flush; paying that cost on every
    // render (even ones the redraw-skip signature ends up discarding) reintroduces the same class
    // of jank the canvas rewrite was meant to remove. Colors/size must come from cached refs unless
    // paletteKey/themeId or the element's actual size changed.
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue(
      standIn({
        getPropertyValue: () => "",
      })
    );
    const props = {
      mode: STEREO_MAP_MODES.CORRELATION,
      bandCentersHz: [100, 1000, 10000],
      points: threeBandPoints(),
      range: RANGE,
      paletteKey: "live",
    };
    const { rerender } = render(<StereoMapPlot {...props} />);
    const callsAfterFirst = styleSpy.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    rerender(
      <StereoMapPlot
        {...props}
        bandCentersHz={[...props.bandCentersHz]}
        points={props.points.map((p) => ({ ...p }))}
        range={{ ...RANGE }}
      />
    );
    expect(styleSpy.mock.calls.length).toBe(callsAfterFirst);

    // Palette changes use already-resolved colors and do not force another style read.
    rerender(<StereoMapPlot {...props} paletteKey="snap" />);
    expect(styleSpy.mock.calls.length).toBe(callsAfterFirst);
  });

  it("does not read CSS colors again after the active theme is applied", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue(
      standIn({
        getPropertyValue: () => "",
      })
    );
    const props = {
      mode: STEREO_MAP_MODES.CORRELATION,
      bandCentersHz: [100, 1000, 10000],
      points: threeBandPoints(),
      range: RANGE,
      paletteKey: "live",
      themeId: "plvs-dark",
    };

    applyThemeToDocument("plvs-dark");
    const { rerender } = render(<StereoMapPlot {...props} />);
    const callsAfterFirst = styleSpy.mock.calls.length;

    // Theme-editor previews re-apply tokens under the same custom theme id.
    applyThemeToDocument("plvs-dark");
    rerender(<StereoMapPlot {...props} />);

    expect(styleSpy.mock.calls.length).toBe(callsAfterFirst);
  });

  it("redraws when a point's value actually changes", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const props = {
      mode: STEREO_MAP_MODES.CORRELATION,
      bandCentersHz: [100, 1000, 10000],
      points: threeBandPoints(),
      range: RANGE,
    };
    const { rerender } = render(<StereoMapPlot {...props} />);
    rerender(<StereoMapPlot {...props} points={threeBandPoints({ invalidLast: true })} />);

    expect(ctx.stroke.mock.calls.length).toBeGreaterThan(0);
    expect(ctx.gradients.at(-1).stops).toHaveLength(2);
  });

  it("costs the same number of draw calls per run regardless of how much the value swings between bands", () => {
    // This is the actual regression this rewrite fixes: per-segment fillStyle/strokeStyle
    // reassignment made a "busy" run (value alternates a lot band-to-band) strictly more expensive
    // than a "calm" run (value barely changes), even though both have the same band count. A
    // gradient-per-run draw must cost the same either way.
    const calmPoints = Array.from({ length: 20 }, (_, i) => ({
      value: 0.1 + i * 0.001,
      opacity: 1,
      state: "ok",
    }));
    const busyPoints = Array.from({ length: 20 }, (_, i) => ({
      value: i % 2 === 0 ? -0.9 : 0.9,
      opacity: 1,
      state: "ok",
    }));
    const bandCentersHz = Array.from({ length: 20 }, (_, i) => 100 * 1.3 ** i);

    const calmCtx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(calmCtx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={bandCentersHz}
        points={calmPoints}
        range={RANGE}
      />
    );

    const busyCtx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(busyCtx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={bandCentersHz}
        points={busyPoints}
        range={RANGE}
      />
    );

    expect(busyCtx.fill.mock.calls.length).toBe(calmCtx.fill.mock.calls.length);
    expect(busyCtx.stroke.mock.calls.length).toBe(calmCtx.stroke.mock.calls.length);
  });

  it("re-measures and redraws at the new DPR when only the DPR changes", () => {
    vi.stubGlobal("devicePixelRatio", 1);
    // The re-measure lands on the next animation frame; run frames inline.
    vi.stubGlobal("requestAnimationFrame", (cb) => {
      cb();
      return 1;
    });
    const ctx = contextStub();
    const baselineWidths = [];
    const stroke = ctx.stroke;
    ctx.stroke = vi.fn(() => {
      baselineWidths.push(ctx.lineWidth);
      stroke();
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const { container } = render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, 1000, 10000]}
        points={threeBandPoints()}
        range={RANGE}
        themeColors={TEST_CHANNEL_COLORS}
        gridVisible
        xTicks={[{ key: "1k", frac: 0.5 }]}
      />
    );
    const canvas = container.querySelector("canvas");
    expect(canvas.width).toBe(1000);

    vi.stubGlobal("devicePixelRatio", 2);
    act(() => dprWatch.onChange());
    vi.unstubAllGlobals();

    expect(canvas.width).toBe(2000);
    expect(canvas.height).toBe(520);
    // The redraw's Grid is still 1 CSS px, now two backing pixels.
    expect(baselineWidths.at(-2)).toBe(2);
  });

  it("draws enabled Grid at one CSS pixel without restoring the zero baseline", () => {
    vi.stubGlobal("devicePixelRatio", 1.5);
    const ctx = contextStub();
    const strokes = [];
    const stroke = ctx.stroke;
    ctx.stroke = vi.fn(() => {
      strokes.push(ctx.lineWidth);
      stroke();
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <StereoMapPlot
        mode={STEREO_MAP_MODES.CORRELATION}
        bandCentersHz={[100, 1000, 10000]}
        points={[]}
        range={RANGE}
        themeColors={TEST_CHANNEL_COLORS}
        gridVisible
        xTicks={[{ key: "mid", frac: 0.5 }]}
      />
    );
    vi.unstubAllGlobals();

    expect(ctx.strokedPaths[0][0]).toEqual({ command: "moveTo", x: 750, y: 0 });
    expect(strokes[0]).toBe(1.5);
  });
});
