/** @vitest-environment jsdom */
import { render, renderHook, fireEvent, within } from "@testing-library/react";
import { it, vi, expect } from "vitest";
import { openLiveReader } from "../runtime/liveReader.js";
import { readerSession, observation, selection } from "../testing/readerSession.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import { resolveDisplayConfig } from "../runtime/displayConfig.js";
import { displayReaderInputs, fileDisplayInputs } from "../runtime/displayReaderInputs.js";
import { displayLayout } from "./displayLayout.js";
import { DisplayWorkspace } from "./DisplayWorkspace.jsx";
import { useDisplayData } from "./useDisplayData.js";
import { projectConfig, projectView } from "../webDisplay/projectView.js";
import { historyPage } from "../webDisplay/visibleHistory.js";
import { encodePacket, decodePacket } from "../webDisplay/wire.js";
import { createViewReceiver } from "../webDisplay/receiveView.js";
import { MODULE_CATALOG } from "./moduleCatalog.js";

vi.mock("../persistence/index.js", () => {
  throw Error("reader imported persistence");
});
vi.mock("../ipc/env.js", () => {
  throw Error("reader imported platform");
});

it("uses the File view's own range after a preset change and restores Follow Desktop", () => {
  const intake = new FrameIntake();
  const settings = { historyRetentionSec: 60 };
  const displayFor = (max, followDesktop = false) =>
    resolveDisplayConfig(
      {
        workspace: {
          tree: { type: "leaf", tabs: ["spec"], activeTab: "spec" },
          panelOrder: ["spec"],
          panelsById: { spec: { id: "spec", moduleId: "spectrum" } },
          panelControlsById: {
            spec: {
              spectrumPeakMarkers: true,
              linkFrequencyViewport: false,
              spectrumXMinFreq: 250,
              spectrumXMaxFreq: max,
              spectrumTiltDbPerOctave: 0,
            },
          },
        },
        followDesktop,
      },
      { channels: 2 }
    );
  const wide = displayFor(2000);
  const key = wide.derived.spectrumRequests[0].key;
  const row = { bandCentersHz: [250, 500, 1000, 2000], smoothDb: [-90, -90, -25, -90] };
  intake.pushVisualHistRow({ timestampMs: 40, spectrumByKey: { [key]: row } }, 100, 48000);
  const file = {
    channelCount: 2,
    selectedOffset: -1,
    displayAudio: { spectrumResultsByKey: { [key]: row } },
    histSourceList: [],
    intake,
  };
  const { result, rerender, unmount } = renderHook(
    (display) => useDisplayData(fileDisplayInputs(display, settings, file, display.topology, 1)),
    { initialProps: wide }
  );
  const owner = () => result.current.data.frameData.livePanelPeaks;
  const peaks = () => owner().read("spec", key).tracker.peaks;
  expect(peaks().map((p) => p.freq)).toEqual([1000]);
  rerender(displayFor(600));
  expect(peaks()).toEqual([]);
  rerender(displayFor(2000, true));
  expect(owner()).toBe(intake.livePanelPeaks);
  expect(owner().read("spec", key)).toBeNull();
  unmount();
});

it.each(["local", "browser"])(
  "renders every shared tab from one reader and follows the Workbench cursor (%s)",
  async (mode) => {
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
      const receive = createViewReceiver();
      let revision = 0;
      function viewer() {
        const { data } = result.current;
        if (mode === "local") return <DisplayWorkspace state={state} {...data} />;
        const setup = projectConfig(state, data, {});
        const { frame, history } = projectView(setup, data);
        const packet = historyPage(history, new Map()).packet;
        const props = receive(
          decodePacket(
            encodePacket({ generation: ++revision, config: setup.config, frame, ...packet })
          )
        );
        expect(props.frameData.displayAudio.integrated).toEqual(
          data.frameData.displayAudio.integrated
        );
        expect(props.historyData.selectedMediaTimestampMs).toEqual(
          data.historyData.selectedMediaTimestampMs
        );
        expect(props.historyData.histSourceList.length).toBe(
          data.historyData.histSourceList.length
        );
        return <DisplayWorkspace {...props} />;
      }
      const root = render(viewer());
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
      root.rerender(viewer());
      expect(result.current.data.historyData.selectedMediaTimestampMs).toBe(100);
      expect(result.current.data.frameData.peakFrozen).toBe(true);
      session.select(selection(2));
      rerender();
      root.rerender(viewer());
      expect(result.current.data.historyData.selectedOffset).toBe(-1);
      root.unmount();
    } finally {
      vi.unstubAllGlobals();
      await reader.detach();
    }
  }
);

it("updates both read-only meters when a stopped reader publishes a Hold reset", async () => {
  const session = readerSession();
  const workspace = {
    tree: { type: "leaf", tabs: ["level"], activeTab: "level" },
    panelOrder: ["level"],
    panelsById: { level: { id: "level", moduleId: "levelMeter" } },
    panelControlsById: { level: { levelMeterMode: "peak", levelMeterMaxHold: "hold" } },
  };
  const settings = { workspace, historyRetentionSec: 60, running: false, followDesktop: true };
  const state = displayLayout(workspace, { width: 800, height: 480, dividerPx: 4 });
  const publish = vi.fn();
  const reader = await openLiveReader({ attach: session.attach, settings, publish });
  try {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      }
    );
    session.record(observation(1));
    session.clients[0].send(1);
    await Promise.resolve();
    function Pair({ view }) {
      const { data } = useDisplayData(displayReaderInputs(view, settings));
      return (
        <>
          <DisplayWorkspace state={state} {...data} />
          <DisplayWorkspace state={state} {...data} />
        </>
      );
    }
    const before = publish.mock.lastCall[0];
    const root = render(<Pair view={before} />);
    const holds = () => root.container.querySelectorAll("[data-hold-line]");
    expect(holds()).toHaveLength(4);
    expect(within(root.container).queryByRole("button", { name: "reset max hold" })).toBeNull();
    fireEvent.click(holds()[0]);
    expect(holds()).toHaveLength(4);
    reader.clearHold("level", null, null);
    await Promise.resolve();
    const after = publish.mock.lastCall[0];
    expect(after).not.toBe(before);
    expect(after.displayAudio.peakDb).toBe(before.displayAudio.peakDb);
    root.rerender(<Pair view={after} />);
    expect(holds()).toHaveLength(0);
    root.unmount();
  } finally {
    vi.unstubAllGlobals();
    await reader.detach();
  }
});
