/** @vitest-environment jsdom */
import { render, renderHook, cleanup, fireEvent } from "@testing-library/react";
import { WebWorkspace } from "./WebWorkspace.jsx";
import * as bars from "../components/ShellBars.jsx";
import * as fileRow from "../components/FileSummaryRow.jsx";
import { createElement } from "react";
import { HistoryDataProvider } from "../workspace/AudioDataContext.jsx";
import { usePanelHistoryData } from "../hooks/usePanelHistoryData.js";
import { createPeakEnvelope } from "../lib/levelMeterPeak.js";
import { SpectrumHistorySlab } from "../lib/SpectrumHistorySlab.js";
import { LoudnessHistorySlab } from "../lib/LoudnessHistorySlab.js";
import { historyStartSequence } from "../lib/historyRow.js";
import { BUILTIN_THEMES_V2 } from "../theme/builtinThemesV2.js";
import { compileTheme } from "../theme/compileTheme.js";
import { expect, it, vi, afterEach } from "vitest";
import { displayLayout } from "../workspace/displayLayout.js";
import { DisplayWorkspace } from "../workspace/DisplayWorkspace.jsx";
import { buildHistoryPath, historyRowFraction, panelHistoryWindow } from "../math/historyMath.js";
import { projectConfig, projectView } from "./projectView.js";
import { historyPage } from "./visibleHistory.js";
import { createViewReceiver } from "./receiveView.js";
import { encodePacket, decodePacket } from "./wire.js";
import { createPublisher } from "./publisher.js";
import { startDisplayPublisher } from "../ipc/webDisplayHost.js";

function fixture(modules = ["loudness"], length = 1000) {
  const tabs = modules.map((_, i) => "tab" + i);
  const workspace = {
    tree: { type: "leaf", tabs, activeTab: tabs[0] },
    panelOrder: tabs,
    panelsById: Object.fromEntries(tabs.map((id, i) => [id, { id, moduleId: modules[i] }])),
    panelControlsById: Object.fromEntries(
      tabs.map((id, i) => [
        id,
        { historyWindowSec: 10, historyOffsetSec: i * 40, linkTimeViewport: false },
      ])
    ),
    secrets: "private",
  };
  const state = displayLayout(workspace, { width: 800, height: 600, dividerPx: 4 });
  const rows = Array.from({ length }, (_, i) => ({
    timestampMs: 100 * i,
    m: i,
    st: -Infinity,
    raw: "private",
  }));
  const data = {
    footer: { sourceLabel: "private input", activePresetName: "private preset" },
    summary: { fileName: "private.wav", metadata: "private track" },
    transport: { state: { actionKind: "startLive" }, canClear: true },
    remote: { request: "private control" },
    panelChromeData: { vectorscopePairOptions: ["private"], spectrumViewLegend: "private" },
    metricsData: {},
    profile: { name: "private", rules: [], referenceLufs: -23 },
    frameData: {
      measurementResetEpoch: 1,
      peakLabelContext: { source: "private" },
      channelCount: 2,
      spectrumChannelOptions: [],
      displayAudio: {
        integrated: -21,
        deviceId: "private",
        spectrumResultsByKey: { closed: "private" },
      },
    },
    historyData: {
      histSourceList: rows,
      selectedOffset: -1,
      sourceMode: "live",
      historyMaxWindowSec: 600,
      running: true,
    },
  };
  const setup = projectConfig(state, data, {});
  return { data, state, rows, setup };
}
function publish({ data, setup }, cursor, generation = 1, backfill = true) {
  const { frame, history } = projectView(setup, data);
  const page = historyPage(history, cursor ?? new Map(), backfill);
  const text = encodePacket({
    generation,
    config: cursor ? undefined : setup.config,
    frame,
    ...page.packet,
  });
  expect(text).not.toContain("private");
  return { ...page, wire: decodePacket(text) };
}
it("shows released File history and preparation without exposing the restore action", () => {
  const f = fixture(["stats"]);
  f.data.historyData.sourceMode = "file";
  const receive = createViewReceiver();
  const display = () => createElement(DisplayWorkspace, receive(publish(f).wire));
  try {
    f.data.fileHistoryStatus = "released";
    const viewer = render(display());
    expect(viewer.getByRole("status").textContent).toContain("released");
    expect(viewer.queryByRole("button")).toBeNull();
    f.data.fileHistoryStatus = "preparing";
    viewer.rerender(display());
    expect(viewer.getByRole("status").textContent).toContain("Preparing");
    delete f.data.fileHistoryStatus;
    viewer.rerender(display());
    expect(viewer.getByRole("button", { name: "enlarge panel" })).toBeTruthy();
  } finally {
    cleanup();
  }
});

it("repaints the same peak release across different host and viewer clocks", () => {
  const f = fixture(["levelMeter"]);
  Object.assign(f.state.panelControlsById.tab0, {
    levelMeterMode: "peak",
    levelMeterRelease: "medium",
    levelMeterMaxHold: "decay",
  });
  const envelope = createPeakEnvelope();
  envelope.advance([-3], "medium", "decay", 100);
  envelope.advance([-70], "medium", "decay", 200);
  f.data.frameData.displayAudio.peakDb = [-70];
  f.data.frameData.peakRuntime = { sample: () => envelope.sample(200) };
  const clock = vi.spyOn(performance, "now").mockReturnValue(200);
  try {
    const { wire } = publish(f);
    clock.mockReturnValue(5000);
    const { frameData } = createViewReceiver()(wire);
    for (const elapsed of [0, 200, 1200]) {
      clock.mockReturnValue(5000 + elapsed);
      const [expected] = envelope.sample(200 + elapsed);
      const [actual] = frameData.peakRuntime.sample("tab0");
      expect(actual.bar).toBeCloseTo(expected.bar);
      expect(actual.line).toBeCloseTo(expected.line);
      expect(actual.held).toBe(expected.held);
      expect(actual.until).toBe(expected.until + 4800);
    }
  } finally {
    clock.mockRestore();
  }
});

