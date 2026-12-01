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
  const row = { timestampMs: 1000, spatialBands: new Uint8Array(80) };
  row.spatialBands[6] = 180;
  const tree = (panelControls) => (
    <FrameDataProvider
      value={{ displayAudio: { rmsDb: Array(8).fill(-18) }, peakLabelContext: { formatId: "7.1" } }}
    >
      <HistoryDataProvider
        value={{
          visualWaveformHist: [row],
          historyChartInteractive: true,
          totalSamples: 1,
          captureCurrentSnapshot,
          setSelectedOffset,
        }}
      >
        <PanelInstanceProvider value={{ panelControls }}>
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
  expect(plot.querySelector("polygon[fill-opacity]")).toBeNull();
  view.rerender(tree({ spatialScopeFrequencyBands: true, spatialScopeEnergyCenters: true }));
  expect(grid()).toBe(top);
  expect(plot.querySelectorAll("polygon[fill-opacity]")).toHaveLength(1);
  expect(view.container.querySelectorAll("circle")).toHaveLength(1);
  view.rerender(tree({ spatialScopeView: "spatial" }));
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
});
