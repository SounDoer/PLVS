/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import {
  FrameDataProvider,
  HistoryDataProvider,
  PanelInstanceProvider,
  PanelChromeProvider,
} from "../../workspace/AudioDataContext.jsx";
import { SpatialScopePanel } from "./SpatialScopePanel.jsx";
import { deriveChannelLabelRuntime } from "../../runtime/appRuntimeDerivations.js";
import { rolesForLayout } from "../../math/channelLayoutTable.js";

it("keeps detected 7.1 geometry when manual roles duplicate or lose a direction", () => {
  const roles = ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"];
  const tree = (channelLabelOverrides) => {
    const { peakLabelContext } = deriveChannelLabelRuntime({
      channelCount: 8,
      channelLabelOverrides,
      autoChannelRoles: roles,
    });
    return (
      <FrameDataProvider
        value={{
          displayAudio: { rmsDb: [-62, -10, -35, 0, -50, -28, -60, -45] },
          peakLabelContext,
        }}
      >
        <HistoryDataProvider value={{}}>
          <PanelInstanceProvider value={{ panelControls: {} }}>
            <SpatialScopePanel />
          </PanelInstanceProvider>
        </HistoryDataProvider>
      </FrameDataProvider>
    );
  };
  const panel = render(tree({}));
  const geometry = () => panel.container.querySelector('svg[role="img"]').innerHTML;
  const initial = geometry();
  const frontX = ["L", "R"].map((label) => panel.getByText(label).getAttribute("x"));
  panel.rerender(tree({ 8: ["L", "L", "generic", "R", ...roles.slice(4)] }));
  expect(geometry()).toBe(initial);
  expect(panel.getAllByText("L").map((label) => label.getAttribute("x"))).toEqual(frontX);
  expect(panel.getByText("Ch 3")).toBeTruthy();
  expect(panel.queryByText("R")).toBeNull();
});

it("uses a complete manual standard layout only when all automatic directions are unknown", () => {
  const roles = rolesForLayout("7.1.4");
  const unknown = roles.map(() => "generic");
  const rmsDb = roles.map((_, i) => -18 - i);
  const spatialBands = new Uint8Array(roles.length * 30);
  spatialBands[8 * 30 + 5] = 219;
  const tree = (autoChannelRoles, manualRoles) => {
    const { peakLabelContext } = deriveChannelLabelRuntime({
      channelCount: roles.length,
      channelLabelOverrides: manualRoles ? { 12: manualRoles } : {},
      autoChannelRoles,
    });
    return (
      <FrameDataProvider value={{ displayAudio: { rmsDb }, peakLabelContext }}>
        <HistoryDataProvider value={{ visualWaveformHist: [{ timestampMs: 1000, spatialBands }] }}>
          <PanelInstanceProvider
            value={{
              panelControls: { spatialScopeFrequencyBands: true, spatialScopeEnergyCenters: true },
            }}
          >
            <SpatialScopePanel />
          </PanelInstanceProvider>
        </HistoryDataProvider>
      </FrameDataProvider>
    );
  };
  const view = render(tree(roles));
  const geometry = () => view.getByRole("img").innerHTML;
  const detected = geometry();
  const centers = () =>
    Array.from(view.container.querySelectorAll("svg[aria-hidden] circle"), (marker) => [
      marker.getAttribute("cx"),
      marker.getAttribute("cy"),
    ]);
  const detectedCenters = centers();
  expect(detectedCenters).toHaveLength(2);

  for (const automatic of [unknown, null]) {
    view.rerender(tree(automatic, roles));
    expect(geometry()).toBe(detected);
    expect(centers()).toEqual(detectedCenters);
    expect(view.getByRole("img").querySelectorAll("path[transform]")).toHaveLength(1);
    expect(view.getByText("Ltf")).toBeTruthy();
  }

  const swapped = ["R", "L", ...roles.slice(2)];
  view.rerender(tree(swapped, roles));
  expect(geometry()).not.toBe(detected);

  for (const [automatic, manual] of [
    [unknown, undefined],
    [unknown, swapped],
    [["L", ...unknown.slice(1)], roles],
  ]) {
    view.rerender(tree(automatic, manual));
    expect(view.getByText("Speaker directions unavailable")).toBeTruthy();
  }
});

