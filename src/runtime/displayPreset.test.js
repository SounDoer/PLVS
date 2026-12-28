import { displayStats } from "../lib/loudnessProfileEvaluate.js";
import { expect, it, vi } from "vitest";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import { createFileViewInstruments, fileSubscriptions } from "./fileViewInstruments.js";
import { openLiveReader } from "./liveReader.js";
import { displayReaderInputs, fileDisplayInputs } from "./displayReaderInputs.js";
import { readerSession, observation, selection } from "../testing/readerSession.js";
import { resolveDisplayConfig } from "./displayConfig.js";
import { displayFooter, displayTransport } from "./displayPresentation.js";
import {
  displayPresetModified,
  displayReaderSettings,
  reconcileDisplayPreset,
  selectDisplayPreset,
} from "./displayPreset.js";

vi.mock("../persistence/index.js", () => {
  throw Error("view imported persistence");
});
vi.mock("../ipc/env.js", () => {
  throw Error("view imported the desktop host");
});

const profile = { id: "stream", referenceLufs: -16, rules: [] };
const preset = {
  id: "a",
  name: "Stereo",
  panelOrder: ["spec", "scope", "map"],
  panelsById: {
    spec: { moduleId: "spectrum" },
    scope: { moduleId: "vectorscope" },
    map: { moduleId: "stereo-map" },
  },
  tree: {
    type: "split",
    direction: "h",
    sizes: [0.35, 0.65],
    children: [
      { type: "leaf", tabs: ["spec"], activeTab: "spec" },
      { type: "leaf", tabs: ["scope", "map"], activeTab: "scope" },
    ],
  },
  panelControlsById: {
    spec: { spectrumMaxHold: "hold" },
    scope: { vectorscopePair: { x: 2, y: 3 } },
  },
  pinnedPanelsById: { spec: { width: 250, height: 350 } },
  axisViewports: { frequency: { min: 100, max: 12000 } },
  panelPresentation: { workspace: { hideAxesAndLabels: true }, dock: { hideAxesAndLabels: true } },
  loudnessProfileActive: "profile:stream",
  windowBounds: { x: 120, y: 50 },
  dock: { enabled: true },
};
const library = { list: [preset], profiles: [profile] };
const desktop = {
  workspace: DEFAULT_WORKSPACE_STATE,
  docked: true,
  dockPanels: [{ panelId: "dock" }],
  historyRetentionSec: 60,
  resolvedThemeId: "dark",
  interfaceSize: "large",
  profileDocument: { id: "preview", referenceLufs: -12 },
};
const updated = { ...library, list: [{ ...preset, loudnessProfileActive: "off" }] };

it("projects only supported fields and derives every open tab without touching Desktop", () => {
  const before = structuredClone({ library, desktop });
  const view = selectDisplayPreset("a", library);
  const settings = displayReaderSettings(desktop, view, library.profiles);
  expect(settings).toMatchObject({
    followDesktop: false,
    docked: false,
    dockPanels: [],
    profileDocument: profile,
    historyRetentionSec: 60,
    resolvedThemeId: "dark",
    interfaceSize: "large",
    panelPresentation: {
      workspace: { hideAxesAndLabels: true },
      dock: { hideAxesAndLabels: false },
    },
    workspace: {
      tree: preset.tree,
      pinnedPanelsById: preset.pinnedPanelsById,
      axisViewports: preset.axisViewports,
    },
  });
  expect(settings.workspace).not.toHaveProperty("windowBounds");
  expect(settings.workspace.tree).not.toBe(preset.tree);
  const stereo = resolveDisplayConfig(settings, { channels: 2 });
  expect(stereo.requests.vectorscope[0]).toMatchObject({ x: 0, y: 1 });
  expect(stereo.requests.stereoMap).toHaveLength(1);
  expect(stereo.requests.spectrum).toHaveLength(1);
  const quad = resolveDisplayConfig(settings, { channels: 4 });
  expect(quad.requests.vectorscope[0]).toMatchObject({ x: 2, y: 3 });
  expect(displayPresetModified(view)).toBe(false);
  expect({ library, desktop }).toEqual(before);
  expect(displayReaderSettings(desktop, null, library.profiles)).toEqual({
    ...desktop,
    followDesktop: true,
  });
});

