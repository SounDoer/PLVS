/** @vitest-environment jsdom */
import { render, renderHook, fireEvent, within } from "@testing-library/react";
import { it, vi, expect } from "vitest";
import { openLiveReader } from "../runtime/liveReader.js";
import { readerSession, observation, selection } from "../testing/readerSession.js";
import { displayReaderInputs } from "../runtime/displayReaderInputs.js";
import { displayLayout } from "./displayLayout.js";
import { DisplayWorkspace } from "./DisplayWorkspace.jsx";
import { useDisplayData } from "./useDisplayData.js";
import { MODULE_CATALOG } from "./moduleCatalog.js";

vi.mock("../persistence/index.js", () => {
  throw Error("reader imported persistence");
});
vi.mock("../ipc/env.js", () => {
  throw Error("reader imported platform");
});

it("renders every shared tab from one reader and follows the Workbench cursor", async () => {
  const session = readerSession();
  const tabs = Object.keys(MODULE_CATALOG);
  const workspace = {
    tree: { type: "leaf", tabs, activeTab: "stats" },
    panelsById: Object.fromEntries(tabs.map((id) => [id, { id, moduleId: id, customTitle: id }])),
    panelOrder: tabs,
    panelControlsById: {},
  };
  const profileDocument = {
    referenceLufs: -23,
    rules: [{ metricId: "integrated", op: ">", value: -18, severity: "fail" }],
  };
  const settings = {
    profileDocument,
    workspace,
    historyRetentionSec: 60,
    running: true,
    followDesktop: true,
  };
  const reader = await openLiveReader({ attach: session.attach, settings, publish: vi.fn() });
  try {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      }
    );
    const channel = session.clients[0];
    session.record(...[1, 2, 3, 4].map((n) => observation(n)));
    for (let i = 1; i <= 4; i++) channel.send(i);
    const { result, rerender } = renderHook(() =>
      useDisplayData(displayReaderInputs(reader.read(), settings))
    );
    const state = displayLayout(workspace, { width: 800, height: 480, dividerPx: 4 });
    expect(result.current.data.frameData.displayAudio.integrated).toBe(-16);
    expect(result.current.data.profile).toBe(profileDocument);
    expect(result.current.data.historyData.totalSamples).toBe(4);
    expect(result.current.data.historyData.selectSnapshot).toBeUndefined();
    const root = render(<DisplayWorkspace state={state} {...result.current.data} />);
    for (const tab of tabs) {
      fireEvent.click(within(root.container).getByRole("tab", { name: tab }));
      expect(root.container.querySelector("[data-ui-panel]").getAttribute("data-ui-panel")).toBe(
        tab
      );
    }
    expect(session.attach).toHaveBeenCalledTimes(1);
    expect(channel.configure).not.toHaveBeenCalled();
    session.select(selection(1, 100));
    await vi.waitFor(() => expect(reader.read().snapshot?.source).toBeTruthy());
    rerender();
    expect(result.current.data.historyData.selectedMediaTimestampMs).toBe(100);
    expect(result.current.data.frameData.peakFrozen).toBe(true);
    session.select(selection(2));
    rerender();
    expect(result.current.data.historyData.selectedOffset).toBe(-1);
    root.unmount();
  } finally {
    vi.unstubAllGlobals();
    await reader.detach();
  }
});