it("keeps the 7.1.4 plot clear when Live, File or Snapshot has no frequency bands", () => {
  const roles = rolesForLayout("7.1.4");
  const { peakLabelContext } = deriveChannelLabelRuntime({
    channelCount: roles.length,
    channelLabelOverrides: {},
    autoChannelRoles: roles,
  });
  const tree = (elapsed, history = {}) => (
    <div data-ui-panel="spatial-scope">
      <FrameDataProvider
        value={{
          displayAudio: { rmsDb: roles.map((_, i) => -18 - i), frameElapsedMs: elapsed },
          peakLabelContext,
        }}
      >
        <HistoryDataProvider
          value={{
            sourceMode: "live",
            running: true,
            selectedOffset: -1,
            visualWaveformHist: [],
            ...history,
          }}
        >
          <PanelInstanceProvider
            value={{
              panelControls: { spatialScopeFrequencyBands: true, spatialScopeEnergyCenters: true },
            }}
          >
            <SpatialScopePanel />
          </PanelInstanceProvider>
        </HistoryDataProvider>
      </FrameDataProvider>
    </div>
  );
  const view = render(tree(40));
  const plot = view.getByRole("img");
  const spatialBands = new Uint8Array(roles.length * 30);
  spatialBands[5] = 219;
  expect(view.queryByRole("status")).toBeNull();
  const withBands = { visualWaveformHist: [{ timestampMs: 1200, spatialBands }] };
  view.rerender(tree(1200, withBands));
  expect(plot.querySelector("path[transform]")).toBeTruthy();
  for (const [ms, state] of [
    [1200, { running: false, visualWaveformHist: null }],
    [40, { selectedOffset: 0 }],
    [40, { sourceMode: "file" }],
    [1200, {}],
  ]) {
    view.rerender(tree(ms, state));
    expect(view.queryByRole("status")).toBeNull();
    expect(view.getByRole("img")).toBe(plot);
    expect(plot.querySelector("path[transform]")).toBeNull();
    expect(view.container.querySelectorAll("svg[aria-hidden] circle")).toHaveLength(2);
  }
  view.rerender(tree(1200, { panelNotice: "History Is Off" }));
  expect(view.getByRole("status").textContent).toBe("History Is Off");
  view.rerender(tree(1200, withBands));
  expect(view.queryByRole("status")).toBeNull();
  expect(plot.querySelector("path[transform]")).toBeTruthy();
});

it("separates the overlays, planar rotation and Snapshot gestures", () => {
  const captureCurrentSnapshot = vi.fn();
  const setSelectedOffset = vi.fn();
  const row = { timestampMs: 1000, spatialBands: new Uint8Array(240) };
  // Consecutive band codes for the floor, midpoint, display ceiling and encoded maximum.
  row.spatialBands.set([1, 110, 219, 255], 5);
  const onPanelControlsChange = vi.fn((controls) => view.rerender(tree(controls)));
  const tree = (panelControls, rmsDb = Array(8).fill(-18)) => (
    <FrameDataProvider value={{ displayAudio: { rmsDb }, peakLabelContext: { formatId: "7.1" } }}>
      <HistoryDataProvider
        value={{
          visualWaveformHist: [row],
          historyChartInteractive: true,
          totalSamples: 1,
          captureCurrentSnapshot,
          setSelectedOffset,
        }}
      >
        <PanelInstanceProvider value={{ panelControls, onPanelControlsChange }}>
          <SpatialScopePanel />
        </PanelInstanceProvider>
      </HistoryDataProvider>
    </FrameDataProvider>
  );
  const view = render(tree({}));
  const plot = view.getByRole("img");
  const grid = () => plot.querySelector("polygon").getAttribute("points");
  const top = grid();
  expect(view.container.querySelector("circle")).toBeNull();
  expect(plot.querySelector("path[transform]")).toBeNull();
  view.rerender(tree({ spatialScopeFrequencyBands: true, spatialScopeEnergyCenters: true }));
  expect(grid()).toBe(top);
  const profiles = plot.querySelectorAll("path[transform]");
  expect(profiles).toHaveLength(1);
  expect(profiles[0].getAttribute("stroke")).toBe("none");
  expect(profiles[0].getAttribute("fill")).toBe("var(--ui-spectrum-primary)");
  expect(profiles[0].getAttribute("d")).toMatch(/^M[1-9][\d.]*,0 L[\d.]+,[\d.]+.* Z$/);
  expect(view.container.querySelectorAll("circle")).toHaveLength(1);
  const shape = profiles[0].getAttribute("d");
  const halfWidths = shape
    .split(" L")
    .slice(1, 4)
    .map((point) => Number(point.split(",")[1]));
  const maxHalfWidth = 40 * 0.09;
  expect(halfWidths).toEqual([maxHalfWidth / 2, maxHalfWidth, maxHalfWidth]);
  view.rerender(tree({ spatialScopeView: "spatial", spatialScopeFrequencyBands: true }));
  expect(plot.querySelector("path[transform]").getAttribute("d")).toBe(shape);
  const oblique = grid();
  expect(oblique).not.toBe(top);
  plot.setPointerCapture = vi.fn();
  const pointer = (type, button, x) =>
    fireEvent(plot, new MouseEvent(type, { bubbles: true, button, clientX: x, clientY: 40 }));
  pointer("pointerdown", 0, 10);
  pointer("pointermove", 0, 80);
  pointer("pointerup", 0, 80);
  expect(grid()).toBe(oblique);
  pointer("pointerdown", 2, 10);
  pointer("pointermove", 2, 80);
  pointer("pointerup", 2, 80);
  expect(grid()).not.toBe(oblique);
  expect(onPanelControlsChange.mock.lastCall[0].spatialScopeAzimuthDeg).toBeCloseTo(
    (0.28 * 180) / Math.PI + 28
  );
  expect(captureCurrentSnapshot).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) {
    pointer("pointerdown", 2, 10);
    pointer("pointerup", 2, 10);
  }
  expect(grid()).toBe(oblique);
  fireEvent.click(plot, { button: 0 });
  expect(captureCurrentSnapshot).toHaveBeenCalledOnce();
  fireEvent.doubleClick(plot, { button: 0 });
  expect(setSelectedOffset).toHaveBeenCalledWith(-1);
  view.rerender(
    tree({}, [-Infinity, -Infinity, -18, -Infinity, -Infinity, -Infinity, -Infinity, -Infinity])
  );
  const activeSpoke = plot.querySelector("line:not([stroke-dasharray])");
  expect(activeSpoke.hasAttribute("clip-path")).toBe(false);
  expect(Number(activeSpoke.getAttribute("y2"))).toBeLessThan(
    Number(activeSpoke.getAttribute("y1"))
  );
});

