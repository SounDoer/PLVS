/** @vitest-environment jsdom */
import { render, renderHook, fireEvent, within } from "@testing-library/react";
import { it, vi, expect } from "vitest";
import { openLiveReader } from "../runtime/liveReader.js";
import { readerSession, observation, selection } from "../testing/readerSession.js";
import { createSnapshotTables, snapshotVisuals } from "../lib/snapshotView.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import { useFileInstruments } from "../runtime/useFileViewInstruments.js";
import { resolveDisplayConfig } from "../runtime/displayConfig.js";
import { displayReaderInputs, fileDisplayInputs } from "../runtime/displayReaderInputs.js";
import { displayLayout } from "./displayLayout.js";
import { DisplayWorkspace } from "./DisplayWorkspace.jsx";
import { createDisplayData } from "./displayData.js";
import { useDisplayData } from "./useDisplayData.js";
import { prepareDisplay, projectConfig, projectView } from "../webDisplay/projectView.js";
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
    (display) => {
      const instruments = useFileInstruments(file, wide);
      return useDisplayData(
        fileDisplayInputs(display, settings, { ...file, instruments }, display.topology, 1)
      );
    },
    { initialProps: wide }
  );
  const owner = () => result.current.data.frameData.livePanelPeaks;
  const peaks = () => owner().read("spec", key).tracker.peaks;
  expect(peaks().map((p) => p.freq)).toEqual([1000]);
  rerender(displayFor(600));
  expect(peaks()).toEqual([]);
  rerender(displayFor(2000, true));
  expect(peaks().map((p) => p.freq)).toEqual([1000]);
  unmount();
});

