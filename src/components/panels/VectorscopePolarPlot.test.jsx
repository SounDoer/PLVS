/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";

import { VectorscopePolarPlot } from "./VectorscopePolarPlot.jsx";

import { standIn } from "../../testing/standIn.js";
function contextStub() {
  let currentPath = [];
  const filledPaths = [];
  const strokedPaths = [];
  const filledColors = [];
  const strokedColors = [];
  const filledAlphas = [];
  const strokedAlphas = [];
  const ctx = {
    filledPaths,
    strokedPaths,
    filledColors,
    strokedColors,
    filledAlphas,
    strokedAlphas,
    fillStyle: "",
    strokeStyle: "",
    globalAlpha: 1,
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(() => {
      currentPath = [];
    }),
    closePath: vi.fn(() => {
      currentPath.push({ command: "closePath" });
    }),
    arc: vi.fn((x, y, radius, startAngle, endAngle) => {
      currentPath.push({ command: "arc", x, y, radius, startAngle, endAngle });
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
    }),
  };
  return ctx;
}

function allPolarLevelBinPairs() {
  const pairs = new Float32Array(64 * 2);
  for (let index = 0; index < 64; index += 1) {
    const angle = -Math.PI / 2 + (index / 63) * Math.PI;
    const side = Math.sin(angle);
    const mid = Math.cos(angle);
    pairs[index * 2] = (mid - side) / Math.SQRT2;
    pairs[index * 2 + 1] = (mid + side) / Math.SQRT2;
  }
  return pairs;
}