it.each(["layered", "spatial"])(
  "closes the Stereo contour through the origin in %s view",
  (view) => {
    const panel = render(
      <FrameDataProvider
        value={{ displayAudio: { rmsDb: [-18, -30] }, peakLabelContext: { formatId: "stereo" } }}
      >
        <HistoryDataProvider value={{}}>
          <PanelInstanceProvider value={{ panelControls: { spatialScopeView: view } }}>
            <SpatialScopePanel />
          </PanelInstanceProvider>
        </HistoryDataProvider>
      </FrameDataProvider>
    );
    const plot = panel.container.querySelector('svg[role="img"]');
    const vertices = plot
      .querySelector('polygon[stroke="var(--primary)"]')
      .getAttribute("points")
      .split(" ");
    expect(vertices).toHaveLength(3);
    const spokes = [...plot.querySelectorAll("line:not([stroke-dasharray])")];
    expect(spokes).toHaveLength(2);
    for (const spoke of spokes) {
      for (const end of [1, 2]) {
        const x = Number(spoke.getAttribute("x" + end));
        const y = Number(spoke.getAttribute("y" + end));
        expect(
          vertices.some((v) => {
            const [vx, vy] = v.split(",").map(Number);
            return Math.hypot(vx - x, vy - y) < 1e-8;
          })
        ).toBe(true);
      }
    }
  }
);