it("resolves committed Profile changes and Off without importing a Desktop draft", () => {
  const view = selectDisplayPreset("a", library);
  const edited = { ...profile, referenceLufs: -23 };
  expect(displayReaderSettings(desktop, view, [edited]).profileDocument).toBe(edited);
  expect(displayReaderSettings(desktop, view, []).profileDocument).toBeNull();
  const next = reconcileDisplayPreset(view, updated);
  expect(displayReaderSettings(desktop, next, [edited]).profileDocument).toBeNull();
  expect(displayPresetModified(next)).toBe(false);
});

it("inherits only Auto-hide Controls from the accepted view and retains it on deletion", () => {
  const host = { ...desktop, autoHideControls: true };
  const resolve = (view) =>
    resolveDisplayConfig(displayReaderSettings(host, view, library.profiles), { channels: 2 });
  expect(resolve(null).autoHideControls).toBe(true);
  const original = selectDisplayPreset("a", library);
  expect(resolve(original).autoHideControls).toBe(false);
  const saved = {
    ...library,
    list: [{ ...preset, focusView: { autoHideControls: true, borderless: true } }],
  };
  const blocked = { ...saved, blockingEditors: ["theme"] };
  expect(() => selectDisplayPreset("a", blocked)).toThrow(/editor/);
  expect(reconcileDisplayPreset(original, blocked)).toBe(original);
  const edited = reconcileDisplayPreset(original, saved);
  expect(edited.current).not.toHaveProperty("focusView");
  expect(edited.current).not.toHaveProperty("borderless");
  expect(resolve(edited)).toMatchObject({ autoHideControls: true, presetId: "a" });
  const detached = reconcileDisplayPreset(edited, { ...library, list: [] });
  expect(resolve(detached)).toMatchObject({
    autoHideControls: true,
    followDesktop: false,
    presetId: null,
  });
  expect(resolve(original).autoHideControls).toBe(false);
});

it("keeps the old baseline during edits, rechecks after unblock and supports explicit Reapply", () => {
  const a = selectDisplayPreset("a", library);
  const b = selectDisplayPreset("a", library);
  a.current.workspace.fullscreenId = "map";
  expect(displayPresetModified(a)).toBe(false);
  expect(a.applied.workspace.fullscreenId).toBeNull();
  const blocked = { ...updated, blockingEditors: ["loudnessProfile"] };
  expect(() => selectDisplayPreset("a", blocked)).toThrow(/editor/);
  expect(reconcileDisplayPreset(a, blocked)).toBe(a);
  const modified = {
    ...a,
    current: { ...a.current, workspace: { ...a.current.workspace, pinnedPanelsById: {} } },
  };
  expect(displayPresetModified(modified)).toBe(true);
  expect(reconcileDisplayPreset(modified, updated)).toBe(modified);
  const latest = { ...updated, list: [{ ...updated.list[0], pinnedPanelsById: {} }] };
  expect(reconcileDisplayPreset(modified, latest)).toBe(modified);
  expect(reconcileDisplayPreset(b, latest)).toEqual(selectDisplayPreset("a", latest));
  expect(b.applied.loudnessProfileActive).toBe("profile:stream");
});