it("restores File holds for Desktop and a late Web guest across toggles, added panels and seeks", () => {
  const intake = new FrameIntake();
  function layout(mode, extra = false, tilt = 0, spectrumView = "combined") {
    const tabs = ["spec", "map", "fan", ...(extra ? ["added"] : [])];
    const spec = {
      spectrumView,
      spectrumMaxHold: mode,
      spectrumPeakMarkers: true,
      spectrumTiltDbPerOctave: tilt,
    };
    return resolveDisplayConfig(
      {
        followDesktop: true,
        workspace: {
          tree: { type: "leaf", tabs, activeTab: "spec" },
          panelOrder: tabs,
          panelsById: Object.fromEntries(
            tabs.map((id) => [
              id,
              {
                id,
                moduleId: id === "fan" ? "vectorscope" : id === "map" ? "stereo-map" : "spectrum",
              },
            ])
          ),
          panelControlsById: {
            spec,
            added: spec,
            map: { stereoMapMode: "position", stereoMapMaxHold: mode },
            fan: { vectorscopeMode: "polarLevel", vectorscopePolarLevelMaxHold: mode },
          },
        },
      },
      { channels: 2 }
    );
  }
  const enabled = layout("hold");
  const spec = enabled.derived.spectrumRequests[0].key;
  const map = enabled.derived.stereoMapRequests[0].key;
  const fan = enabled.derived.vectorscopeRequests[0].key;
  const file = { intake, channelCount: 2, selectedOffset: -1, histSourceList: [] };
  function append(timestampMs, loud) {
    const bandCentersHz = [250, 500, 1000, 2000];
    const spectrumByKey = {
      [spec]: { bandCentersHz, smoothDb: [-90, -90, loud ? -15 : -65, -90] },
    };
    const stereoMapByKey = {
      [map]: { bandCentersHz, pl: [1, 1, 1, 1], pr: Array(4).fill(loud ? 0 : 1), c: [0, 0, 0, 0] },
    };
    const vectorscopeByKey = {
      [fan]: { pairs: Array(200).fill(loud ? 1 : 0.125), correlation: 1 },
    };
    intake.pushVisualHistRow(
      { timestampMs, spectrumByKey, stereoMapByKey, vectorscopeByKey },
      100,
      48000
    );
    file.displayAudio = {
      spectrumResultsByKey: spectrumByKey,
      stereoMapResultsByKey: stereoMapByKey,
      vectorscopeResultsByKey: vectorscopeByKey,
    };
  }
  append(100, false);
  append(200, true);
  append(300, false);
  const { result, rerender, unmount } = renderHook(
    (display) => {
      const instruments = useFileInstruments(file, display);
      return useDisplayData(
        fileDisplayInputs(display, {}, { ...file, instruments }, display.topology, 1)
      ).data;
    },
    { initialProps: layout("off") }
  );
  const desktop = () => result.current.frameData;
  function guest(display) {
    const data = result.current;
    const setup = projectConfig(display.workspace, data, {});
    const { frame, history } = projectView(setup, data);
    return createViewReceiver()(
      decodePacket(
        encodePacket({
          generation: 1,
          config: setup.config,
          frame,
          ...historyPage(history, new Map()).packet,
        })
      )
    );
  }
  function check(frame) {
    expect(frame.liveSpectrumHolds.read("spec", spec, "hold").primary[2]).toBe(-15);
    // Positive tilt shifts the interpolated maximum toward the next octave.
    const hz = frame.livePanelPeaks.read("spec", spec).tracker.peaks[0].freq;
    expect(hz).toBeGreaterThanOrEqual(1000);
    expect(hz).toBeLessThan(1000 * Math.SQRT2);
    expect(frame.livePanelPeaks.read("map", map).peaks.values.maximum[0]).toBe(1);
    expect(Math.max(...frame.livePanelPeaks.read("fan", fan).held)).toBeGreaterThan(1);
  }
  rerender(enabled);
  check(desktop());
  append(400, false);
  rerender(layout("hold"));
  check(desktop());
  rerender(layout("off"));
  expect(desktop().livePanelPeaks.read("fan", fan).held).toBeNull();
  expect(desktop().livePanelPeaks.read("map", map)).toBeNull();
  const added = layout("hold", true, 3);
  rerender(added);
  check(desktop());
  check(guest(added).frameData);
  expect(desktop().liveSpectrumHolds.read("added", spec, "hold").primary[2]).toBe(-15);
  const tracker = desktop().livePanelPeaks.read("added", spec).tracker;
  const source = {
    spectrumByKey: intake.snapshotVisualSpectrumByKey(),
    stereoMapByKey: intake.snapshotVisualStereoMapByKey(),
    vectorscopeByKey: intake.snapshotVisualVectorscopeByKey(),
  };
  Object.assign(file, snapshotVisuals(source, 100, 100, 0, createSnapshotTables()), {
    selectedOffset: 3,
    targetTimestampMs: 100,
  });
  rerender(added);
  const selected = guest(added);
  expect(
    selected.historyData.resolveSpectrumSnapshotForKey(spec, { withMaxHold: true }).maxHold
      .dbList[2]
  ).toBe(-65);
  expect(selected.frameData.livePanelPeaks.read("fan", fan)).toBeUndefined();
  const polar = selected.historyData.resolveVectorscopeSnapshotForKey(fan, { withMaxHold: true });
  expect(Math.max(...polar.maxHold)).toBeLessThan(0.2);
  const stereo = selected.historyData.resolveStereoMapSnapshotForKey(
    map,
    "position",
    { lowerBound: -1, upperBound: 1 },
    { withHold: true }
  );
  expect(stereo.hold.maximum[0]).toBe(0);
  file.selectedOffset = -1;
  rerender(layout("hold", true, 3));
  check(desktop());
  expect(desktop().livePanelPeaks.read("added", spec).tracker).toBe(tracker);
  const missing = layout("hold", false, 0, "lr");
  const other = missing.derived.spectrumRequests[0].key;
  expect(other).not.toBe(spec);
  rerender(missing);
  expect(desktop().liveSpectrumHolds.read("spec", other, "hold").primary).toBeNull();
  expect(desktop().livePanelPeaks.read("spec", other).tracker).toBeUndefined();
  expect(guest(missing).frameData.displayAudio.spectrumResultsByKey[other]).toBeUndefined();
  rerender(enabled);
  check(desktop());
  unmount();
});