describe("VectorscopePolarPlot", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 200,
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 160,
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it("draws an authoritative follower fan without transferring its original rows", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[]}
        livePolar={{ prepared: true, envelope: [-21, -18, -31] }}
      />
    );
    expect(ctx.fill).toHaveBeenCalledTimes(1);
  });

  it("redraws the final File fan when replay catches up after the last row arrived", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const rows = [{ pairs: [0.1, 0.1], ageMs: 0, timestampMs: 5000 }];
    const livePolar = { envelope: [0, 1, 0], held: [0, 1, 0] };
    const plot = () => (
      <VectorscopePolarPlot mode="polarLevel" rows={rows} livePolar={livePolar} maxHoldEnabled />
    );
    const { rerender } = render(plot());
    const first = ctx.strokedPaths.at(-1);
    const firstFill = ctx.filledPaths.at(-1);
    livePolar.envelope = [0, 0.1, 0];
    rerender(plot());
    expect(ctx.strokedPaths.at(-1)).not.toEqual(first);
    expect(ctx.filledPaths.at(-1)).toEqual(firstFill);
    livePolar.held = [1, 1, 0];
    rerender(plot());
    expect(ctx.filledPaths.at(-1)).not.toEqual(firstFill);
  });

  it("draws Polar Sample as points", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const { container } = render(
      <VectorscopePolarPlot
        mode="polarSample"
        rows={[{ pairs: new Float32Array([1, 1, 0, 1]), ageMs: 0, timestampMs: 100 }]}
      />
    );

    expect(container.querySelector('[data-vectorscope-polar="polarSample"]')).toBeTruthy();
    expect(ctx.fill).toHaveBeenCalledTimes(2);
    expect(ctx.filledAlphas).toEqual([1, 1]);
  });

  it("redraws Polar Sample with the selected persistence fade", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const props = {
      mode: "polarSample",
      rows: [
        { pairs: new Float32Array([1, 1]), ageMs: 200, timestampMs: 0 },
        { pairs: new Float32Array([1, 1]), ageMs: 0, timestampMs: 200 },
      ],
    };
    const { rerender } = render(<VectorscopePolarPlot {...props} persistenceMs={400} />);

    expect(ctx.filledAlphas.slice(-2)).toEqual([0.5, 1]);

    rerender(<VectorscopePolarPlot {...props} persistenceMs={0} />);
    expect(ctx.filledAlphas.slice(-2)).toEqual([0, 1]);
  });

  it("does not remeasure or repaint when only the parent rerenders", () => {
    const widthRead = vi.fn(() => 200);
    const heightRead = vi.fn(() => 160);
    Object.defineProperty(HTMLCanvasElement.prototype, "clientWidth", {
      configurable: true,
      get: widthRead,
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "clientHeight", {
      configurable: true,
      get: heightRead,
    });
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const rows = [{ pairs: new Float32Array([1, 1, 0, 1]), ageMs: 0, timestampMs: 100 }];
    const props = {
      mode: "polarSample",
      rows,
    };
    const { rerender } = render(<VectorscopePolarPlot {...props} />);
    const readsAfterFirstRender = widthRead.mock.calls.length + heightRead.mock.calls.length;
    const clearsAfterFirstRender = ctx.clearRect.mock.calls.length;

    rerender(<VectorscopePolarPlot {...props} />);

    expect(widthRead.mock.calls.length + heightRead.mock.calls.length).toBe(readsAfterFirstRender);
    expect(ctx.clearRect).toHaveBeenCalledTimes(clearsAfterFirstRender);
  });

  it("leaves Polar Sample empty at the silence floor", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <VectorscopePolarPlot
        mode="polarSample"
        rows={[{ pairs: new Float32Array([0, 0, 0.000001, 0]), ageMs: 0, timestampMs: 100 }]}
      />
    );

    expect(ctx.fill).not.toHaveBeenCalled();
  });

  it("positions Polar Sample points on the fixed decibel scale independent of window loudness", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <VectorscopePolarPlot
        mode="polarSample"
        rows={[{ pairs: new Float32Array([1, 1, 0.25, 0.25]), ageMs: 0, timestampMs: 100 }]}
      />
    );

    // Full-scale mono reaches the arc; a quiet mono sample sits at its own fixed
    // dB radius rather than being magnified by the louder sample in the window.
    const fullScale = ctx.arc.mock.calls.find(([, y]) => y < 61);
    const quiet = ctx.arc.mock.calls.find(([, y]) => y > 84 && y < 85);
    expect(fullScale?.[0]).toBeCloseTo(100);
    expect(fullScale?.[1]).toBeCloseTo(60);
    expect(quiet?.[0]).toBeCloseTo(100);
  });

  it("draws Polar Level as a single continuous filled fan", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[{ pairs: allPolarLevelBinPairs(), ageMs: 0, timestampMs: 100 }]}
      />
    );

    expect(ctx.fill).toHaveBeenCalledOnce();
    expect(ctx.stroke).toHaveBeenCalledTimes(2);

    const fanPath = ctx.filledPaths[0];
    expect(fanPath[0]).toMatchObject({ command: "moveTo", x: 100, y: 158 });
    expect(fanPath.at(-1)).toMatchObject({ command: "closePath" });
    expect(fanPath.at(-2)).toMatchObject({ command: "lineTo", x: 100, y: 158 });
    // 64 bin tips bracketed by the origin move and the closing return to origin.
    expect(fanPath.filter(({ command }) => command === "lineTo")).toHaveLength(65);
  });

  it("scales the Polar Level fan with the signal's absolute level", () => {
    const topmostFor = (pairs) => {
      const ctx = contextStub();
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
      const view = render(
        <VectorscopePolarPlot mode="polarLevel" rows={[{ pairs, ageMs: 0, timestampMs: 100 }]} />
      );
      const y = Math.min(...ctx.lineTo.mock.calls.map(([, yy]) => yy));
      view.unmount();
      return y;
    };

    // Baseline 158, plot radius 98 (arc extension 98). Level uses the same fixed dB transfer as
    // Polar Sample: louder reaches near the arc, quieter sits mid-plot, both absolute (not
    // peak-normalized). dB keeps quiet material well out instead of collapsing to the center.
    const loud = 158 - topmostFor(new Float32Array([1, 1]));
    const quiet = 158 - topmostFor(new Float32Array([0.1, 0.1]));
    expect(loud).toBeGreaterThan(quiet);
    expect(loud).toBeGreaterThan(70);
    expect(quiet).toBeGreaterThan(25);
    expect(quiet).toBeLessThan(62);
  });

  it("does not shrink the live Polar Level outline when Max Hold is enabled", () => {
    const outlineTopFor = (maxHoldEnabled) => {
      const ctx = contextStub();
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
      const { rerender, unmount } = render(
        <VectorscopePolarPlot
          mode="polarLevel"
          rows={[{ pairs: new Float32Array([1, 1]), ageMs: 0, timestampMs: 100 }]}
          maxHoldEnabled={maxHoldEnabled}
        />
      );
      rerender(
        <VectorscopePolarPlot
          mode="polarLevel"
          rows={[{ pairs: new Float32Array([0.1, 0.1]), ageMs: 0, timestampMs: 2100 }]}
          maxHoldEnabled={maxHoldEnabled}
        />
      );
      const fill = ctx.strokedPaths.at(-1);
      const top = Math.min(
        ...fill.filter((entry) => entry.command === "lineTo").map((entry) => entry.y)
      );
      unmount();
      return top;
    };

    // Holding the outer area never changes the live outline.
    expect(outlineTopFor(true)).toBeCloseTo(outlineTopFor(false), 0);
  });

  it("keeps Max Hold inside the fixed Polar Level arc after the signal falls", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const { rerender } = render(
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[{ pairs: new Float32Array([1, 1]), ageMs: 0, timestampMs: 100 }]}
        maxHoldEnabled
      />
    );
    ctx.lineTo.mockClear();

    rerender(
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[{ pairs: new Float32Array([0.25, 0.25]), ageMs: 0, timestampMs: 2100 }]}
        maxHoldEnabled
      />
    );

    const topmostY = Math.min(...ctx.lineTo.mock.calls.map(([, y]) => y));
    expect(topmostY).toBeGreaterThanOrEqual(60);
  });

  it("strokes only the open live outline above the Polar Level fill", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[{ pairs: allPolarLevelBinPairs(), ageMs: 0, timestampMs: 100 }]}
        maxHoldEnabled
      />
    );

    expect(ctx.fill).toHaveBeenCalledOnce();
    expect(ctx.stroke).toHaveBeenCalledTimes(2);
    for (const path of ctx.filledPaths) {
      expect(ctx.strokedPaths).not.toContainEqual(path);
    }

    const heldPath = ctx.strokedPaths[1];
    expect(heldPath[0].command).toBe("moveTo");
    expect(heldPath[0]).not.toMatchObject({ x: 100, y: 158 });
    expect(heldPath[0].x).toBeLessThan(100);
    expect(heldPath[0].y).toBeCloseTo(158);
    expect(heldPath.filter(({ command }) => command === "lineTo")).toHaveLength(63);
    expect(heldPath.at(-1).x).toBeGreaterThan(100);
    expect(heldPath.at(-1).y).toBeCloseTo(158);
    expect(heldPath.some(({ command }) => command === "closePath")).toBe(false);
  });

  it("uses distinct grid and trace layers for Polar Level", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue(
      standIn({
        getPropertyValue: () => "1",
      })
    );
    render(
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[{ pairs: allPolarLevelBinPairs(), ageMs: 0, timestampMs: 100 }]}
        maxHoldEnabled
        colors={{ trace: "#123456", snapshot: "#abcdef", guides: "#654321" }}
      />
    );
    styleSpy.mockRestore();

    expect(ctx.filledColors).toEqual(["#123456"]);
    expect(ctx.filledAlphas).toEqual([0.16]);
    expect([ctx.strokedColors, ctx.strokedAlphas]).toEqual([
      ["#654321", "#123456"],
      [1, 1],
    ]);
  });

  it("draws the grid at 1 CSS px like every other chart grid, whatever the live trace width", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const ctx = contextStub();
    const strokedWidths = [];
    const stroke = ctx.stroke;
    ctx.stroke = vi.fn(() => {
      strokedWidths.push(ctx.lineWidth);
      stroke();
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue(
      standIn({
        getPropertyValue: (name) => (name === "--ui-chart-trace-width" ? "3" : "1"),
      })
    );
    render(
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[{ pairs: allPolarLevelBinPairs(), ageMs: 0, timestampMs: 100 }]}
        maxHoldEnabled
        colors={{ trace: "#123456", snapshot: "#abcdef", guides: "#654321" }}
      />
    );
    styleSpy.mockRestore();
    vi.unstubAllGlobals();

    // Grid: 1 CSS px at DPR 2. Live outline: the 3 CSS px trace token at DPR 2.
    expect(strokedWidths).toEqual([2, 6]);
  });

  it("uses the snapshot trace color for Polar snapshots", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue(
      standIn({
        getPropertyValue: () => "1",
      })
    );
    render(
      <VectorscopePolarPlot
        mode="polarLevel"
        snapshotPairs={allPolarLevelBinPairs()}
        colors={{ trace: "#123456", snapshot: "#abcdef", guides: "#654321" }}
      />
    );
    styleSpy.mockRestore();

    expect(ctx.filledColors).toEqual(["#abcdef"]);
  });

  it("draws snapshot samples at full opacity", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(<VectorscopePolarPlot mode="polarSample" snapshotPairs={new Float32Array([1, 1])} />);

    expect(ctx.filledAlphas).toEqual([1]);
  });

  it("draws the reconstructed Max Hold area supplied for a snapshot", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <VectorscopePolarPlot
        mode="polarLevel"
        snapshotPairs={new Float32Array([0.25, 0.25])}
        snapshotMaxHold={new Float64Array(64).fill(0.7)}
        maxHoldEnabled
      />
    );

    expect(ctx.stroke).toHaveBeenCalledTimes(2);
    const fan = ctx.filledPaths.at(-1);
    expect(fan[1].x).toBeLessThan(50);
    expect(fan.at(-1).command).toBe("closePath");
    expect(ctx.strokedPaths.at(-1)[0].x).toBeCloseTo(100);
  });

  it("seeds the live Max Hold from accumulated history for a frozen render", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[{ pairs: new Float32Array([0.1, 0.1]), ageMs: 0, timestampMs: 2100 }]}
        initialMaxHold={new Float64Array(64).fill(0.7)}
        maxHoldEnabled
      />
    );

    expect(ctx.stroke).toHaveBeenCalledTimes(2);
    const fan = ctx.filledPaths.at(-1);
    expect(fan[1].x).toBeLessThan(50);
    expect(fan.at(-1).command).toBe("closePath");
    expect(ctx.strokedPaths.at(-1)[0].x).toBeCloseTo(100);
  });

  it("falls back to the current fan when no snapshot hold is supplied", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    render(
      <VectorscopePolarPlot
        mode="polarLevel"
        snapshotPairs={new Float32Array([1, 1])}
        snapshotMaxHold={null}
        maxHoldEnabled
      />
    );

    expect(ctx.filledPaths).toHaveLength(1);
    expect(ctx.stroke).toHaveBeenCalledTimes(2);
  });

  it.each([1, 2])("clears only along the live held edge at DPR %i", (dpr) => {
    vi.stubGlobal("devicePixelRatio", dpr);
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const onClearMaxHold = vi.fn();
    const props = {
      mode: "polarLevel",
      maxHoldEnabled: true,
      rows: [{ pairs: allPolarLevelBinPairs(), ageMs: 0, timestampMs: 100 }],
      onClearMaxHold,
    };
    const { container, rerender } = render(<VectorscopePolarPlot {...props} />);
    const canvas = container.querySelector("canvas");
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(
      standIn({ width: 200, height: 160, left: 10, top: 20 })
    );
    const click = (y) => fireEvent.click(canvas, { clientX: 110, clientY: y });
    click(175);
    click(140);
    expect(onClearMaxHold).not.toHaveBeenCalled();
    const y =
      20 +
      Math.min(...ctx.filledPaths[0].filter((p) => p.command === "lineTo").map((p) => p.y)) / dpr;
    click(y + 3);
    expect(onClearMaxHold).toHaveBeenCalledOnce();
    rerender(<VectorscopePolarPlot {...props} snapshotPairs={allPolarLevelBinPairs()} />);
    click(y);
    expect(onClearMaxHold).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("preserves local Live Decay while Snapshot shows only the selected fan", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const live = (value, timestampMs) => (
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[{ pairs: [value, value], ageMs: 0, timestampMs }]}
        maxHoldEnabled
        maxHoldDecay
      />
    );
    const { rerender } = render(live(1, 100));
    const loud = ctx.filledPaths.at(-1);
    rerender(<VectorscopePolarPlot mode="polarLevel" snapshotPairs={[0.1, 0.1]} rows={[]} />);
    expect(ctx.filledPaths.at(-1)).not.toEqual(loud);
    rerender(live(0.1, 1000));
    expect(ctx.filledPaths.at(-1)).toEqual(loud);
  });

  it("resets the live Max Hold when maxHoldResetKey changes", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const heldTop = () =>
      Math.min(
        ...ctx.filledPaths
          .at(-1)
          .filter((e) => e.command === "moveTo" || e.command === "lineTo")
          .map((e) => e.y)
      );

    const { rerender } = render(
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[{ pairs: new Float32Array([1, 1]), ageMs: 0, timestampMs: 100 }]}
        maxHoldEnabled
      />
    );
    // A loud transient sets a high hold; a later quiet frame does not lower it (max hold holds).
    rerender(
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[{ pairs: new Float32Array([0.1, 0.1]), ageMs: 0, timestampMs: 2100 }]}
        maxHoldEnabled
      />
    );
    const beforeReset = heldTop();

    // Bumping the reset key drops the hold to the current (quiet) envelope.
    rerender(
      <VectorscopePolarPlot
        mode="polarLevel"
        rows={[{ pairs: new Float32Array([0.1, 0.1]), ageMs: 0, timestampMs: 4100 }]}
        maxHoldEnabled
        maxHoldResetKey={1}
      />
    );
    // Higher y = closer to the baseline = smaller radius: reset pulled the hold in to the quiet level.
    expect(heldTop()).toBeGreaterThan(beforeReset);
  });

  it("ignores maxHoldResetKey in snapshot mode", () => {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const held = new Float64Array(64).fill(0.7);
    const { rerender } = render(
      <VectorscopePolarPlot
        mode="polarLevel"
        snapshotPairs={new Float32Array([0.25, 0.25])}
        snapshotMaxHold={held}
        maxHoldEnabled
      />
    );
    const before = ctx.filledPaths.at(-1);
    rerender(
      <VectorscopePolarPlot
        mode="polarLevel"
        snapshotPairs={new Float32Array([0.25, 0.25])}
        snapshotMaxHold={held}
        maxHoldEnabled
        maxHoldResetKey={1}
      />
    );
    // Snapshot draws the supplied reconstructed hold regardless of the reset key.
    expect(ctx.filledPaths.at(-1)).toEqual(before);
  });
});