it("ignores rename and desktop-only edits, and preserves a deleted selection as an independent view", () => {
  const view = selectDisplayPreset("a", library);
  const renamed = { ...preset, name: "Renamed", dock: null, windowBounds: null };
  expect(reconcileDisplayPreset(view, { ...library, list: [renamed] })).toBe(view);
  const detached = reconcileDisplayPreset(view, { ...library, list: [] });
  const footer = (view) =>
    displayFooter(displayReaderSettings(desktop, view, []), "Input", {
      list: [renamed],
      activeId: "a",
      dirty: true,
    });
  expect(footer(view).activePresetName).toBe("Renamed");
  expect(footer(detached).activePresetName).toBeNull();
  expect(detached).toEqual({ presetId: null, applied: null, current: view.current });
  expect(reconcileDisplayPreset(detached, library)).toBe(detached);
  expect(displayReaderSettings(desktop, detached, []).followDesktop).toBe(false);
  expect(() => selectDisplayPreset("missing", library)).toThrow(/unavailable/);
  expect(selectDisplayPreset(null, library)).toBeNull();
});

it("shows one measurement in Desktop, a follower and an independent Preset with its own Profile", async () => {
  const session = readerSession();
  const rules = (value) => [{ metricId: "integrated", op: ">", severity: "fail", value }];
  const host = {
    ...desktop,
    docked: false,
    dockPanels: [],
    profileDocument: { name: "Preview", rules: rules(-15) },
  };
  const view = selectDisplayPreset("a", library);
  const independent = displayReaderSettings(host, view, [
    { ...profile, name: "Music", rules: rules(-18) },
  ]);
  const follow = displayReaderSettings(host, null, []);
  const open = (settings, desktopInstruments = null) =>
    openLiveReader({ attach: session.attach, settings, desktopInstruments, publish: vi.fn() });
  const primary = await open(host);
  const instruments = primary.read().intake;
  const follower = await open(follow, instruments);
  const screen = await open(independent, instruments);
  const readers = [primary, follower, screen];
  try {
    expect(session.clients[1].requests).toBeNull();
    expect(session.clients[2].requests.vectorscope[0]).toMatchObject({ x: 2, y: 3 });
    session.record(observation(1), observation(2), observation(3), observation(4, 800));
    for (const client of session.clients) client.send(1, 4);
    const views = readers.map((reader) => reader.read());
    const presets = {
      list: [preset, { id: "desktop", name: "Nine" }],
      activeId: "desktop",
      dirty: true,
    };
    expect(
      views.slice(1).map(({ display }) => displayFooter(display, "Output · Studio", presets))
    ).toEqual([
      {
        sourceLabel: "Output · Studio",
        loudnessProfileName: "Preview",
        activePresetName: "Nine *",
      },
      { sourceLabel: "Output · Studio", loudnessProfileName: "Music", activePresetName: "Stereo" },
    ]);
    expect(views.map(({ measurementTimeMs }) => measurementTimeMs)).toEqual([800, 800, 800]);
    expect(views.map(({ displayAudio }) => displayAudio.integrated)).toEqual([-16, -16, -16]);
    expect(
      views.map(
        ({ display, displayAudio }) =>
          displayStats(display.profileDocument, displayAudio, true).statuses.integrated
      )
    ).toEqual(["ok", "ok", "fail"]);
    expect(views[1].instruments).toBe(instruments);
    expect(views[2].instruments).not.toBe(instruments);
    const presented = () => displayReaderInputs(screen.read(), independent);
    expect(presented().workspaceState.tree).toEqual(preset.tree);
    expect(presented().workspaceState.panelControlsById.scope.vectorscopePair.x).toBe(2);
    session.select(selection(1, 100));
    await vi.waitFor(() => {
      for (const reader of readers) expect(reader.read().snapshot?.targetTimestampMs).toBe(100);
    });
    // The pinned row is stereo. The Live input remains four channels.
    expect(presented().workspaceState.panelControlsById.scope.vectorscopePair.x).toBe(0);
    expect(screen.read().display.requests.vectorscope[0].x).toBe(2);
    session.select(selection(2));
    expect(presented().workspaceState.panelControlsById.scope.vectorscopePair.x).toBe(2);
    await screen.configure(displayReaderSettings(host, reconcileDisplayPreset(view, updated), []));
    expect(
      displayStats(screen.read().display.profileDocument, screen.read().displayAudio, true).statuses
    ).toEqual({});
    expect(session.clients[2].configure).not.toHaveBeenCalled();
    await screen.configure(follow);
    expect(screen.read().instruments).toBe(instruments);
    expect(session.clients[2].requests).toBeNull();
    expect(primary.read().measurementTimeMs).toBe(800);
  } finally {
    await Promise.all(readers.map((reader) => reader.detach()));
  }
});

