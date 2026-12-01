/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import {
  FrameDataProvider,
  HistoryDataProvider,
  PanelInstanceProvider,
} from "../../workspace/AudioDataContext.jsx";
import { SpatialScopePanel } from "./SpatialScopePanel.jsx";

it("separates the overlays, planar rotation and Snapshot gestures", () => {
  const captureCurrentSnapshot = vi.fn();
  const setSelectedOffset = vi.fn();
  const row = { timestampMs: 1000, spatialBands: new Uint8Array(240) };
  row.spatialBands[6] = 180;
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
    for (const [i, spoke] of spokes.entries()) {
      const [x, y] = vertices[i].split(",").map(Number);
      expect(x).toBeCloseTo(Number(spoke.getAttribute("x2")));
      expect(y).toBeCloseTo(Number(spoke.getAttribute("y2")));
      expect(vertices[2]).toBe([spoke.getAttribute("x1"), spoke.getAttribute("y1")].join(","));
    }
  }
);
