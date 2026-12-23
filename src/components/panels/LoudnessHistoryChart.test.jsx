/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { LoudnessHistoryChart } from "./LoudnessHistoryChart.jsx";

beforeEach(() => {
  class ResizeObserverStub {
    observe() {}
    disconnect() {}
    unobserve() {}
  }

  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  // Grid visibility depends on the measured label boxes. jsdom has no layout.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 600, 220)
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const baseProps = {
  historyYAxisTicks: [
    { v: -12, lb: "-12" },
    { v: -23, lb: "-23" },
    { v: -36, lb: "-36" },
  ],
  targetLufs: -23,
  hasHistoryData: true,
  historyChartInteractive: true,
  running: false,
  setSelectedOffset: vi.fn(),
  holdHistoryHud: vi.fn(),
  showHistoryHud: vi.fn(),
  onHistoryWheel: vi.fn(),
  onHistoryPointerDown: vi.fn(),
  onHistoryPointerMove: vi.fn(),
  onHistoryPointerUp: vi.fn(),
  displayHistoryPathM: "M 0 100 L 600 100",
  displayHistoryPathST: "M 0 120 L 600 120",
  selectedOffset: -1,
  showSelLine: false,
  selLineX: 0,
  isHistoryHudVisible: false,
  clampedWindowSec: 30,
  effectiveOffsetSec: 0,
  historyHover: null,
  historyTimeTicks: ["0s", "15s", "30s"],
  historyTickSteps: 2,
  referenceLufs: -23,
  onHistoryHoverMove: vi.fn(),
  onHistoryHoverLeave: vi.fn(),
  plotAreaRef: undefined,
  onLoudnessYRangeChange: undefined,
  historyTimeAxisHandlers: undefined,
  selectionEdge: undefined,
  momentaryRules: undefined,
  shortTermRules: undefined,
  loudnessLayoutKnown: undefined,
};

function renderChart(loudnessHistoryVisibleLayerIds, overrides = {}) {
  return render(
    <LoudnessHistoryChart
      {...baseProps}
      loudnessHistoryVisibleLayerIds={loudnessHistoryVisibleLayerIds}
      {...overrides}
    />
  );
}

describe("LoudnessHistoryChart", () => {
  it("places a vertical timeline's Snapshot guide across the full loudness range", () => {
    const { container } = renderChart(["momentary"], {
      orientation: "bottom-to-top",
      selectedOffset: 1,
      showSelLine: true,
      selLineX: 150,
    });
    const line = container.querySelector("line[data-time-selection]");
    expect(line.getAttribute("y1")).toBe("55");
    expect(line.getAttribute("y2")).toBe("55");
    expect(line.getAttribute("x2")).toBe("600");
  });

  it("renders only interior Y-axis Grid lines when enabled", () => {
    const { container } = renderChart(["momentary"], {
      gridVisible: true,
      loudnessYMinDb: -36,
      loudnessYMaxDb: -12,
    });
    const grid = container.querySelector("[data-loudness-grid]");

    expect(grid).toBeTruthy();
    expect(grid?.querySelectorAll("line")).toHaveLength(1);
    expect(grid?.querySelector("line")?.getAttribute("stroke")).toBe("var(--ui-loudness-grid)");
  });

  it("does not render a Grid group by default", () => {
    const { container } = renderChart(["momentary"]);
    expect(container.querySelector("[data-loudness-grid]")).toBeNull();
  });

  it("leaves a visible Profile Reference unshadowed by a colliding Grid line", () => {
    const { container } = renderChart(["momentary", "ref"], {
      gridVisible: true,
      loudnessYMinDb: -36,
      loudnessYMaxDb: -12,
    });

    expect(container.querySelector("[data-loudness-grid]")?.querySelectorAll("line")).toHaveLength(
      0
    );
    expect(container.querySelector("[data-testid='loudness-reference-line']")).toBeTruthy();
    expect(screen.getAllByText("-23")).toHaveLength(1);
    expect(screen.getByText("-23").closest("[data-axis-reference-key]")).toBeTruthy();
  });

  it.each([
    ["right-to-left", 120, true],
    ["left-to-right", 480, false],
    ["top-to-bottom", 480, true],
    ["bottom-to-top", 780, false],
  ])(
    "fits the -24 label and grid together with a -23 reference (%s, %i px)",
    (orientation, extent, crowded) => {
      // One LU is 4, 16 or 26 px. The horizontal label is 22 px wide, the vertical one 12 px tall.
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function () {
        return this.hasAttribute("data-axis-tick")
          ? new DOMRect(0, 0, 22, 12)
          : new DOMRect(0, 0, extent, extent);
      });
      const props = {
        ...baseProps,
        orientation,
        loudnessYMinDb: -36,
        loudnessYMaxDb: -6,
        historyYAxisTicks: [-6, -12, -24, -36].map((v) => ({ v, lb: String(v) })),
      };
      const chart = (layers, gridVisible = true, referenceLufs = -23) => (
        <>
          <style>{"[data-axis-tick] { line-height: 12px; }"}</style>
          <LoudnessHistoryChart
            {...props}
            loudnessHistoryVisibleLayerIds={layers}
            gridVisible={gridVisible}
            referenceLufs={referenceLufs}
          />
        </>
      );
      const { container, rerender } = render(chart(["ref"]));
      const grid = () => container.querySelectorAll("[data-loudness-grid] line");
      const hidden = (text) => screen.getByText(text).getAttribute("aria-hidden") === "true";
      expect(hidden("-23")).toBe(false);
      expect(hidden("-24")).toBe(crowded);
      expect(grid()).toHaveLength(crowded ? 1 : 2);
      rerender(chart(["ref"], false));
      expect(grid()).toHaveLength(0);
      expect(hidden("-24")).toBe(crowded);
      rerender(chart(["ref"], true, -35.9));
      expect(hidden("-35.9")).toBe(false);
      expect(hidden("-36")).toBe(true);
      expect(grid()).toHaveLength(2);
      rerender(chart(["momentary"]));
      expect(screen.queryByText("-35.9")).toBeNull();
      expect(hidden("-36")).toBe(false);
      expect(hidden("-24")).toBe(false);
      expect(grid()).toHaveLength(2);
    }
  );

  it("keeps an enabled Grid in the no-data chart", () => {
    const { container } = renderChart(["momentary"], {
      gridVisible: true,
      hasHistoryData: false,
      historyYAxisTicks: [
        { v: -12, lb: "-12" },
        { v: -18, lb: "-18" },
        { v: -36, lb: "-36" },
      ],
      loudnessYMinDb: -36,
      loudnessYMaxDb: -12,
    });

    expect(container.querySelector("[data-loudness-grid] line")).toBeTruthy();
  });

  it("shows which edge contains a selected sample outside this panel's window", () => {
    renderChart(["momentary"], { selectionEdge: "left" });

    expect(screen.getByTestId("timeline-selection-edge-hint").getAttribute("data-direction")).toBe(
      "left"
    );
  });

  it("renders the momentary path with a plain stroke and draws the reference line when ref is on", () => {
    const { container } = renderChart(["momentary", "ref"]);

    const path = container.querySelector("svg path");
    expect(container.querySelectorAll("svg path")).toHaveLength(1);
    expect(path?.getAttribute("d")).toBe(baseProps.displayHistoryPathM);
    expect(path?.getAttribute("stroke")).toBe("var(--ui-loudness-momentary)");
    const reference = container.querySelector("[data-testid='loudness-reference-line']");
    expect(reference).toBeTruthy();
    expect(reference?.getAttribute("opacity")).toBeNull();
  });

  it("keeps data trace stroke widths independent from SVG scaling", () => {
    renderChart(["momentary", "shortTerm"]);
    const paths = [
      screen.getByTestId("loudness-momentary-path"),
      screen.getByTestId("loudness-short-term-path"),
    ];

    expect(paths).toHaveLength(2);
    expect(paths[0]?.getAttribute("vector-effect")).toBe("non-scaling-stroke");
    expect(paths[1]?.getAttribute("vector-effect")).toBe("non-scaling-stroke");
  });

  it("renders adaptive y-axis ticks without a measurement update loop", () => {
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({
      width: 64,
      height: 220,
      top: 0,
      right: 64,
      bottom: 220,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const { historyYAxisTicks: _historyYAxisTicks, ...props } = baseProps;

    render(
      <LoudnessHistoryChart
        plotAreaRef={undefined}
        onLoudnessYRangeChange={undefined}
        historyTimeAxisHandlers={undefined}
        selectionEdge={undefined}
        shortTermRules={undefined}
        loudnessLayoutKnown={undefined}
        {...props}
        loudnessHistoryVisibleLayerIds={["momentary"]}
      />
    );

    expect(screen.getByText("0")).toBeTruthy();
    expect(screen.getByText("-64")).toBeTruthy();
  });

  it("hides reference layer when ref is not selected", () => {
    renderChart(["shortTerm"]);

    expect(screen.queryByText("Ref -23 LUFS")).toBeNull();
  });

  it("shows an empty state when all layers are hidden", () => {
    renderChart([]);

    expect(screen.getByText("No layers selected")).toBeTruthy();
  });

  it("updates the chart cursor when ctrl is pressed while hovering", () => {
    const { container } = renderChart(["momentary"]);
    const chart = container.querySelector("svg")?.parentElement;

    fireEvent.pointerMove(chart, { ctrlKey: false });
    expect(chart?.style.cursor).toBe("crosshair");

    fireEvent.keyDown(window, { key: "Control", ctrlKey: true });

    expect(chart?.style.cursor).toBe("grab");
  });

  it("highlights the y axis when chart ctrl wheel changes the y range", () => {
    const onLoudnessYRangeChange = vi.fn();
    const { container } = render(
      <LoudnessHistoryChart
        {...baseProps}
        onLoudnessYRangeChange={onLoudnessYRangeChange}
        loudnessHistoryVisibleLayerIds={["momentary"]}
      />
    );
    const chart = container.querySelector("svg")?.parentElement;

    fireEvent.wheel(chart, {
      ctrlKey: true,
      deltaY: -100,
      clientY: 100,
    });

    expect(onLoudnessYRangeChange).toHaveBeenCalled();
  });

  it("shows the latest-edge visual hint without adding label text", () => {
    const { container, rerender } = render(
      <LoudnessHistoryChart
        {...baseProps}
        showLatestEdgeHint
        loudnessHistoryVisibleLayerIds={["momentary"]}
      />
    );

    expect(container.querySelector("[data-timeline-latest-edge-hint]")).toBeTruthy();
    expect(screen.queryByText(/Latest/i)).toBeNull();

    rerender(
      <LoudnessHistoryChart
        {...baseProps}
        showLatestEdgeHint={false}
        loudnessHistoryVisibleLayerIds={["momentary"]}
      />
    );

    expect(container.querySelector("[data-timeline-latest-edge-hint]")).toBeNull();
  });

  it.each([-1, 0])("colors the compact hover HUD for selected offset %s", (selectedOffset) => {
    render(
      <LoudnessHistoryChart
        {...baseProps}
        selectedOffset={selectedOffset}
        loudnessHistoryVisibleLayerIds={["momentary", "shortTerm", "ref"]}
        historyHover={{
          leftPct: 30,
          topPct: 40,
          offsetLabel: "12s",
          momentary: -18.2,
          shortTerm: -20.1,
        }}
      />
    );

    expect(screen.getByText("M")).toBeTruthy();
    expect(screen.getByText("ST")).toBeTruthy();
    const suffix = selectedOffset >= 0 ? "-snap" : "";
    expect(screen.getByText("M").style.color).toBe(`var(--ui-loudness-momentary${suffix})`);
    expect(screen.getByText("ST").style.color).toBe(`var(--ui-loudness-shortterm${suffix})`);
    expect(screen.queryByLabelText("Momentary trace")).toBeNull();
    expect(screen.queryByLabelText("Short-term trace")).toBeNull();
  });

  it("draws plain M and ST strokes plus a reference line when the reference layer is on", () => {
    renderChart(["momentary", "shortTerm", "ref"]);
    const momentary = screen.getByTestId("loudness-momentary-path");
    const shortTerm = screen.getByTestId("loudness-short-term-path");

    expect(momentary.getAttribute("stroke")).toBe("var(--ui-loudness-momentary)");
    expect(shortTerm.getAttribute("stroke")).toBe("var(--ui-loudness-shortterm)");
    expect(screen.getByTestId("loudness-reference-line")).toBeTruthy();
  });

  it("draws no reference line when the reference layer is off", () => {
    renderChart(["momentary", "shortTerm"]);

    expect(screen.getByTestId("loudness-momentary-path").getAttribute("stroke")).toBe(
      "var(--ui-loudness-momentary)"
    );
    expect(screen.getByTestId("loudness-short-term-path").getAttribute("stroke")).toBe(
      "var(--ui-loudness-shortterm)"
    );
    expect(screen.queryByTestId("loudness-reference-line")).toBeNull();
  });

  it("stacks Reference below Short-term below Momentary", () => {
    renderChart(["momentary", "shortTerm", "ref"]);
    const svg = screen.getByTestId("loudness-reference-line").closest("svg");
    const paintedLayers = Array.from(svg.querySelectorAll("[data-testid]"))
      .map((node) => node.getAttribute("data-testid"))
      .filter(Boolean);

    expect(paintedLayers).toEqual([
      "loudness-reference-line",
      "loudness-short-term-path",
      "loudness-momentary-path",
    ]);
  });

  it("keeps a plain snapshot stroke and still draws the reference line in snapshot mode", () => {
    const { container } = render(
      <LoudnessHistoryChart
        {...baseProps}
        loudnessHistoryVisibleLayerIds={["momentary", "ref"]}
        selectedOffset={5}
      />
    );
    const path = container.querySelector("svg path");

    expect(path?.getAttribute("stroke")).toBe("var(--ui-loudness-momentary-snap)");
    expect(container.querySelector("[data-testid='loudness-reference-line']")).toBeTruthy();
  });

  it("tints the momentary trace with a gradient when its own rule breaches", () => {
    const { container } = render(
      <LoudnessHistoryChart
        {...baseProps}
        loudnessHistoryVisibleLayerIds={["momentary"]}
        momentaryRules={[{ metricId: "momentary", op: ">", value: -10, severity: "fail" }]}
      />
    );
    const path = container.querySelector("svg path");
    expect(path?.getAttribute("stroke") ?? "").toMatch(/^url\(#/);
    expect(container.querySelector("linearGradient")).toBeTruthy();
  });

  it("keeps the momentary trace plain when it has no rules", () => {
    const { container } = render(
      <LoudnessHistoryChart {...baseProps} loudnessHistoryVisibleLayerIds={["momentary"]} />
    );
    expect(container.querySelector("svg path")?.getAttribute("stroke")).toBe(
      "var(--ui-loudness-momentary)"
    );
  });

  it("does not render a reference line or tolerance band", () => {
    const { container } = renderChart(["ref"]);

    expect(container.querySelectorAll('[style*="target-line"]')).toHaveLength(0);
  });
});

it.each([-40, 0, -16.5, -65, 2])(
  "draws a selected reference only in range (%s)",
  (referenceLufs) => {
    render(
      <LoudnessHistoryChart
        {...baseProps}
        loudnessYMinDb={-40}
        referenceLufs={referenceLufs}
        loudnessHistoryVisibleLayerIds={["ref"]}
      />
    );
    expect(!!screen.queryByTestId("loudness-reference-line")).toBe(
      referenceLufs >= -40 && referenceLufs <= 0
    );
    expect(!!screen.queryByText(String(referenceLufs))).toBe(
      referenceLufs >= -40 && referenceLufs <= 0
    );
    expect(screen.queryByText("No layers selected")).toBeNull();
    expect(screen.getAllByText("-23")).toHaveLength(1);
  }
);

it.each(["top-to-bottom", "bottom-to-top", "left-to-right", "right-to-left"])(
  "gives Selection priority only on the same edge (%s)",
  (orientation) => {
    const { container, rerender } = renderChart(["momentary"], {
      orientation,
      showLatestEdgeHint: true,
      selectionEdge: "right",
    });
    expect(screen.getByTestId("timeline-selection-edge-hint")).toBeTruthy();
    expect(container.querySelector("[data-timeline-latest-edge-hint]")).toBeNull();
    rerender(
      <LoudnessHistoryChart
        {...baseProps}
        orientation={orientation}
        selectionEdge="left"
        showLatestEdgeHint
      />
    );
    expect(container.querySelector("[data-timeline-latest-edge-hint]")).toBeTruthy();
  }
);

it("inspects a read-only chart by touch without moving its cursor or viewport", () => {
  const inspect = vi.fn(),
    mutate = vi.fn();
  const { container } = renderChart(["momentary"], {
    readOnly: true,
    historyChartInteractive: false,
    onHistoryHoverMove: inspect,
    onHistoryPointerDown: mutate,
    onHistoryPointerMove: mutate,
    onHistoryPointerUp: mutate,
    onHistoryWheel: mutate,
    setSelectedOffset: mutate,
  });
  const chart = container.querySelector('[data-ui-part="history"]');
  fireEvent.pointerDown(chart, { pointerType: "touch", clientX: 8, clientY: 12 });
  fireEvent.pointerMove(chart, { pointerType: "touch", clientX: 10, clientY: 13 });
  fireEvent.pointerUp(chart);
  fireEvent.wheel(chart, { deltaY: 5 });
  fireEvent.doubleClick(chart);
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(mutate).not.toHaveBeenCalled();
});