it.each([0, 400])(
  "keeps stopped Loudness rows and index together with archive tail %i ms",
  async (tail) => {
    const session = readerSession();
    const settings = displayReaderSettings(desktop, selectDisplayPreset("a", library), [profile]);
    const host = await openLiveReader({ attach: session.attach, settings, publish: vi.fn() });
    const intake = host.read().intake;
    for (const index of [1, 2, 3]) session.clients[0].send(index);
    session.control({ streamId: null });
    await vi.waitFor(() => expect(host.read().boundary.streamId).toBeNull());
    // A later final page can have the same number of rows as the stopped view.
    if (tail) session.record(observation(1), observation(2), observation(3, tail));
    const reader = await openLiveReader({
      attach: session.attach,
      settings,
      desktopInstruments: intake,
      readStopped: () => ({ displayAudio: host.read().displayAudio, getElapsedMs: () => 300 }),
      publish: vi.fn(),
    });
    const presented = () => displayReaderInputs(reader.read(), settings).snapshot;
    try {
      const local = reader.read().intake;
      if (tail) await vi.waitFor(() => expect(reader.read().measurementTimeMs).toBe(tail));
      const expected = tail ? local : intake;
      expect(presented().histSourceList).toBe(expected.getLoudnessHistory());
      expect(presented().loudnessDisplayIndex).toBe(expected.getLoudnessDisplayIndex());
      expect(presented().waveformHistoryIndex).toBe(local.getWaveformHistoryIndex());
      session.select(selection(1, 100));
      expect(reader.read().snapshot.readState).toBe("pending");
      const pending = displayTransport(
        {
          ...presented(),
          sourceMode: "live",
          liveLifecycle: "stopped",
          elapsedMs: 8000,
          readState: reader.read().snapshot.readState,
        },
        true
      );
      expect(pending).toMatchObject({
        busy: true,
        state: { chromeState: "snapshot", actionKind: "returnToLive" },
      });
      expect(pending.timeMs).toBe(100);
      expect(presented().histSourceList).toEqual([]);
      expect(presented().loudnessDisplayIndex).toBeUndefined();
      session.select(selection(2));
      expect(presented().histSourceList).toBe(expected.getLoudnessHistory());
      session.control({ streamId: 2 });
      await vi.waitFor(() => expect(reader.read().boundary.streamId).toBe(2));
      expect(presented().histSourceList).toBe(local.getLoudnessHistory());
      expect(presented().loudnessDisplayIndex).toBe(local.getLoudnessDisplayIndex());
    } finally {
      await reader.detach();
      await host.detach();
    }
  }
);