it.each(["local", "browser", "independent"])(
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
      const project = createDisplayData();
      function viewer() {
        const { data } =
          mode === "independent"
            ? project(displayReaderInputs(reader.read(), settings))
            : result.current;
        if (mode === "independent") {
          const expected = result.current.data;
          expect(data.metricsData).toEqual(expected.metricsData);
          expect(data.panelChromeData).toEqual(expected.panelChromeData);
          expect(data.historyData.readOnly).toBe(true);
          expect(data.historyData.captureCurrentSnapshot).toBeUndefined();
          const extent = { width: 800, height: 480, dividerPx: 4 };
          const input = { data, workspace, extent, interfaceSize: undefined };
          const prepared = prepareDisplay(input, null, null, null);
          const next = project(displayReaderInputs(reader.read(), settings)).data;
          if (!reader.read().snapshot) {
            expect(prepareDisplay({ ...input, data: next }, prepared, null, null)).toBe(prepared);
          }
          const packet = (input, setup) => {
            const { frame, history } = projectView(setup, input);
            return encodePacket({
              config: setup.config,
              frame,
              ...historyPage(history, new Map()).packet,
            });
          };
          // Both projections must sample meter decay and the guest clock at the same instant.
          const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now());
          try {
            expect(decodePacket(packet(data, prepared))).toEqual(
              decodePacket(packet(expected, projectConfig(state, expected, {})))
            );
          } finally {
            clock.mockRestore();
          }
        }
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

it("shares only the visible rolling Live rows with History Off, including inactive tabs", () => {
  const tabs = ["loudness", "waveform", "spectrogram"];
  const workspace = {
    tree: { type: "leaf", tabs, activeTab: tabs[0] },
    panelOrder: tabs,
    panelsById: Object.fromEntries(tabs.map((id) => [id, { id, moduleId: id }])),
    panelControlsById: {},
    axisViewports: { time: { windowSec: 5, offsetSec: 0 } },
  };
  const settings = { workspace, historyRetentionSec: 0, running: true };
  const display = resolveDisplayConfig(settings, { channels: 2 });
  const key = display.derived.spectrumRequests[0].key;
  const intake = new FrameIntake({ live: true });
  intake.resizeLiveHistory(0, 0);
  const push = (i) => {
    const { frame } = observation(i);
    intake.pushFrame(
      /** @type {import("../ipc/types.js").AudioFramePayload} */ ({
        ...frame,
        waveformBlocks: [
          { startMs: (i - 1) * 100, blockMs: 100, channels: 1, pairs: Float32Array.of(-0.5, 0.5) },
        ],
        visualHistTick: {
          timestampMs: i * 100,
          spectrumByKey: { [key]: { bandCentersHz: [1000], smoothDb: [-32], smoothDbB: [] } },
        },
      }),
      0,
      48000,
      false,
      0
    );
  };
  for (let i = 1; i <= 601; i++) push(i);
  const view = {
    display,
    intake,
    boundary: { measurementId: 1 },
    displayAudio: observation(601).frame,
  };
  const { result, rerender, unmount } = renderHook(() =>
    useDisplayData(displayReaderInputs(view, settings))
  );
  const state = displayLayout(workspace, { width: 800, height: 480, dividerPx: 4 });
  const setup = projectConfig(state, result.current.data, {});
  const receive = createViewReceiver();
  let cursor;
  function publish() {
    const { frame, history } = projectView(setup, result.current.data);
    const { next, packet } = historyPage(history, cursor ?? new Map());
    const config = cursor ? undefined : setup.config;
    cursor = next;
    return receive(decodePacket(encodePacket({ generation: 1, config, frame, ...packet })))
      .historyData;
  }
  try {
    const first = publish();
    expect(first.historyOff).toBe(true);
    expect(first.selectSnapshot).toBeUndefined();
    expect(first.histSourceList.length).toBe(600);
    expect(first.histSourceList.rowAt(549).m).toBeUndefined();
    expect(first.histSourceList.rowAt(550)).toMatchObject({ timestampMs: 55200, m: -20 });
    const blocks = first.getWaveformView("waveform").waveformBlocks;
    expect(blocks.queryRange(55000, 55100)).toBeNull();
    expect(blocks.queryRange(55100, 55200)).toEqual({ mins: [-0.5], maxes: [0.5] });
    expect(first.getSpectrogramSnapsForKey(key).rowAt(0).dbList).toEqual([-32]);
    push(602);
    rerender();
    const next = publish();
    expect(next.histSourceList.rowAt(549).m).toBeUndefined();
    expect(next.histSourceList.rowAt(599).timestampMs).toBe(60200);
    expect(intake.getLoudnessHistory().length).toBe(0);
    expect(intake.snapshotPlaybackHistory()).toBeNull();
    intake.reset();
    rerender();
    expect(publish().histSourceList.length).toBe(0);
  } finally {
    unmount();
  }
});

it.each([true, false])("keeps workspace axes on Web when Dock hides labels=%s", (hideDockAxes) => {
  const workspace = {
    tree: { type: "leaf", tabs: ["stats"], activeTab: "stats" },
    panelOrder: ["stats"],
    panelsById: { stats: { id: "stats", moduleId: "stats" } },
    panelControlsById: {},
  };
  const settings = { workspace, historyRetentionSec: 60 };
  const display = resolveDisplayConfig(settings, { channels: 2 });
  const view = {
    display,
    intake: new FrameIntake({ live: true }),
    boundary: { measurementId: 1 },
    displayAudio: observation(1).frame,
  };
  const { result } = renderHook(() =>
    useDisplayData({
      ...displayReaderInputs(view, settings),
      docked: true,
      panelPresentation: {
        workspace: { hidePanelHeaders: true, hideAxesAndLabels: !hideDockAxes },
        dock: { hideAxesAndLabels: hideDockAxes },
      },
    })
  );
  const { data } = result.current;
  expect(data.panelChromeData.hideAxesAndLabels).toBe(hideDockAxes);
  const state = displayLayout(workspace, { width: 800, height: 480, dividerPx: 4 });
  const { config } = projectConfig(state, data, {});
  expect(config.panelChromeData).toMatchObject({
    docked: false,
    hidePanelHeaders: true,
    hideAxesAndLabels: !hideDockAxes,
  });
});
