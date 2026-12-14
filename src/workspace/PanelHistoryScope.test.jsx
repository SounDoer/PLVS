/** @vitest-environment jsdom */
import { render } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  HistoryDataProvider,
  PanelChromeProvider,
  useHistoryData,
  usePanelInstanceData,
} from "./AudioDataContext.jsx";
import { DEFAULT_WORKSPACE_STATE } from "./constants.js";
import { DragProvider } from "./DragContext.jsx";
import { SplitLayout } from "./SplitLayout.jsx";
import { WorkspacePreviewProvider } from "./WorkspaceContext.jsx";

const header = vi.fn();
const chart = vi.fn();
const range = vi.fn();

function TimeRange() {
  const { panelVisible } = usePanelInstanceData();
  if (!panelVisible) return null;
  return <RangeReader />;
}

function RangeReader() {
  range(useHistoryData());
  return null;
}

vi.mock("../components/PanelSettingsMenu.jsx", () => ({
  PanelSettingsMenu() {
    header();
    return <TimeRange />;
  },
}));
vi.mock("../components/panels/LoudnessPanel", () => ({
  LoudnessPanel() {
    chart(useHistoryData());
    return null;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = vi.fn().mockImplementation((media) => ({
    matches: false,
    media,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

it.each([false, true])(
  "delivers history to the plot and its settings without rebuilding headers, fullscreen=%s",
  (fullscreen) => {
    const state = {
      ...DEFAULT_WORKSPACE_STATE,
      tree: { type: /** @type {const} */ ("leaf"), tabs: ["loudness"], activeTab: "loudness" },
      fullscreenId: fullscreen ? "loudness" : null,
    };
    const chrome = {};
    const onDrop = vi.fn();
    const layout = () => (
      <PanelChromeProvider value={chrome}>
        <WorkspacePreviewProvider state={state}>
          <DragProvider onDrop={onDrop}>
            <SplitLayout />
          </DragProvider>
        </WorkspacePreviewProvider>
      </PanelChromeProvider>
    );
    const tree = (count, selectedOffset = -1) => (
      <HistoryDataProvider
        value={{
          selectedOffset,
          running: true,
          histSourceList: Array.from({ length: count }, () => ({})),
        }}
      >
        {layout()}
      </HistoryDataProvider>
    );
    const { rerender } = render(tree(10));
    expect(header).toHaveBeenCalledTimes(fullscreen ? 2 : 1);
    header.mockClear();
    for (const count of [11, 12, 13]) {
      rerender(tree(count));
      const current = chart.mock.lastCall[0];
      expect(current.histSourceList).toHaveLength(count);
      expect(current.historyTimeTicks.length).toBeGreaterThan(0);
      expect(range.mock.lastCall[0]).toBe(current);
    }
    expect(header).not.toHaveBeenCalled();
    rerender(tree(13, 0));
    expect(header).toHaveBeenCalledTimes(fullscreen ? 2 : 1);
    header.mockClear();
    rerender(tree(13, 0.2));
    expect(header).not.toHaveBeenCalled();
    expect(chart.mock.lastCall[0].selectedOffset).toBe(0.2);
    rerender(tree(14));
    expect(header).toHaveBeenCalledTimes(fullscreen ? 2 : 1);
  }
);