it("shares stopped readings with History Off and only matching keyed analyses, never host Holds", async () => {
  const session = readerSession();
  session.control({ streamId: null });
  const settings = displayReaderSettings(
    { ...desktop, historyRetentionSec: 0 },
    selectDisplayPreset("a", library),
    []
  );
  const key = resolveDisplayConfig(settings, { channels: 4 }).requests.spectrum[0].key;
  const seed = {
    peakDb: [-5, -6],
    spectrumResultsByKey: { [key]: { smoothDb: [-25] }, other: { smoothDb: [-5] } },
    vectorscopeResultsByKey: { other: { correlation: 1 } },
  };
  const reader = await openLiveReader({
    attach: session.attach,
    settings,
    publish: vi.fn(),
    readStopped: () => ({ displayAudio: seed, getElapsedMs: () => 850 }),
  });
  expect(reader.read().measurementTimeMs).toBe(850);
  expect(reader.read().displayAudio.peakDb).toEqual(seed.peakDb);
  expect(Object.keys(reader.read().displayAudio.spectrumResultsByKey)).toEqual([key]);
  expect(reader.read().displayAudio.vectorscopeResultsByKey).toEqual({});
  expect(reader.read().instruments.liveSpectrumHolds.read("spec", key).primary).toBeNull();
  await reader.configure({ ...settings, followDesktop: true });
  expect(reader.read().displayAudio.spectrumResultsByKey).toEqual(seed.spectrumResultsByKey);
  await reader.configure(settings);
  expect(Object.keys(reader.read().displayAudio.spectrumResultsByKey)).toEqual([key]);
  await reader.detach();
});

it("replays a late File view in batches, follows new rows and retires a replaced file", () => {
  const workspace = {
    ...preset,
    panelControlsById: {
      spec: { spectrumPeakMarkers: true, spectrumMaxHold: "hold", spectrumTiltDbPerOctave: 0 },
      scope: { vectorscopeMode: "polarLevel", vectorscopePolarLevelMaxHold: "hold" },
      map: { stereoMapMode: "position", stereoMapMaxHold: "hold" },
    },
  };
  const { derived } = resolveDisplayConfig({ workspace }, { channels: 2 });
  const spec = derived.spectrumRequests[0].key;
  const map = derived.stereoMapRequests[0].key;
  const polar = derived.vectorscopeRequests[0].key;
  const intake = new FrameIntake();
  // Compare to an uninterrupted subscriber that watched the file from row zero.
  const subscriptions = fileSubscriptions({ workspace, derived });
  const early = createFileViewInstruments(intake, subscriptions);
  const bandCentersHz = [250, 500, 1000, 2000];
  function add(index, loud) {
    intake.pushVisualHistRow(
      {
        timestampMs: 40 * (index + 1),
        spectrumByKey: {
          [spec]: {
            bandCentersHz,
            smoothDb: [-90, -90, loud ? -15 : -65, -90],
            smoothDbB: [-90, loud ? -14 : -64, -90, -90],
          },
        },
        stereoMapByKey: {
          [map]: {
            bandCentersHz,
            pl: [1, 1, 1, 1],
            pr: Array(4).fill(loud ? 0 : 1),
            c: [0, 0, 0, 0],
          },
        },
        vectorscopeByKey: { [polar]: { pairs: Array(200).fill(loud ? 1 : 0.125), correlation: 1 } },
      },
      200,
      48000
    );
  }
  for (let i = 0; i < 60; i++) {
    add(i, i < 3);
    early.advance();
  }
  const spectrumReads = vi.spyOn(intake.getSpectrogramSnapsForKey(spec), "rowAt");
  const late = createFileViewInstruments(intake, subscriptions);
  const peak = (id, key) => late.livePanelPeaks.read(id, key);
  expect(late.advance(() => true)).toBe(true);
  expect(spectrumReads).not.toHaveBeenCalled();
  expect(peak("spec", spec).tracker).not.toBe(early.livePanelPeaks.read("spec", spec).tracker);
  // A different viewport must track its own labels. While it is catching up,
  // the earlier fan and matching spectrum remain available.
  const marker = subscriptions.peaks.find((p) => p.kind === "markers");
  const narrow = { ...marker, panelId: "narrow", max: 600 };
  const edited = createFileViewInstruments(intake, {
    ...subscriptions,
    peaks: [narrow, ...subscriptions.peaks],
  });
  expect(edited.advance(() => true)).toBe(false);
  expect(edited.livePanelPeaks.read("narrow", spec).tracker).toBeUndefined();
  expect(edited.livePanelPeaks.read("scope", polar).held).toEqual(peak("scope", polar).held);
  expect(edited.livePanelPeaks.read("spec", spec).tracker.peaks[0].freq).toBe(1000);
  const resumed = createFileViewInstruments(intake, {
    peaks: [{ ...narrow, panelId: "spec" }],
    holds: [],
  });
  expect(resumed.advance()).toBe(true);
  expect(resumed.livePanelPeaks.read("spec", spec).tracker.peaks).toEqual([]);
  expect(edited.advance()).toBe(true);
  expect(spectrumReads).toHaveBeenCalledTimes(60);
  const fan = () => peak("scope", polar);
  const curve = () => late.liveSpectrumHolds.read("spec", spec, "hold");
  expect(fan().held).toEqual(early.livePanelPeaks.read("scope", polar).held);
  expect(fan().envelope).toEqual(early.livePanelPeaks.read("scope", polar).envelope);
  expect(peak("spec", spec).tracker.peaks).toEqual(
    early.livePanelPeaks.read("spec", spec).tracker.peaks
  );
  expect(curve().primary[2]).toBe(-15);
  expect(curve().secondary[1]).toBe(-14);
  expect(peak("map", map).peaks.values.maximum[0]).toBe(1);
  expect(peak("map", "unavailable")).toBeNull();
  expect(late.pending()).toBe(false);
  add(60, true);
  early.advance();
  expect(late.pending()).toBe(true);
  // A USB frame can land between append and the next view publication.
  expect(Math.max(...fan().held)).toBeGreaterThan(1);
  expect(peak("spec", spec).tracker.peaks[0].freq).toBe(1000);
  late.advance();
  expect(spectrumReads).toHaveBeenCalledTimes(61);
  expect(fan().envelope).toEqual(early.livePanelPeaks.read("scope", polar).envelope);
  // Reusing the intake for another analysis must not expose the previous peaks.
  intake.reset();
  add(0, false);
  late.advance();
  expect(curve().primary[2]).toBe(-65);
  expect(curve().secondary[1]).toBe(-64);
  expect(peak("map", map).peaks.values.maximum[0]).toBe(0);
  expect(Math.max(...fan().held)).toBeLessThan(0.2);
});