it.each(["layered", "spatial"])("skips silent directions per bed in %s view", (view) => {
  const tree = (rmsDb, formatId = "7.1.4") => (
    <FrameDataProvider value={{ displayAudio: { rmsDb }, peakLabelContext: { formatId } }}>
      <HistoryDataProvider value={{}}>
        <PanelInstanceProvider value={{ panelControls: { spatialScopeView: view } }}>
          <SpatialScopePanel />
        </PanelInstanceProvider>
      </HistoryDataProvider>
    </FrameDataProvider>
  );
  // Independent main and height beds. LFE is active and both side channels are at the floor.
  const levels = [-12, -18, -20, 0, -24, -30, -84, -Infinity, -18, -Infinity, -Infinity, -Infinity];
  const panel = render(tree(levels));
  const plot = panel.container.querySelector('svg[role="img"]');
  const shape = (tag) => panel.container.querySelector(tag + '[stroke="var(--primary)"]');
  const spokes = () => [...plot.querySelectorAll("g > line[stroke-dasharray]")];
  const endpoints = (line) => ["x2", "y2"].map((k) => Number(line.getAttribute(k)));
  const vertices = () =>
    shape("polygon")
      .getAttribute("points")
      .split(" ")
      .map((p) => p.split(",").map(Number));
  expect(shape("polygon").getAttribute("stroke-width")).toBe("var(--ui-chart-trace-width)");
  expect(spokes()[0].getAttribute("stroke-width")).toBe("var(--ui-chart-guide-width)");
  const points = vertices();
  expect(points).toHaveLength(5);
  // Sorted main directions: Lb, Ls, L, C, R, Rs, Rb.
  for (const index of [0, 2, 3, 4, 6]) {
    const guide = spokes()[index];
    const [x, y] = endpoints(guide.nextElementSibling);
    expect([Number(guide.getAttribute("x1")), Number(guide.getAttribute("y1"))]).toEqual([x, y]);
    expect(guide.getAttribute("stroke-dashoffset")).toBe("var(--ui-chart-dash-length)");
    expect(points.some(([vx, vy]) => Math.hypot(vx - x, vy - y) < 1e-8)).toBe(true);
  }
  for (const i of [1, 5]) expect(spokes()[i].nextElementSibling).toBeNull();
  expect(plot.querySelectorAll("g > line[stroke]:not([stroke-dasharray])")).toHaveLength(7);
  const sparse = Array(12).fill(-Infinity);
  sparse[3] = 0;
  panel.rerender(tree(sparse));
  expect(plot.querySelectorAll("g polygon, g circle, g line:not([stroke-dasharray])")).toHaveLength(
    0
  );
  sparse[2] = -83.99;
  panel.rerender(tree([...sparse]));
  expect(shape("line")).toBeTruthy();
  sparse[0] = -18;
  panel.rerender(tree([...sparse]));
  expect(vertices()).toHaveLength(3);
  sparse[1] = -20;
  panel.rerender(tree([...sparse]));
  const weakCentreHull = vertices();
  expect(weakCentreHull).toHaveLength(3);
  expect(spokes()[3].nextElementSibling).toBeTruthy();
  sparse[2] = -84;
  panel.rerender(tree([...sparse]));
  expect(spokes()[3].nextElementSibling).toBeNull();
  expect(vertices()).toEqual(weakCentreHull);
  sparse[2] = -6;
  panel.rerender(tree([...sparse]));
  expect(vertices()).toHaveLength(4);
  panel.rerender(tree([-18, -84], "stereo"));
  expect(shape("line")).toBeTruthy();
  expect(shape("polygon")).toBeNull();
});

it("reflows on an axis font change at fixed width and reserves enlargement for manual hiding", () => {
  const observed = new Map();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(element) {
        observed.set(element, this.callback);
      }
      disconnect() {
        observed.clear();
      }
    }
  );
  const bounds = vi
    .spyOn(SVGSVGElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 100, 100));
  const getStyle = window.getComputedStyle;
  let font = 12;
  vi.stubGlobal("getComputedStyle", (element) =>
    element instanceof SVGSVGElement
      ? { fontSize: font + "px", font: font + "px sans-serif" }
      : getStyle(element)
  );
  let wide = false;
  const glyphs = vi
    .spyOn(HTMLSpanElement.prototype, "getBoundingClientRect")
    .mockImplementation(function () {
      return new DOMRect(0, 0, wide ? 110 : (this.dataset.glyph?.length ?? 0) * font * 0.6, font);
    });
  const tree = (hideAxesAndLabels) => (
    <FrameDataProvider
      value={{
        displayAudio: { rmsDb: Array(12).fill(-20) },
        peakLabelContext: { formatId: "7.1.4" },
      }}
    >
      <HistoryDataProvider value={{}}>
        <PanelChromeProvider value={{ hideAxesAndLabels }}>
          <PanelInstanceProvider value={{ panelControls: {} }}>
            <SpatialScopePanel />
          </PanelInstanceProvider>
        </PanelChromeProvider>
      </HistoryDataProvider>
    </FrameDataProvider>
  );
  try {
    const panel = render(tree(false));
    const names = () => panel.container.querySelectorAll("svg text");
    const plot = () => panel.container.querySelector('svg[role="img"]').innerHTML;
    const initial = plot();
    const probe = [...observed.keys()].find((el) => el instanceof HTMLSpanElement);
    expect(names()).toHaveLength(11);
    font = 16;
    act(() => observed.get(probe)());
    expect(names()).toHaveLength(0);
    expect(plot()).toEqual(initial);
    font = 12;
    act(() => observed.get(probe)());
    expect(names()).toHaveLength(11);
    wide = true;
    act(() => observed.get(probe)());
    expect(names()).toHaveLength(0);
    wide = false;
    act(() => observed.get(probe)());
    expect(names()).toHaveLength(11);
    panel.rerender(tree(true));
    expect(names()).toHaveLength(0);
    expect(plot()).not.toEqual(initial);
  } finally {
    bounds.mockRestore();
    glyphs.mockRestore();
    vi.unstubAllGlobals();
  }
});