it("shares custom colors without sending the library name or identifiers", () => {
  const f = fixture();
  const custom = {
    ...structuredClone(BUILTIN_THEMES_V2["plvs-dark"]),
    id: "custom-private",
    name: "private project",
  };
  custom.core.primaryData = "#1188cc";
  custom.palettes.intensity.presetId = "private-palette";
  Object.assign(f.data.frameData, { resolvedThemeId: custom.id });
  f.setup = projectConfig(f.state, f.data, { id: custom.id, custom, interfaceSize: "default" });
  const { appearance, frameData } = createViewReceiver()(publish(f).wire);
  expect(appearance.id).toBe(appearance.custom.id);
  expect(frameData.resolvedThemeId).toBe(appearance.id);
  expect(compileTheme(appearance.custom).roles).toEqual(compileTheme(custom).roles);
  expect(custom.name).toBe("private project");
  expect(custom.palettes.intensity.presetId).toBe("private-palette");
});

it("preserves the earliest Live viewport across a gap without sending hidden rows", () => {
  const f = fixture();
  f.state.panelControlsById.tab0.historyOffsetSec = 99;
  f.setup = projectConfig(f.state, f.data, {});
  for (const row of f.rows.slice(10)) row.timestampMs += 20000;
  const list = createViewReceiver()(publish(f).wire).historyData.histSourceList;
  const windowFor = (rows) =>
    panelHistoryWindow("loudness", rows, null, { windowSec: 10, offsetSec: 99 }, false).viewport;
  expect(list.timestampAt(99)).toBeUndefined();
  expect(windowFor(list).effectiveOffsetSamples).toBe(990);
  expect(windowFor(list)).toEqual(windowFor(f.rows));
});

it.each([-1, 0, 1])("matches the left edge of Live Loudness at a %i ms tail shift", (shift) => {
  const f = fixture(["loudness"], 100);
  f.state.panelControlsById.tab0.historyWindowSec = 5;
  f.rows.at(-1).timestampMs += shift;
  const received = createViewReceiver()(publish(f).wire).historyData.histSourceList;
  // 50 periods of 100 ms. Row 49 is inside only when the final interval is short.
  expect(received.rowAt(48).m).toBeUndefined();
  expect(received.rowAt(49).m).toBe(shift < 0 ? 49 : undefined);
  const path = (rows) => buildHistoryPath(rows, "m", 50, 0, (v) => v, 600, 600, 100);
  expect(path(received)).toBe(path(f.rows));
});

it("keeps Loudness paths for fresh readings but invalidates on clock, scroll, row and source changes", () => {
  const f = fixture();
  const receive = createViewReceiver();
  const first = publish(f);
  const list = receive(first.wire).historyData.histSourceList;
  f.data.frameData.displayAudio.integrated = -9;
  const { wire } = publish(f, first.next);
  const live = receive(wire);
  expect(live.frameData.displayAudio.integrated).toBe(-9);
  expect(live.historyData.histSourceList).toBe(list);
  const timeline = { ...wire.timeline, times: [[0, 51]] };
  const later = receive({ ...wire, timeline }).historyData.histSourceList;
  expect(later.timestampAt(0)).toBe(51);
  expect(list.timestampAt(0)).toBe(0);
  const moved = { ...timeline, scrollBounds: [[100, 45]] };
  const shifted = receive({ ...wire, timeline: moved }).historyData.histSourceList;
  expect(shifted.scrollBounds.get(100)).toBe(45);
  const replaced = receive({
    ...wire,
    timeline: moved,
    pages: [{ ...wire.pages[0], changes: [[999, { m: 77 }]] }],
  }).historyData.histSourceList;
  expect(replaced.rowAt(999).m).toBe(77);
  expect(shifted.rowAt(999).m).toBe(999);
  expect(receive(publish(f, null, 2).wire).historyData.histSourceList.rowAt(999).m).toBe(999);
});