it("uses the selected File's own channels and cursor without replacing its recorded analyses", () => {
  const settings = displayReaderSettings(desktop, selectDisplayPreset("a", library), [profile]);
  const display = resolveDisplayConfig(settings, { channels: 4 });
  const topology = resolveDisplayConfig(settings, { channels: 2 }).topology;
  const recorded = [{ smoothDb: [-10] }];
  const getSpectrogramSnapsForKey = vi.fn((key) => (key === "recorded" ? recorded : null));
  const file = Object.freeze({
    intake: { getSpectrogramSnapsForKey },
    instruments: { peakRuntime: null },
    channelCount: 2,
    selectedOffset: 3,
    targetTimestampMs: 250,
  });
  expect(fileDisplayInputs(display, settings, null, topology, 5)).toBeNull();
  const inputs = fileDisplayInputs(display, settings, file, topology, 5);
  expect(inputs.snapshot).toBe(file);
  expect(inputs.instruments).toBe(file.instruments);
  expect(inputs.selectedOffset).toBe(3);
  expect(inputs.loudnessProfile.document).toBe(profile);
  expect(inputs.workspaceState.panelControlsById.scope.vectorscopePair.x).toBe(0);
  expect(display.requests.vectorscope[0].x).toBe(2);
  expect(getSpectrogramSnapsForKey).not.toHaveBeenCalled();
  expect(inputs.getSpectrogramSnapsForKey(display.requests.spectrum[0].key)).toBeNull();
  expect(inputs.getSpectrogramSnapsForKey("recorded")).toBe(recorded);
});

it("keeps the accepted layout and Profile when a different demand is rejected", async () => {
  const session = readerSession();
  const view = selectDisplayPreset("a", library);
  const settings = displayReaderSettings(desktop, view, [profile]);
  const reader = await openLiveReader({ attach: session.attach, settings, publish: vi.fn() });
  try {
    const next = reconcileDisplayPreset(view, updated);
    next.current.workspace.panelControlsById.scope.vectorscopePair = { x: 0, y: 1 };
    next.current.panelPresentation.workspace.hideAxesAndLabels = false;
    const candidate = displayReaderSettings(desktop, next, [profile]);
    session.clients[0].configure.mockRejectedValueOnce(new Error("Stale version"));
    await expect(reader.configure(candidate)).rejects.toThrow("Stale version");
    const inputs = () => displayReaderInputs(reader.read(), candidate);
    expect(inputs().workspaceState.panelControlsById.scope.vectorscopePair.x).toBe(2);
    expect(inputs().loudnessProfile.document).toBe(profile);
    expect(inputs().panelPresentation.workspace.hideAxesAndLabels).toBe(true);
    await reader.configure(candidate);
    expect(inputs().workspaceState.panelControlsById.scope.vectorscopePair.x).toBe(0);
    expect(inputs().loudnessProfile.document).toBeNull();
    expect(inputs().panelPresentation.workspace.hideAxesAndLabels).toBe(false);
  } finally {
    await reader.detach();
  }
});

it("re-resolves a delayed Preset against the replacement source before publishing", async () => {
  const session = readerSession();
  const follow = displayReaderSettings(desktop, null, []);
  const settings = displayReaderSettings(desktop, selectDisplayPreset("a", library), [profile]);
  const published = [];
  const reader = await openLiveReader({
    attach: session.attach,
    settings: follow,
    publish: (view) => published.push(view),
  });
  try {
    const client = session.clients[0];
    const configure = client.configure.getMockImplementation();
    let release;
    const gate = new Promise((done) => {
      release = done;
    });
    client.configure.mockImplementationOnce(async (...args) => {
      const accepted = await configure(...args);
      await gate;
      return accepted;
    });
    published.length = 0;
    const switching = reader.configure(settings);
    session.state({ format: { channels: 2, sampleRate: 48000 } });
    session.control({ streamId: 2, measurementId: 2, resetVersion: 2 });
    release();
    await switching;
    expect(client.requests.vectorscope[0]).toMatchObject({ x: 0, y: 1 });
    expect(published.length).toBeGreaterThan(0);
    for (const view of published) {
      expect(view.boundary.measurementId).toBe(2);
      expect(view.display.workspace.panelControlsById.scope.vectorscopePair.x).toBe(0);
      expect(view.display.requestedWorkspace.panelControlsById.scope.vectorscopePair.x).toBe(2);
    }
  } finally {
    await reader.detach();
  }
});

it("ignores a retired connection's late Preset reply after the replacement is displaying", async () => {
  const session = readerSession();
  const settings = displayReaderSettings(desktop, selectDisplayPreset("a", library), [profile]);
  const publish = vi.fn();
  const old = await openLiveReader({ attach: session.attach, settings, publish });
  let release;
  const gate = new Promise((done) => {
    release = done;
  });
  session.clients[0].configure.mockReturnValueOnce(gate);
  const pending = old.configure(displayReaderSettings(desktop, null, []));
  await old.detach();
  const current = await openLiveReader({ attach: session.attach, settings, publish });
  try {
    session.clients[1].send(1);
    await Promise.resolve();
    expect(publish.mock.lastCall[0].readerId).toBe(current.read().readerId);
    publish.mockClear();
    release(2);
    await pending;
    expect(publish).not.toHaveBeenCalled();
    expect(current.read().display.profileDocument).toBe(profile);
    expect(session.clients[1].detach).not.toHaveBeenCalled();
  } finally {
    await current.detach();
  }
});