it("sends disjoint visible intervals, no intervening or unrelated data, and only new rows on rollover", () => {
  const f = fixture(["loudness", "loudness"]);
  const receive = createViewReceiver();
  const first = publish(f);
  const view = receive(first.wire);
  expect(first.wire.pages.map((page) => page.changes.map(([, r]) => r.m))).toEqual(
    [900, 500].map((n) => Array.from({ length: 100 }, (_, i) => i + n))
  );
  const list = view.historyData.histSourceList;
  expect(list.rowAt(899).m).toBeUndefined();
  expect(list.rowAt(599).st).toBe(-Infinity);
  f.rows.shift();
  Object.assign(f.rows, { retainedStartSequence: 1 });
  f.rows.push({ ...f.rows[0], m: 1000, timestampMs: 100000 });
  const next = publish(f, first.next);
  expect(next.wire.pages.map((p) => p.changes.length)).toEqual([1, 1]);
  const after = receive(next.wire).historyData.histSourceList;
  expect(after.rowAt(899).m).toBeUndefined();
  expect(after.rowAt(999).m).toBe(1000);
  expect(list.rowAt(900).m).toBe(900);
});
it("prioritizes fresh values during recovery and rejects old pages after Clear", () => {
  const f = fixture();
  f.state.panelControlsById.tab0.historyWindowSec = 60;
  const receive = createViewReceiver();
  let result = publish(f);
  expect(result.more).toBe(true);
  let view = receive(result.wire);
  expect(view.historyData.histSourceList.rowAt(400).m).toBeUndefined();
  let cursor = result.next;
  f.rows.push({ ...f.rows[0], m: 1000, timestampMs: 100000 });
  f.data.frameData.displayAudio.integrated = -10;
  for (let i = 0; i < 5; i++) {
    result = publish(f, cursor);
    view = receive(result.wire);
    expect(view.frameData.displayAudio.integrated).toBe(-10);
    expect(view.historyData.histSourceList.rowAt(1000).m).toBe(1000);
    cursor = result.next;
  }
  expect(result.more).toBe(false);
  expect(view.historyData.histSourceList.rowAt(401).m).toBe(401);
  f.rows.length = 0;
  expect(receive(publish(f, null, 2).wire).historyData.histSourceList.length).toBe(0);
  expect(receive(result.wire)).toBeNull();
});
it("selects only the current spectral window and uses the host's Snapshot, including Hold", () => {
  const f = fixture(["spectrogram", "spectrum"]);
  const slab = {
    length: 2500,
    timestampAt: (i) => i * 40,
    bands: [100],
    rowAt: (i) => ({ timestampMs: i * 40, dbList: [i], raw: "private" }),
  };
  const [spec, curve] = f.setup.panels;
  const h = f.data.historyData;
  h.selectedOffset = 3;
  h.snapshotSpectrumByKey = { [spec.key]: slab };
  h.resolveSpectrumSnapshotForKey = vi.fn(() => ({
    data: { dbList: [-43] },
    maxHold: { dbList: [-7] },
  }));
  curve.controls.spectrumMaxHold = "hold";
  const { wire } = publish(f);
  const view = createViewReceiver()(wire);
  // The 10-second view starts at 89.9 s, including visual frames before the first scalar point.
  expect(wire.pages[0].first).toBe(2248);
  expect(wire.pages[0].last).toBe(2497);
  expect(h.resolveSpectrumSnapshotForKey).toHaveBeenCalledWith(curve.key, { withMaxHold: true });
  expect(
    view.historyData.resolveSpectrumSnapshotForKey(curve.key, { withMaxHold: true }).maxHold.dbList
  ).toEqual([-7]);
  expect(view.historyData.snapshotSpectrumByKey[spec.key].rowAt(0).bands).toEqual([100]);
});
it("delivers the historical fan without Hold alongside a Lissajous panel for the same pair", () => {
  const f = fixture(["vectorscope", "vectorscope"]);
  const [level, path] = f.setup.panels;
  expect(level.key).toBeTruthy();
  expect(path.key).toBe(level.key);
  level.controls.vectorscopeMode = "polarLevel";
  level.controls.vectorscopePolarLevelMaxHold = "off";
  path.controls.vectorscopeMode = "lissajous";
  const h = f.data.historyData;
  h.selectedOffset = 1;
  h.resolveVectorscopeSnapshotForKey = (_key, { withPolarLevel, withMaxHold }) => ({
    correlation: 0.25,
    pairs: [0, 0],
    envelope: withPolarLevel ? new Float64Array(64).fill(0.75) : null,
    maxHold: withMaxHold ? [1] : null,
  });
  const { wire } = publish(f);
  const resolve = createViewReceiver()(wire).historyData.resolveVectorscopeSnapshotForKey;
  const fan = resolve(level.key, { withPolarLevel: true });
  expect(Array.from(fan.envelope)).toEqual(Array(64).fill(0.75));
  expect(fan.correlation).toBe(0.25);
  expect(fan.maxHold).toBeNull();
  expect(resolve(path.key).envelope).toBeNull();
});
it("clips block queries to the waveform viewport", () => {
  const f = fixture(["waveform"]);
  const queryRange = vi.fn((start, end) => (end > start ? { mins: [-1], maxes: [1] } : null));
  f.data.historyData.waveformBlocks = {
    length: 1000,
    firstMs: 0,
    latestMs: 100000,
    period: 100,
    channels: 1,
    queryRange,
  };
  const v = createViewReceiver()(publish(f).wire);
  expect(queryRange.mock.calls[0][0]).toBe(90000);
  expect(queryRange.mock.calls.at(-1)[1]).toBe(100000);
  expect(v.historyData.getWaveformView("tab0").waveformBlocks.queryRange(89900, 90000)).toBeNull();
  expect(
    v.historyData.getWaveformView("tab0").waveformBlocks.queryRange(90100, 90200).maxes
  ).toEqual([1]);
});
afterEach(() => vi.useRealTimers());

it("sends personal label changes and Live receipts without restarting panel history", async () => {
  vi.useFakeTimers();
  const { data, state } = fixture(["stats"]);
  const packets = [];
  const host = startDisplayPublisher(
    async (_, packet) => {
      if (packet) packets.push(decodePacket(packet));
      return [1];
    },
    { revision: "paired" }
  );
  const update = async (ticket, name) => {
    const dashboard = {
      ticket,
      labels: { footer: { sourceLabel: name } },
      transport: data.transport,
    };
    host.update({ data, workspace: state, interfaceSize: "default", extent: null, dashboard });
    await vi.advanceTimersByTimeAsync(10);
  };
  try {
    await update("first", "Input");
    expect(packets[0].config.remote.revision).toBe("paired");
    expect(packets[0].dashboard.labels.footer.sourceLabel).toBe("Input");
    await update("second", "Input");
    expect(packets.at(-1).dashboard.ticket).toBe("second");
    expect(packets.at(-1).dashboard.labels).toBeUndefined();
    await update("second", "Mix");
    expect(packets.at(-1).dashboard.labels.footer.sourceLabel).toBe("Mix");
    expect(packets.at(-1).generation).toBe(packets[0].generation);
    expect(packets.at(-1).config).toBeUndefined();
  } finally {
    host.close();
  }
});

it("shares read-only labels independently of history, restoring only local choices after rejoin", async () => {
  vi.useFakeTimers();
  // Keep the shared components real. A Web-only copy can look correct until Desktop changes.
  const header = vi.spyOn(bars, "ShellHeader");
  const footer = vi.spyOn(bars, "ShellFooter");
  const summary = vi.spyOn(fileRow, "DisplayFileSummary");
  const { data, state } = fixture(["stats", "stats"]);
  const packets = [];
  const guest = startDisplayPublisher(async (_, packet) => {
    if (packet) packets.push(decodePacket(packet));
    return [1];
  });
  const labels = {
    footer: {
      sourceLabel: "Studio Input",
      loudnessProfileName: "Studio Profile",
      activePresetName: "My Layout",
    },
    summary: null,
    autoHideControls: false,
  };
  const transport = {
    sourceLabel: "Live",
    statusLabel: "00:01:10",
    chromeState: "live",
    actionKind: "stopLive",
  };
  const publish = async () => {
    guest.update({
      data: { ...data, webShell: { labels, sourceTransportState: transport } },
      workspace: state,
      interfaceSize: "default",
      extent: null,
    });
    await vi.advanceTimersByTimeAsync(10);
    return packets.at(-1);
  };
  const receive = createViewReceiver();
  const memory = { tabs: new Map() };
  const element = (view) => createElement(WebWorkspace, { view, memory });
  try {
    const first = await publish();
    const view = receive(first);
    const page = render(element(view));
    expect(view.webTransport).toEqual({
      sourceLabel: "Live",
      statusLabel: "00:01:10",
      chromeState: "live",
    });
    expect(header).toHaveBeenCalled();
    expect(footer).toHaveBeenCalled();
    expect(page.getByText("Studio Input")).toBeTruthy();
    expect(page.getByText("00:01:10")).toBeTruthy();
    expect(page.queryByRole("button", { name: /stop|clear|start/i })).toBeNull();
    fireEvent.click(page.getAllByRole("tab")[1]);
    fireEvent.click(page.getByLabelText("enlarge panel"));
    transport.statusLabel = "00:01:11";
    const tick = await publish();
    expect(tick.config).toBeUndefined();
    expect(tick.sections.webLabels).toBeUndefined();
    const updated = receive(tick);
    expect(updated.webLabels.footer).toEqual(labels.footer);
    page.unmount();
    // Desktop reorders the group while the browser is disconnected.
    const reordered = {
      ...updated,
      state: {
        ...updated.state,
        tree: { ...updated.state.tree, tabs: ["tab1", "tab0"] },
      },
    };
    const restored = render(element(reordered));
    expect(restored.getByText("00:01:11")).toBeTruthy();
    expect(restored.getByLabelText("restore layout")).toBeTruthy();
    expect(restored.getAllByRole("tab")[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.click(restored.getByLabelText("restore layout"));
    expect(restored.getAllByRole("tab")[0].getAttribute("aria-selected")).toBe("true");
    restored.unmount();
    const rejoined = render(element(updated));
    expect(rejoined.getAllByRole("tab")[1].getAttribute("aria-selected")).toBe("true");
    labels.footer.activePresetName = "Renamed";
    const renamed = await publish();
    expect(renamed.config).toBeUndefined();
    expect(receive(renamed).webLabels.footer.activePresetName).toBe("Renamed");
    data.historyData.sourceMode = "file";
    transport.sourceLabel = "File";
    labels.footer.sourceLabel = "";
    labels.summary = { fileName: "Mix.wav", metadata: "Stereo", warnings: [], metrics: [] };
    rejoined.rerender(element(receive(await publish())));
    expect(summary).toHaveBeenCalled();
    expect(rejoined.getByLabelText("File Summary").textContent).toContain("Mix.wav");
    expect(rejoined.queryByText("Studio Input")).toBeNull();
    expect(JSON.stringify(packets)).not.toMatch(/private|stopLive|actionKind|canClear/);
  } finally {
    vi.restoreAllMocks();
    cleanup();
    guest.close();
    vi.useRealTimers();
  }
});

it("keeps personal shell data and requests out of guest baselines and updates", async () => {
  vi.useFakeTimers();
  const { data, state } = fixture(["stats"]);
  data.historyData.sourceMode = "file";
  const packets = [];
  const guest = startDisplayPublisher(async (_, packet) => {
    if (packet) packets.push(decodePacket(packet));
    return [1];
  });
  try {
    guest.update({
      data,
      workspace: state,
      interfaceSize: "default",
      extent: null,
      dashboard: { labels: data.footer, transport: data.transport },
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(packets[0].config.state.panelOrder).toEqual(["tab0"]);
    data.frameData.displayAudio.integrated = -18;
    guest.update();
    await vi.advanceTimersByTimeAsync(10);
    expect(packets.at(-1).config).toBeUndefined();
    expect(packets.at(-1).frame.audio.integrated).toBe(-18);
    expect(JSON.stringify(packets)).not.toMatch(
      /private|startLive|canClear|actionKind|"remote"|"footer"|"summary"/
    );
  } finally {
    guest.close();
  }
});
it("initializes late arrivals separately, publishes silent Hold clears, stops work after disconnect", async () => {
  vi.useFakeTimers();
  const f = fixture(["levelMeter"]);
  let levels = [{ bar: -20, line: -6, until: Infinity }];
  f.data.frameData.peakRuntime = { sample: () => levels };
  let ids = [1];
  const packets = [];
  const send = vi.fn(async (to, text) => {
    if (text) packets.push([to, decodePacket(text)]);
    return ids;
  });
  const publisher = createPublisher(send, () => f.setup);
  publisher.update(f);
  await vi.advanceTimersByTimeAsync(5);
  expect(packets[0][1].frame.meters.tab0[0].line).toBe(-6);
  ids = [1, 2];
  levels = [];
  publisher.update();
  await vi.advanceTimersByTimeAsync(5);
  expect(packets.at(-2)[1].config).toBeUndefined();
  expect(packets.at(-1)[0]).toEqual([2]);
  expect(packets.at(-1)[1].config).toBeTruthy();
  expect(packets.at(-1)[1].frame.meters.tab0).toEqual([]);
  ids = [];
  await vi.advanceTimersByTimeAsync(410);
  const count = packets.length;
  await vi.advanceTimersByTimeAsync(1000);
  expect(packets.length).toBe(count);
  publisher.close();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([8, 11])("keeps accepted Spectrogram columns across repeated %i-column jumps", (jump) => {
  const f = fixture(["spectrogram"], 13);
  const receive = createViewReceiver();
  const slab = {
    length: 31,
    bands: Array.from({ length: 958 }, (_, i) => i + 20),
    timestampAt: (i) => i * 40,
    rowAt: (i) => ({ timestampMs: i * 40, dbList: [-i] }),
  };
  f.data.historyData.getSpectrogramSnapsForKey = () => slab;
  let cursor;
  function advance(last, backfill = true) {
    slab.length = last + 1;
    while (f.rows.length * 100 <= last * 40)
      f.rows.push({ ...f.rows[0], timestampMs: f.rows.length * 100 });
    const page = publish(f, cursor, 1, backfill);
    cursor = page.next;
    const { changes } = page.wire.pages[0];
    expect(changes.length).toBeLessThanOrEqual(8);
    const history = receive(page.wire).historyData.getSpectrogramSnapsForKey(f.setup.panels[0].key);
    const times = Array.from({ length: history.length }, (_, i) => history.timestampAt(i));
    return { history, times, changes, more: page.more };
  }
  for (let i = 0; i < 3; i++) advance(30);
  expect(advance(30).more).toBe(false);
  let last = 30;
  const expected = Array.from({ length: 31 }, (_, i) => i * 40);
  for (let i = 0; i < 3; i++) {
    last += jump;
    const page = advance(last);
    for (let j = last - 7; j <= last; j++) expected.push(j * 40);
    expect(page.times).toEqual(expected);
    expect(page.more).toBe(jump > 8);
  }
  const held = advance(last, false);
  expect(held.changes).toEqual([]);
  expect(advance(last, false).history).toBe(held.history);
  const filled = advance(last);
  if (jump > 8) {
    expect(filled.history.version).toBeGreaterThan(held.history.version);
    expect(held.history.length).toBe(expected.length);
  }
  const caughtUp = advance(last);
  expect(caughtUp.more).toBe(false);
  expect(caughtUp.times).toEqual(Array.from({ length: last + 1 }, (_, i) => i * 40));
});

it("invalidates a shared Spectrogram on trim, replacement and reset without changing earlier views", () => {
  const f = fixture(["spectrogram", "spectrogram"], 10);
  const receive = createViewReceiver();
  const key = f.setup.panels[0].key;
  const page = (id, first, changes, reset = false) => ({
    kind: "spectrum",
    trackId: id,
    id,
    key,
    first,
    last: id === "a" ? 128 : 129,
    reset,
    bands: reset ? [100] : undefined,
    changes: changes.map(([i, db]) => [i, { timestampMs: i * 40, dbList: [db] }]),
  });
  let packet = publish(f).wire;
  function read(a, b) {
    const view = receive({ ...packet, pages: [a, b] });
    packet = { ...packet, config: undefined };
    return view.historyData.getSpectrogramSnapsForKey(key);
  }
  const initial = read(
    page(
      "a",
      127,
      [
        [127, 1],
        [128, 2],
      ],
      true
    ),
    page(
      "b",
      128,
      [
        [128, 2],
        [129, 3],
      ],
      true
    )
  );
  const a = page("a", 127, []);
  const b = page("b", 128, []);
  expect(read(a, b)).toBe(initial);
  const changed = read(a, page("b", 128, [[129, 4]]));
  expect(initial.liveColorSource).toBeDefined();
  expect(changed.liveColorSource).toBe(initial.liveColorSource);
  expect(changed.rowAt(0).dbList).toBe(initial.rowAt(0).dbList);
  expect(changed.rowAt(2).dbList).not.toBe(initial.rowAt(2).dbList);
  expect(changed.rowAt(2).dbList).toEqual([4]);
  expect(initial.rowAt(2).dbList).toEqual([3]);
  const trimmed = read(page("a", 128, []), b);
  expect(trimmed.length).toBe(2);
  expect(changed.rowAt(0).dbList).toEqual([1]);
  const reset = read(page("a", 128, [[128, 7]], true), b);
  expect(reset.rowAt(0).dbList).toEqual([7]);
  expect(trimmed.rowAt(0).dbList).toEqual([2]);

  function baseline(sourceMode, selectedOffset) {
    Object.assign(f.data.historyData, { sourceMode, selectedOffset });
    packet = publish(f).wire;
    return read(page("a", 128, [[128, 8]], true), b);
  }
  expect(baseline("live", -1).liveColorSource).not.toBe(initial.liveColorSource);
  expect(baseline("live", 0).liveColorSource).toBeUndefined();
  expect(baseline("file", -1).liveColorSource).toBeUndefined();
});

it("drops expired Spectrogram gaps and retries cold rows within the remaining page budget", () => {
  const source = { columns: { pending: new Set([12]) } };
  const bands = Array(958).fill(1);
  const read = (n) => (source.columns.pending.has(n) ? undefined : { timestampMs: n * 40 });
  function page(first, last, previous = new Map()) {
    const track = { id: 1, kind: "spectrum", source, first, last, read, bands };
    const result = historyPage({ timeline: {}, tracks: [track] }, previous);
    return { ...result, sent: result.packet.pages[0].changes.map(([n]) => n) };
  }
  const initial = page(0, 7);
  const jump = page(1, 19, initial.next);
  expect(jump.sent).toEqual([13, 14, 15, 16, 17, 18, 19]);
  source.columns.pending.clear();
  const full = page(9, 27, jump.next);
  expect(full.sent).toEqual([20, 21, 22, 23, 24, 25, 26, 27]);
  expect(full.more).toBe(true);
  const caughtUp = page(11, 28, full.next);
  expect(caughtUp.sent).toEqual([11, 12, 28]);
  expect(caughtUp.more).toBe(false);
});

it("revisits cold spectrum columns and excludes the previous archive when switching to Off", () => {
  const f = fixture(["spectrogram"]);
  const h = f.data.historyData;
  const columns = { pending: new Map([[99800, 99800]]) };
  const slab = {
    columns,
    length: 1,
    timestampAt: () => 99800,
    bands: [100],
    rowAt: () => (columns.pending.size ? undefined : { timestampMs: 99800, dbList: [-40] }),
  };
  h.getSpectrogramSnapsForKey = () => slab;
  const receive = createViewReceiver();
  const first = publish(f);
  expect(first.more).toBe(true);
  expect(receive(first.wire).frameData.displayAudio.integrated).toBe(-21);
  columns.pending.clear();
  const deferred = historyPage(projectView(f.setup, f.data).history, first.next, false);
  expect(deferred.more).toBe(true);
  expect(deferred.packet.pages[0].changes).toEqual([]);
  const second = publish(f, deferred.next);
  expect(second.more).toBe(false);
  expect(
    receive(second.wire).historyData.getSpectrogramSnapsForKey(f.setup.panels[0].key).rowAt(0)
      .dbList
  ).toEqual([-40]);
  h.historyOff = true;
  expect(publish(f, second.next).wire.pages).toHaveLength(0);
});

it("sends only the selected spatial bands and preserves silence in large analysis vectors", () => {
  const f = fixture(["spatial-scope"]);
  f.setup.panels[0].controls.spatialScopeFrequencyBands = true;
  f.data.frameData.displayAudio.rmsDb = [-20, -30];
  f.data.historyData.visualTimestampMs = 100;
  f.data.historyData.visualWaveformHist = [
    { timestampMs: 100, spatialBands: Array(60).fill(4) },
    { timestampMs: 200, spatialBands: Array(60).fill(8) },
  ];
  const receive = createViewReceiver();
  const first = publish(f);
  expect(receive(first.wire).historyData.visualWaveformHist).toEqual([
    { timestampMs: 100, spatialBands: Array(60).fill(4) },
  ]);
  f.data.historyData.visualWaveformHist = [];
  const ready = receive(publish(f, first.next).wire);
  expect(ready.historyData.visualWaveformHist).toBeNull();
  expect(ready.frameData.displayAudio.rmsDb).toEqual([-20, -30]);
  const values = new Float32Array(2100).fill(-12.25);
  values[5] = -Infinity;
  values[2050] = 3.75;
  expect(decodePacket(encodePacket(values.subarray(2, 2092)))).toEqual(
    Array.from(values.subarray(2, 2092))
  );
});

it("reuses an unchanged Hold, detects an in-place reset and starts a new baseline on Clear", async () => {
  vi.useFakeTimers();
  const f = fixture(["spectrum"]);
  const primary = new Float32Array(100).fill(-12);
  f.data.frameData.liveSpectrumHolds = { read: () => ({ primary }) };
  const receive = createViewReceiver();
  const packets = [];
  const send = async (_ids, body) => {
    if (body) packets.push(decodePacket(body));
    return [7];
  };
  const publisher = createPublisher(send, () => f.setup);
  async function next() {
    publisher.update(f);
    await vi.advanceTimersByTimeAsync(6);
    return receive(packets.at(-1));
  }
  expect((await next()).frameData.liveSpectrumHolds.read("tab0").primary[0]).toBe(-12);
  expect((await next()).frameData.liveSpectrumHolds.read("tab0").primary[0]).toBe(-12);
  expect(packets.at(-1).sections.holds).toBeUndefined();
  primary.fill(-Infinity);
  expect((await next()).frameData.liveSpectrumHolds.read("tab0").primary[0]).toBe(-Infinity);
  f.data.frameData.measurementResetEpoch++;
  await next();
  expect(packets.at(-1).config).toBeTruthy();
  expect(packets.at(-1).sections.holds).toBeDefined();
  publisher.close();
});

it("keeps per-panel waveform resolution and transmits only visible overlay metrics", () => {
  const f = fixture(["waveform", "waveform"]);
  const h = f.data.historyData;
  Object.assign(f.setup.panels[0].controls, { historyWindowSec: 100, historyOffsetSec: 0 });
  Object.assign(f.setup.panels[1].controls, {
    historyWindowSec: 10,
    historyOffsetSec: 0,
    waveformCentroid: true,
  });
  h.waveformBlocks = {
    length: 100000,
    firstMs: 0,
    latestMs: 100000,
    period: 1,
    channels: 1,
    queryRange: (a, b) => ({ mins: [0], maxes: [a <= 99992 && b > 99992 ? 1 : 0] }),
  };
  h.visualWaveformHist = {
    length: 1000,
    timestampAt: (i) => i * 100,
    rowAt: (i) => ({
      timestampMs: i * 100,
      dominantFrequencyHz: [1000],
      spectralCentroidHz: [1200],
      tonality: [0.9],
      unrelated: "private",
    }),
  };
  const receive = createViewReceiver();
  const first = publish(f);
  const view = receive(first.wire);
  const fine = view.historyData.getWaveformView("tab1");
  expect(fine.waveformBlocks.queryRange(99991, 99993).maxes).toEqual([1]);
  expect(fine.waveformBlocks.queryRange(99996, 99998).maxes).toEqual([0]);
  expect(fine.visualWaveformHist.length).toBe(100);
  const next = publish(f, first.next);
  const repeated = receive(next.wire).historyData.getWaveformView("tab1");
  expect(repeated.visualWaveformHist).toBe(fine.visualWaveformHist);
  const changed = publish(f, next.next);
  changed.wire.pages.find((p) => p.kind === "overlay" && p.id === "tab1").changes = [
    [900, { timestampMs: 90000, spectralCentroidHz: [2400] }],
  ];
  const overlay = receive(changed.wire).historyData.getWaveformView("tab1").visualWaveformHist;
  expect(overlay.version).toBeGreaterThan(fine.visualWaveformHist.version);
  expect(overlay.rowAt(0).spectralCentroidHz).toEqual([2400]);
  expect(fine.visualWaveformHist.rowAt(0)).toEqual({
    timestampMs: 90000,
    dominantFrequencyHz: [1000],
    spectralCentroidHz: [1200],
    tonality: [0.9],
  });
});
it("keeps Spectrogram markers at measurement time across a gap and rollover", () => {
  const f = fixture(["spectrogram"]);
  for (const row of f.rows.slice(950)) row.timestampMs += 300;
  const position = (rows, index) => historyRowFraction(rows, index, 999, 100, 100);
  f.data.historyData.frequencyMarkerIndex = {
    query: (from, to) =>
      [899, 905]
        .map((i) => ({
          logicalIndex: i - historyStartSequence(f.rows),
          marker: { from: i === 899 ? "private" : "L", to: "C" },
        }))
        .filter(({ logicalIndex }) => logicalIndex >= from && logicalIndex <= to),
  };
  const receive = createViewReceiver();
  const first = publish(f);
  const view = receive(first.wire);
  expect(view.historyData.frequencyMarkerIndex.query(0, 999)).toEqual([
    { logicalIndex: 905, marker: { from: "L", to: "C" } },
  ]);
  expect(position(view.historyData.histSourceList, 905)).toBeCloseTo(position(f.rows, 905), 9);
  expect(view.historyData.histSourceList.timestampAt(906)).toBeUndefined();
  const repair = publish(f, first.next);
  repair.wire.pages.find((p) => p.kind === "markers").changes = [
    [906, { from: "C", to: "R", timestampMs: 90600 }],
  ];
  const repaired = receive(repair.wire).historyData;
  expect(repaired.histSourceList.timestampAt(906)).toBe(90600);
  expect(repaired.frequencyMarkerIndex.query(906, 906)).toEqual([
    { logicalIndex: 906, marker: { from: "C", to: "R" } },
  ]);
  expect(view.historyData.histSourceList.timestampAt(906)).toBeUndefined();
  f.rows.shift();
  f.rows.push({ ...f.rows.at(-1), timestampMs: 100300 });
  Object.assign(f.rows, { retainedStartSequence: 1 });
  const next = receive(publish(f, first.next).wire);
  expect(next.historyData.frequencyMarkerIndex.query(0, 999)[0].logicalIndex).toBe(904);
  expect(position(next.historyData.histSourceList, 904)).toBeCloseTo(position(f.rows, 904), 9);
});

it("fits a Web Display's Loudness grid to its own labels after receiving the Profile", () => {
  const f = fixture();
  Object.assign(f.state.panelControlsById.tab0, {
    loudnessYMinDb: -36,
    loudnessYMaxDb: -6,
    loudnessGrid: true,
    loudnessHistoryVisibleLayerIds: ["ref"],
  });
  f.data.historyData.referenceLufs = f.data.profile.referenceLufs;
  const receive = createViewReceiver();
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 150));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  );
  try {
    const display = () => createElement(DisplayWorkspace, receive(publish(f).wire));
    const viewer = render(display());
    const grid = () => viewer.container.querySelectorAll("[data-loudness-grid] line");
    expect(viewer.getByText("-23").getAttribute("aria-hidden")).toBeNull();
    expect(viewer.getByText("-24").getAttribute("aria-hidden")).toBe("true");
    expect(grid()).toHaveLength(1);
    f.state.panelControlsById.tab0.loudnessHistoryVisibleLayerIds = ["momentary"];
    viewer.rerender(display());
    expect(viewer.queryByText("-23")).toBeNull();
    expect(viewer.getByText("-24").getAttribute("aria-hidden")).toBeNull();
    expect(grid()).toHaveLength(2);
  } finally {
    cleanup();
    rect.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("places a File cursor between visible timestamps without searching gaps in the guest timeline", () => {
  const f = fixture(["loudness"]);
  Object.assign(f.data.historyData, {
    sourceMode: "file",
    selectedMediaTimestampMs: 95025,
    selectedOffset: 4.875,
    running: false,
    historyWindowSec: 10,
  });
  const guest = createViewReceiver()(publish(f).wire).historyData;
  expect(guest.histSourceList.timestampAt(500)).toBeUndefined();
  const panel = (value) =>
    renderHook(() => usePanelHistoryData("loudness"), {
      wrapper: ({ children }) => createElement(HistoryDataProvider, { value }, children),
    }).result.current;
  const desktop = panel(f.data.historyData);
  const viewer = panel(guest);
  expect(desktop.showSelLine).toBe(true);
  expect(viewer.selLineX).toBeCloseTo(desktop.selLineX);
  expect(viewer.showSelLine).toBe(true);
  cleanup();
});

it("continues each viewer's own recovery until both have caught up", async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.state.panelControlsById.tab0.historyWindowSec = 60;
  f.setup = projectConfig(f.state, f.data, {});
  let ids = [1];
  const guests = [null, createViewReceiver(), createViewReceiver()];
  const views = [];
  const publisher = createPublisher(
    async (to, text) => {
      for (const id of to) views[id] = guests[id](decodePacket(text));
      return ids;
    },
    () => f.setup
  );
  publisher.update(f);
  await vi.advanceTimersByTimeAsync(5);
  ids = [1, 2];
  await vi.advanceTimersByTimeAsync(30);
  const row = (id, i) => views[id].historyData.histSourceList.rowAt(i).m;
  expect(row(1, 800)).toBe(800);
  expect(row(2, 800)).toBeUndefined();
  f.rows.push({ ...f.rows[0], m: 1000, timestampMs: 100000 });
  publisher.update(f);
  await vi.advanceTimersByTimeAsync(150);
  for (const id of ids) {
    expect(row(id, 401)).toBe(401);
    expect(row(id, 1000)).toBe(1000);
    expect(row(id, 400)).toBeUndefined();
  }
  publisher.close();
});

it("keeps Live current for all viewers while slow history reads take turns, then drops old work on File", async () => {
  vi.useFakeTimers();
  const f = fixture(["loudness"], 2000);
  f.state.panelControlsById.tab0.historyWindowSec = 120;
  f.setup = projectConfig(f.state, f.data, {});
  let elapsed = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => elapsed);
  for (const [i, row] of f.rows.entries())
    Object.defineProperty(row, "m", {
      get() {
        elapsed += 0.1;
        return i;
      },
    });
  const receivers = [null, createViewReceiver(), createViewReceiver()];
  let audience = [1];
  const views = [];
  const publisher = createPublisher(
    async (ids, packet) => {
      for (const id of ids) views[id] = receivers[id](decodePacket(packet));
      return audience;
    },
    () => f.setup
  );
  const step = async () => {
    publisher.update(f);
    await vi.advanceTimersByTimeAsync(2);
  };
  try {
    await step();
    audience = [1, 2];
    await step();
    const oldest = (id) =>
      f.rows.findIndex((_, i) => views[id].historyData.histSourceList.rowAt(i).m != null);
    const initial = audience.map(oldest);
    expect(initial[0]).toBeLessThan(initial[1]);
    let previous = initial;
    for (let i = 2000; i < 2002; i++) {
      f.rows.push({ timestampMs: i * 100, m: i, st: -23, raw: "private" });
      f.data.frameData.displayAudio.integrated = -i;
      await step();
      for (const id of audience) {
        expect(views[id].historyData.histSourceList.rowAt(i).m).toBe(i);
        expect(views[id].frameData.displayAudio.integrated).toBe(-i);
      }
      const next = audience.map(oldest);
      expect(next.filter((n, j) => n < previous[j])).toHaveLength(1);
      previous = next;
    }
    expect(previous.every((n, j) => n < initial[j])).toBe(true);
    Object.assign(f.data.historyData, {
      histSourceList: [{ timestampMs: 43, m: -9, st: -23 }],
      sourceMode: "file",
      running: false,
    });
    await step();
    await vi.advanceTimersByTimeAsync(100);
    for (const id of audience) {
      expect(views[id].historyData.histSourceList.length).toBe(1);
      expect(views[id].historyData.histSourceList.rowAt(0).m).toBe(-9);
    }
  } finally {
    publisher.close();
    clock.mockRestore();
  }
});

it("keeps a late viewer's history aligned when Live rolls over during delivery", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const live = new LoudnessHistorySlab(f.rows.length);
  for (const row of f.rows) live.push(row);
  const data = { ...f.data, historyData: { ...f.data.historyData, histSourceList: live } };
  const guests = new Map([[1, createViewReceiver()]]);
  const views = new Map();
  let lateViewerAnnounced = false;
  const publisher = createPublisher(
    async (ids, text) => {
      for (const id of ids) {
        views.set(id, guests.get(id)(decodePacket(text)).historyData.histSourceList);
      }
      if (lateViewerAnnounced && live.retainedStartSequence === 0) {
        // A new tick expires row zero while the first IPC call is in flight.
        await Promise.resolve();
        live.push({ timestampMs: 100000, m: 1000 });
      }
      lateViewerAnnounced = guests.has(2);
      return [...guests.keys()];
    },
    () => f.setup
  );
  try {
    publisher.update({ data });
    await vi.advanceTimersByTimeAsync(5);
    guests.set(2, createViewReceiver());
    publisher.update();
    await vi.advanceTimersByTimeAsync(5);
    expect(live.retainedStartSequence).toBe(1);
    for (const id of guests.keys()) {
      expect(views.get(id).rowAt(999)).toMatchObject({ timestampMs: 99900, m: 999 });
    }
    publisher.update({ data });
    await vi.advanceTimersByTimeAsync(5);
    for (const id of guests.keys()) {
      const history = views.get(id);
      expect(history.rowAt(899).m).toBeUndefined();
      expect(history.rowAt(900)).toMatchObject({ timestampMs: 90100, m: 901 });
      expect(history.rowAt(998)).toMatchObject({ timestampMs: 99900, m: 999 });
      expect(history.rowAt(999)).toMatchObject({ timestampMs: 100000, m: 1000 });
    }
  } finally {
    publisher.close();
  }
});

it.each([["polarLevel"], ["polarSample"]])(
  "omits an unused Lissajous path for %s but keeps it for a shared tab in either order",
  (mode) => {
    const f = fixture(["vectorscope", "vectorscope"]);
    const [polar, line] = f.setup.panels;
    polar.controls.vectorscopeMode = mode;
    line.controls.vectorscopeMode = mode;
    const result = { path: "M 0 0 L 2 4", pairX: 0, pairY: 1, correlation: 0.25 };
    Object.assign(f.data.frameData.displayAudio, {
      vectorscopeResultsByKey: { [polar.key]: result },
    });
    const read = () =>
      createViewReceiver()(publish(f).wire).frameData.displayAudio.vectorscopeResultsByKey[
        polar.key
      ];
    expect(read()).toEqual({ pairX: 0, pairY: 1, correlation: 0.25 });
    line.controls.vectorscopeMode = "lissajous";
    expect(read()).toEqual(result);
    f.setup.panels.reverse();
    expect(read()).toEqual(result);
  }
);

it("sends frequency axes once per viewer and replaces them even if only the axis changes", async () => {
  vi.useFakeTimers();
  const f = fixture(["spectrum", "stereo-map"]);
  const [spectrum, map] = f.setup.panels;
  const bins = Float32Array.from({ length: 64 }, (_, i) => 100 + i);
  const level = { bandCentersHz: bins, smoothDb: [-12] };
  const stereo = { bandCentersHz: [250, 500], pl: [0.25, 0.5] };
  Object.assign(f.data.frameData.displayAudio, {
    spectrumResultsByKey: { [spectrum.key]: level },
    stereoMapResultsByKey: { [map.key]: stereo },
  });
  const guests = new Map([[1, createViewReceiver()]]);
  const latest = new Map();
  const publisher = createPublisher(
    async (ids, text) => {
      for (const id of ids) {
        const packet = decodePacket(text);
        const audio = guests.get(id)(packet).frameData.displayAudio;
        latest.set(id, { audio, sections: packet.sections });
      }
      return [...guests.keys()];
    },
    () => f.setup
  );
  const send = async () => {
    publisher.update(f);
    await vi.advanceTimersByTimeAsync(5);
  };
  try {
    await send();
    const original = latest.get(1).audio;
    level.smoothDb[0] = -18;
    stereo.pl[0] = 0.125;
    await send();
    const changed = latest.get(1);
    expect(changed.sections.bandCentersByKey).toBeUndefined();
    expect(changed.sections.spectrumResultsByKey).not.toContain("bandCentersHz");
    expect(changed.sections.stereoMapResultsByKey).not.toContain("bandCentersHz");
    expect(changed.audio.spectrumResultsByKey[spectrum.key].smoothDb).toEqual([-18]);
    expect(changed.audio.stereoMapResultsByKey[map.key]).toEqual(stereo);
    guests.set(2, createViewReceiver());
    await send();
    expect(latest.get(2).audio).toEqual(latest.get(1).audio);
    bins[0] = 50;
    await send();
    for (const { audio } of latest.values()) {
      expect(audio.spectrumResultsByKey[spectrum.key].bandCentersHz).toEqual([...bins]);
      expect(audio.stereoMapResultsByKey[map.key]).toEqual(stereo);
    }
    expect(original.spectrumResultsByKey[spectrum.key].bandCentersHz[0]).toBe(100);
    expect(changed.audio.spectrumResultsByKey[spectrum.key].bandCentersHz[0]).toBe(100);
    expect(level.bandCentersHz).toBe(bins);
  } finally {
    publisher.close();
  }
});

it("sends the same spectral history bytes for packed and expanded rows, including missing B bins", () => {
  const f = fixture(["spectrogram"], 4);
  const bands = Array.from({ length: 64 }, (_, i) => ({ fCenter: i + 20 }));
  const slab = new SpectrumHistorySlab(8, bands);
  for (let i = 0; i < 4; i++) {
    const dbList = Float32Array.from(bands, (_, k) => (k === 0 ? -Infinity : -(k + i) / 4));
    const dbListB =
      i === 0 ? null : Float32Array.from(bands, (_, k) => (i === 2 && k === 5 ? NaN : -k / 8));
    slab.push({ bands, dbList, dbListB, timestampMs: 100 * i });
  }
  f.data.historyData.getSpectrogramSnapsForKey = () => slab;
  const track = projectView(f.setup, f.data).history.tracks.find((t) => t.kind === "spectrum");
  for (let i = 0; i < 4; i++) {
    const { timestampMs, dbList, dbListB } = slab.rowAt(i);
    expect(encodePacket(track.read(i))).toBe(encodePacket({ timestampMs, dbList, dbListB }));
  }
  const view = createViewReceiver()(publish(f).wire);
  const received = view.historyData.getSpectrogramSnapsForKey(f.setup.panels[0].key);
  expect(received.rowAt(0).dbList).toBeInstanceOf(Float32Array);
  expect(received.rowAt(2).dbListB).toBeInstanceOf(Float32Array);
  expect(received.rowAt(0).dbList[0]).toBe(-Infinity);
  expect(received.rowAt(2).dbListB[5]).toBeNaN();
});
