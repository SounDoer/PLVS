/** @vitest-environment jsdom */
import {
  goldenResult,
  adapter,
  defaultView,
  request,
  Harness,
  mount,
  waitUntilReady,
  send,
  createDeferred,
  visualControl,
} from "./agentControlBridgeTestHarness.jsx";
import { DEFAULT_PANEL_PRESENTATION } from "../lib/panelPresentation.js";
import { describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { WorkspaceProvider } from "../workspace/WorkspaceContext.jsx";
import { runningAppCommandEntries } from "./commandManifest.js";
import { canonicalManifestParams } from "./commandManifestTestFixtures.js";

describe("useAgentControlBridge", () => {
  it("installs the listener before ready and withdraws readiness on unmount", async () => {
    const view = mount();
    await waitUntilReady();
    expect(adapter.order.slice(0, 2)).toEqual(["listen", "ready"]);

    view.unmount();
    expect(adapter.unlisten).toHaveBeenCalledTimes(1);
    expect(adapter.notReady).toHaveBeenCalledTimes(1);
  });

  it("routes every advertised manifest method through a concrete bridge path", async () => {
    const visual = visualControl({
      platformCapabilities: {
        platform: "windows",
        screenshot: {
          available: true,
          targets: ["main", "workspace", "panel", "dockHeader", "dockEditor"],
        },
        recording: {
          available: true,
          targets: ["main", "workspace"],
          audioSources: ["none", "measuredSource"],
          cursorModes: ["none", "visible"],
        },
      },
      inspectRecording: vi.fn(async (recordingId) => ({
        recordingId,
        state: "completed",
        artifact: { artifactId: "art-recording" },
      })),
    });
    mount({
      agentVisual: visual,
      trayControl: { owner: true, customPanel: true, read: async () => null },
      exportConfiguration: () => ({}),
      importConfiguration: async () => {},
      normalizeConfiguration: (configuration) => configuration,
      relaunchAfterConfigurationChange: async () => {},
      measurementContext: {
        getLiveMeasurement: () => ({ generation: 1, record: { generation: 1, sequence: 1 } }),
        liveState: "stopped",
      },
    });
    await waitUntilReady();

    const capabilities = await send(request("app.capabilities", {}, "catalog-capabilities"));
    const windowsMethods = runningAppCommandEntries
      .filter((entry) => !["remoteDisplay", "remoteUsb"].includes(entry.featureGate))
      .map(({ wireMethod }) => wireMethod);
    expect(capabilities.result.methods).toEqual(windowsMethods);

    for (const [index, entry] of runningAppCommandEntries.entries()) {
      let response;
      try {
        response = await send(
          request(entry.wireMethod, canonicalManifestParams(entry), `catalog-${index}`)
        );
      } catch (error) {
        throw new Error(`No bridge response for ${entry.id}`, { cause: error });
      }
      expect(response, entry.id).toBeDefined();
      expect(response.error?.data?.reason, entry.id).not.toBe("methodNotFound");
      expect(response.error?.data?.reason, entry.id).not.toBe("unsupportedMethod");
    }

    const advertised = new Set(capabilities.result.methods);
    advertised.add("orphan.command");
    expect(advertised).not.toEqual(new Set(windowsMethods));
  }, 30_000);

  it("attaches one listener when StrictMode re-runs the effect mid-installation", async () => {
    // StrictMode tears the first effect run down and starts a second on the same component, so
    // both runs share every ref. The first run's listener resolves after the second has already
    // reset the shared liveness flag, and it must still withdraw itself — leaving it attached
    // delivered every request twice, which silently ran a non-idempotent command such as
    // `preset save` two times while reporting one result.
    const installs = [];
    const deferred = (handler) =>
      new Promise((resolve) => {
        const stop = vi.fn();
        installs.push({ handler, stop, settle: () => resolve(stop) });
      });
    adapter.listen.mockImplementationOnce(deferred).mockImplementationOnce(deferred);

    render(
      <StrictMode>
        <WorkspaceProvider>
          <Harness onStore={() => {}} />
        </WorkspaceProvider>
      </StrictMode>
    );
    await waitFor(() => expect(installs).toHaveLength(2));

    installs[0].settle();
    installs[1].settle();

    await waitFor(() => expect(installs[0].stop).toHaveBeenCalledTimes(1));
    expect(installs[1].stop).not.toHaveBeenCalled();
    // Only the surviving run announces readiness.
    await waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));
  });

  it("does not mount for an unavailable runtime or an accessory surface", async () => {
    mount({ enabled: false });
    await Promise.resolve();
    expect(adapter.listen).not.toHaveBeenCalled();
    expect(adapter.ready).not.toHaveBeenCalled();
  });

  it("keeps capabilities independent from the latest inspect revision", async () => {
    const view = mount();
    await waitUntilReady();
    const initialTree = view.store.state.tree;

    const capabilities = await send(request("app.capabilities", {}, "cap"));
    expect(capabilities.result).toMatchObject({
      appVersion: "0.14.5",
      protocolVersion: 1,
      revision: 0,
      methods: expect.arrayContaining(["app.capabilities", "app.wait"]),
      features: { uiNavigation: expect.any(Object) },
    });
    expect(capabilities.result).not.toHaveProperty("cliVersion");
    expect(capabilities.result).not.toHaveProperty("revisions");
    const first = await send(request("app.inspect", {}, "inspect-1"));
    expect(first.result).toMatchObject(goldenResult("query.appInspect"));
    expect(first.result.revision).toBe(0);
    expect(first.result.appearance).toEqual({
      mode: "system",
      selectedThemeId: null,
      resolvedThemeId: "plvs-dark",
    });
    expect(first.result.loudnessProfile).toEqual({ activeId: null });
    expect(first.result.view).toEqual({
      ...defaultView,
      panelPresentation: DEFAULT_PANEL_PRESENTATION,
    });
    expect(first.result).not.toHaveProperty("revisions");
    expect(view.store.state.tree).toBe(initialTree);

    act(() => view.store.setTree({ type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" }));
    const second = await send(request("app.inspect", {}, "inspect-2"));
    expect(second.result.revision).toBe(1);
    expect(second.result.workspace.layout).toEqual({ type: "panel", panelId: "spectrum" });
  });

  it("routes UI inspection and actions through the semantic controller", async () => {
    const showSettings = vi.fn(async () => ({
      changed: true,
      action: "ui.show.settings",
      uiGeneration: 3,
      surface: { surfaceId: `ui-${"b".repeat(16)}`, kind: "settings" },
    }));
    const showThemeEditor = vi.fn(async () => ({
      changed: true,
      action: "ui.show.theme-editor",
      revision: 0,
      uiGeneration: 3,
      surface: { surfaceId: `ui-${"c".repeat(16)}`, kind: "themeEditor" },
    }));
    const showFeedback = vi.fn(async () => ({
      changed: true,
      action: "ui.show.feedback",
      uiGeneration: 3,
      surface: { surfaceId: `ui-${"d".repeat(16)}`, kind: "feedback" },
    }));
    const cancelSurface = vi.fn(async () => ({
      changed: true,
      action: "ui.cancel",
      uiGeneration: 3,
    }));
    const inspectUi = vi.fn(() => ({
      uiGeneration: showSettings.mock.calls.length > 0 ? 3 : 2,
      workbench: { instanceId: "instance-1", workspaceId: "workspace-1", displayName: "Studio" },
      window: { form: "normal", visible: true },
      activeBlockingEditors: [],
      topSurfaceId: showSettings.mock.calls.length > 0 ? `ui-${"b".repeat(16)}` : null,
      surfaces:
        showSettings.mock.calls.length > 0
          ? [{ surfaceId: `ui-${"b".repeat(16)}`, kind: "settings" }]
          : [],
    }));
    mount({
      agentUi: {
        uiGeneration: 2,
        inspectUi,
        showSettings,
        showPanelSettings: vi.fn(),
        showThemeEditor,
        showLoudnessProfileEditor: vi.fn(),
        showFeedback,
        closeSurface: vi.fn(),
        cancelSurface,
      },
    });
    await waitUntilReady();

    const inspected = await send(request("ui.inspect", {}, "ui-inspect"));
    expect(inspected.result).toMatchObject({ revision: 0, uiGeneration: 2 });

    const shown = await send(
      request(
        "ui.show.settings",
        { section: "appearance", expectedRevision: 0, expectedUiGeneration: 2 },
        "ui-show"
      )
    );
    expect(showSettings).toHaveBeenCalledWith({
      section: "appearance",
      expectedRevision: 0,
      expectedUiGeneration: 2,
    });
    expect(shown.result).toMatchObject({
      changed: true,
      action: "ui.show.settings",
      revision: 0,
      uiGeneration: 3,
      ui: { uiGeneration: 3 },
    });

    await send(
      request(
        "ui.show.themeEditor",
        {
          mode: "customize",
          themeId: "plvs-light",
          page: "advanced",
          expectedRevision: 0,
          expectedUiGeneration: 2,
        },
        "ui-theme"
      )
    );
    expect(showThemeEditor).toHaveBeenCalledWith({
      mode: "customize",
      themeId: "plvs-light",
      page: "advanced",
      expectedRevision: 0,
      expectedUiGeneration: 2,
    });

    await send(
      request("ui.show.feedback", { expectedRevision: 0, expectedUiGeneration: 2 }, "ui-feedback")
    );
    expect(showFeedback).toHaveBeenCalledWith({ expectedRevision: 0, expectedUiGeneration: 2 });

    const surfaceId = `ui-${"e".repeat(16)}`;
    await send(
      request("ui.cancel", { surfaceId, expectedRevision: 0, expectedUiGeneration: 2 }, "ui-cancel")
    );
    expect(cancelSurface).toHaveBeenCalledWith({
      surfaceId,
      expectedRevision: 0,
      expectedUiGeneration: 2,
    });
  });

  it("routes private development fixtures only when the development controller is enabled", async () => {
    const establish = vi.fn(async ({ name }) => ({
      changed: true,
      committed: true,
      name,
      fixtureId: `fixture-${"a".repeat(16)}`,
      revision: 0,
      uiGeneration: 1,
      surface: { surfaceId: `ui-${"b".repeat(16)}`, kind: "closeConfirmation" },
    }));
    mount({
      agentDevelopmentFixtures: { enabled: true, establish, reset: vi.fn() },
    });
    await waitUntilReady();

    const stale = await send(
      request(
        "dev.fixture.establish",
        {
          name: "close-confirmation.requested",
          expectedRevision: 1,
          expectedUiGeneration: 0,
        },
        "fixture-stale"
      )
    );
    expect(stale.error.data).toMatchObject({
      reason: "revisionConflict",
      details: { expectedRevision: 1, currentRevision: 0 },
    });
    expect(establish).not.toHaveBeenCalled();

    const response = await send(
      request(
        "dev.fixture.establish",
        {
          name: "close-confirmation.requested",
          expectedRevision: 0,
          expectedUiGeneration: 0,
        },
        "fixture-establish"
      )
    );
    expect(response.result).toMatchObject({
      name: "close-confirmation.requested",
      fixtureId: `fixture-${"a".repeat(16)}`,
      surface: { kind: "closeConfirmation" },
    });
    expect(establish).toHaveBeenCalledOnce();

    cleanup();
    adapter.ready.mockClear();
    mount({ agentDevelopmentFixtures: { enabled: false, establish, reset: vi.fn() } });
    await waitUntilReady();
    const unavailable = await send(
      request(
        "dev.fixture.establish",
        {
          name: "close-confirmation.requested",
          expectedRevision: 0,
          expectedUiGeneration: 0,
        },
        "fixture-unavailable"
      )
    );
    expect(unavailable.error.data.reason).toBe("methodNotFound");
  });

  it("routes only fixed development performance actions while development control is enabled", async () => {
    const inspect = vi.fn(async () => ({
      sampledAt: "2026-10-18T00:00:00.000Z",
      native: {
        sentFrames: 10,
        droppedFrames: 0,
        audioDroppedChunks: 0,
        historyFileBytes: 123456,
        memory: { rustLiveBytes: 12544, timelineBufferBytes: null },
        historyWrites: {
          timelineBytes: 4097,
          spectrumBytes: 0,
          waveformBytes: 512,
          stereoMapBytes: 2048,
          vectorscopeBytes: 1024,
          otherBytes: 513,
        },
        mixDrops: {
          invalidTimestamps: 0,
          ingressQueueRejected: 0,
          timelineOverflow: 0,
          lateFrames: 23,
          analysisQueueRejected: 0,
        },
      },
      renderer: { animationFrame: { count: 20, latestAgeMs: 4, maxGapMs: 18 } },
    }));
    const stall = vi.fn(async (milliseconds) => ({ requestedMs: milliseconds, elapsedMs: 101 }));
    mount({
      agentDevelopmentFixtures: { enabled: true },
      agentDevelopmentPerformance: { enabled: true, inspect, stall },
    });
    await waitUntilReady();

    const inspection = await send(request("dev.performance.inspect", {}, "performance-inspect"));
    expect(inspection.result).toMatchObject({
      native: {
        sentFrames: 10,
        mixDrops: { lateFrames: 23 },
        historyFileBytes: 123456,
        memory: { rustLiveBytes: 12544, timelineBufferBytes: null },
        historyWrites: {
          timelineBytes: 4097,
          spectrumBytes: 0,
          waveformBytes: 512,
          stereoMapBytes: 2048,
          vectorscopeBytes: 1024,
          otherBytes: 513,
        },
      },
      renderer: { animationFrame: { count: 20 } },
    });
    expect(inspect).toHaveBeenCalledOnce();

    const stalled = await send(
      request("dev.performance.stall", { milliseconds: 100 }, "performance-stall")
    );
    expect(stalled.result).toEqual({ requestedMs: 100, elapsedMs: 101 });
    expect(stall).toHaveBeenCalledWith(100);

    const arbitrary = await send(
      request(
        "dev.performance.stall",
        { milliseconds: 100, script: "arbitrary" },
        "performance-bad"
      )
    );
    expect(arbitrary.error.data.reason).toBe("invalidParams");

    cleanup();
    adapter.ready.mockClear();
    mount({
      agentDevelopmentFixtures: { enabled: false },
      agentDevelopmentPerformance: { enabled: false, inspect, stall },
    });
    await waitUntilReady();
    const unavailable = await send(
      request("dev.performance.inspect", {}, "performance-unavailable")
    );
    expect(unavailable.error.data.reason).toBe("methodNotFound");
  });

  it("describes and inspects the retained LIVE measurement without changing revision", async () => {
    const getLiveMeasurement = vi.fn(() => ({
      generation: 3,
      record: {
        generation: 3,
        sequence: 7,
        elapsedMs: 1200,
        receivedAtMs: Date.now(),
        loudnessLayout: "stereo",
        loudnessLayoutKnown: true,
        dialogueActive: false,
        audio: {
          peakDb: [-4, -5],
          rmsDb: [-18, -19],
          truePeakL: -3,
          truePeakR: -4,
          tpMax: -1,
          momentary: -18,
          shortTerm: -19,
          integrated: -20,
          mMax: -14,
          stMax: -16,
          lra: 5,
          correlation: -Infinity,
          sideToMidDb: -Infinity,
          vectorscopePairX: 0,
          vectorscopePairY: 1,
          dialogueIntegrated: -Infinity,
          dialogueLra: 0,
          dialoguePercent: null,
          dialogueActiveNow: false,
        },
      },
    }));
    mount({
      measurementContext: {
        getLiveMeasurement,
        getChannelLabels: () => ["Left", "Right"],
        liveState: "running",
        vectorscopeRequests: [],
        dialogueActive: false,
      },
    });
    await waitUntilReady();

    const description = await send(request("measurement.describe", {}, "measurement-describe"));
    const first = await send(request("measurement.inspect", {}, "measurement-first"));
    const second = await send(request("measurement.inspect", {}, "measurement-second"));

    expect(description.result).toMatchObject({
      revision: 0,
      schemaVersion: 2,
      source: "live",
      freshnessThresholdMs: 2000,
    });
    expect(first.result).toMatchObject({
      revision: 0,
      source: { kind: "live", state: "running", sessionGeneration: 3 },
      sample: { sequence: 7, elapsedMs: 1200, freshness: "fresh" },
      topology: { channelLabels: ["Left", "Right"] },
      levels: { channels: [{ peakDbfs: -4 }, { peakDbfs: -5 }] },
      stereo: {
        pair: { x: 0, y: 1, labels: ["Left", "Right"] },
        correlation: null,
        sideToMidDb: null,
      },
      dialogue: { active: false },
    });
    expect(first.result.unavailable["stereo.correlation"]).toBe("notReady");
    expect(second.result.revision).toBe(0);
    expect(getLiveMeasurement).toHaveBeenCalledTimes(2);
  });

  it("returns no-sample Measurement inspection as a successful query", async () => {
    mount({
      measurementContext: {
        getLiveMeasurement: () => ({ generation: 4, record: null }),
        liveState: "stopped",
      },
    });
    await waitUntilReady();
    const response = await send(request("measurement.inspect", {}, "measurement-empty"));
    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      revision: 0,
      source: { state: "stopped", sessionGeneration: 4 },
      sample: { sequence: null, freshness: "unavailable" },
    });
  });

  it("waits for a different published LIVE measurement outside the command queue", async () => {
    let live = { generation: 3, record: null };
    const listeners = new Set();
    const measurementContext = {
      getLiveMeasurement: () => live,
      subscribeLiveMeasurement: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getChannelLabels: () => ["Left", "Right"],
      liveState: "running",
      vectorscopeRequests: [],
      dialogueActive: false,
    };
    mount({ measurementContext });
    await waitUntilReady();

    const waitRequest = request(
      "measurement.wait",
      { afterGeneration: 3, timeoutMs: 1000 },
      "measurement-wait"
    );
    act(() => adapter.handler(waitRequest));
    const inspection = await send(request("measurement.inspect", {}, "inspect-during-measurement"));
    expect(inspection.result.sample.sequence).toBeNull();

    live = {
      generation: 3,
      record: {
        generation: 3,
        sequence: 1,
        elapsedMs: 10,
        receivedAtMs: Date.now(),
        loudnessLayout: "stereo",
        loudnessLayoutKnown: true,
        dialogueActive: false,
        audio: { peakDb: [-4, -5], rmsDb: [-18, -19] },
      },
    };
    act(() => {
      for (const listener of listeners) listener(live);
    });

    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === waitRequest.id)).toBe(true)
    );
    expect(
      adapter.responses.find(({ requestId }) => requestId === waitRequest.id).result
    ).toMatchObject({
      outcome: "sample",
      matchedImmediately: false,
      measurement: {
        revision: 0,
        source: { sessionGeneration: 3 },
        sample: { sequence: 1 },
      },
    });
  });

  it("does not satisfy measurement.wait with a generation clear that has no sample", async () => {
    let live = { generation: 2, record: null };
    const listeners = new Set();
    mount({
      measurementContext: {
        getLiveMeasurement: () => live,
        subscribeLiveMeasurement: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        liveState: "stopped",
      },
    });
    await waitUntilReady();
    const waitRequest = request(
      "measurement.wait",
      { afterGeneration: 2, timeoutMs: 100 },
      "measurement-clear"
    );
    act(() => adapter.handler(waitRequest));
    live = { generation: 3, record: null };
    act(() => {
      for (const listener of listeners) listener(live);
    });

    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === waitRequest.id)).toBe(true)
    );
    expect(
      adapter.responses.find(({ requestId }) => requestId === waitRequest.id).error
    ).toMatchObject({
      code: -32071,
      data: {
        reason: "timeout",
        details: {
          afterGeneration: 2,
          afterSequence: null,
          currentGeneration: 3,
          currentSequence: null,
          liveState: "stopped",
        },
      },
    });
  });

  it("returns immediately when the published measurement identity already differs", async () => {
    mount({
      measurementContext: {
        getLiveMeasurement: () => ({
          generation: 4,
          record: {
            generation: 4,
            sequence: 2,
            elapsedMs: 20,
            receivedAtMs: Date.now(),
            loudnessLayout: "mono",
            loudnessLayoutKnown: true,
            dialogueActive: false,
            audio: { peakDb: [-3], rmsDb: [-12] },
          },
        }),
        liveState: "running",
      },
    });
    await waitUntilReady();

    const response = await send(
      request(
        "measurement.wait",
        { afterGeneration: 3, afterSequence: 1, timeoutMs: 1000 },
        "measurement-immediate"
      )
    );
    expect(response.result).toMatchObject({
      outcome: "sample",
      matchedImmediately: true,
      measurement: {
        source: { sessionGeneration: 4 },
        sample: { sequence: 2 },
      },
    });
  });

  it("waits for bounded measurement predicates and resets a broken hold", async () => {
    const record = (sequence, integrated) => ({
      generation: 5,
      sequence,
      elapsedMs: sequence * 10,
      receivedAtMs: Date.now(),
      loudnessLayout: "stereo",
      loudnessLayoutKnown: true,
      dialogueActive: false,
      audio: { peakDb: [-12, -13], rmsDb: [-24, -25], integrated },
    });
    let live = { generation: 5, record: record(1, -20) };
    const listeners = new Set();
    mount({
      measurementContext: {
        getLiveMeasurement: () => live,
        subscribeLiveMeasurement: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        liveState: "running",
      },
    });
    await waitUntilReady();

    const immediate = await send(
      request(
        "measurement.waitUntil",
        {
          predicate: { kind: "metricAvailable", metric: "loudness.integratedLufs" },
          timeoutMs: 500,
        },
        "predicate-immediate"
      )
    );
    expect(immediate.result).toMatchObject({
      outcome: "condition",
      matchedImmediately: true,
      measurement: { sample: { sequence: 1 } },
    });

    const held = request(
      "measurement.waitUntil",
      {
        predicate: {
          kind: "metricThreshold",
          metric: "loudness.integratedLufs",
          operator: "atOrAbove",
          value: -24,
          holdMs: 80,
        },
        timeoutMs: 500,
      },
      "predicate-held"
    );
    act(() => adapter.handler(held));
    await new Promise((resolve) => setTimeout(resolve, 25));
    live = { generation: 5, record: record(2, -30) };
    act(() => {
      for (const listener of listeners) listener(live);
    });
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(adapter.responses.some(({ requestId }) => requestId === held.id)).toBe(false);

    live = { generation: 5, record: record(3, -20) };
    act(() => {
      for (const listener of listeners) listener(live);
    });
    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === held.id)).toBe(true)
    );
    expect(adapter.responses.find(({ requestId }) => requestId === held.id).result).toMatchObject({
      outcome: "condition",
      matchedImmediately: false,
      measurement: { sample: { sequence: 3 } },
    });
  });

  it("waits outside the command queue until the global revision changes", async () => {
    const view = mount();
    await waitUntilReady();
    const waitRequest = request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, "wait-change");
    act(() => adapter.handler(waitRequest));

    const inspected = await send(request("app.inspect", {}, "inspect-during-wait"));
    expect(inspected.result.revision).toBe(0);
    act(() => view.store.setTree({ type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" }));
    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === "wait-change")).toBe(true)
    );
    expect(adapter.responses.find(({ requestId }) => requestId === "wait-change").result).toEqual({
      outcome: "changed",
      matchedImmediately: false,
      revision: 1,
    });
    expect(
      adapter.responses.find(({ requestId }) => requestId === "wait-change").result
    ).toMatchObject(goldenResult("wait.changed"));
  });

  it("releases a revision waiter immediately when its client disconnects", async () => {
    mount();
    await waitUntilReady();
    act(() => adapter.handler(request("app.wait", { afterRevision: 0, timeoutMs: 100 }, "gone")));
    act(() => adapter.handler({ type: "cancel", requestId: "gone" }));

    for (let index = 0; index < 4; index += 1) {
      act(() =>
        adapter.handler(
          request("app.wait", { afterRevision: 0, timeoutMs: 100 }, `remaining-${index}`)
        )
      );
    }

    await waitFor(() =>
      expect(
        adapter.responses.filter(({ requestId }) => requestId.startsWith("remaining-"))
      ).toHaveLength(4)
    );
    expect(adapter.responses.find(({ requestId }) => requestId === "gone")).toBeUndefined();
    expect(
      adapter.responses.filter(({ requestId }) => requestId.startsWith("remaining-"))
    ).toSatisfy((responses) => responses.every(({ error }) => error?.data?.reason === "timeout"));
  });

  it("refuses a fifth concurrent revision waiter with waitLimitReached", async () => {
    mount();
    await waitUntilReady();
    for (let index = 0; index < 4; index += 1) {
      act(() =>
        adapter.handler(
          request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, `active-${index}`)
        )
      );
    }

    const response = await send(
      request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, "over-limit")
    );

    expect(response.error).toMatchObject({
      code: -32070,
      data: { reason: "waitLimitReached" },
    });
  });

  it("shares the four-request limit between revision and measurement waits", async () => {
    mount({
      measurementContext: {
        getLiveMeasurement: () => ({ generation: 0, record: null }),
        subscribeLiveMeasurement: () => () => {},
        liveState: "stopped",
      },
    });
    await waitUntilReady();
    for (let index = 0; index < 3; index += 1) {
      act(() =>
        adapter.handler(
          request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, `shared-app-${index}`)
        )
      );
    }
    act(() =>
      adapter.handler(
        request("measurement.wait", { afterGeneration: 0, timeoutMs: 1000 }, "shared-measurement")
      )
    );

    const response = await send(
      request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, "shared-over-limit")
    );
    expect(response.error).toMatchObject({
      code: -32070,
      data: { reason: "waitLimitReached" },
    });
  });

  it("returns a timeout error with the current global revision", async () => {
    mount();
    await waitUntilReady();
    const response = await send(
      request("app.wait", { afterRevision: 0, timeoutMs: 100 }, "wait-timeout")
    );
    expect(response.error).toMatchObject({
      code: -32071,
      data: {
        reason: "timeout",
        details: { afterRevision: 0, currentRevision: 0 },
      },
    });
  });

  it("fails one command instead of the channel when a commit is never observed", async () => {
    // A settlement predicate that never matches used to hang forever, and because commands share
    // one serialized queue every later command hung behind it - the control channel was dead until
    // the app restarted. The backstop turns that into a single stated failure.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // Resolves without ever moving Dock state, so the settlement can never match.
      mount({ executeAgentDock: vi.fn(async () => {}) });
      await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));

      act(() => adapter.handler(request("dock.enter", { edge: "top" }, "dock-stuck")));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });

      const response = adapter.responses.find(({ requestId }) => requestId === "dock-stuck");
      expect(response?.error).toMatchObject({
        code: -32031,
        data: { reason: "commitNotObserved", details: { stateCommitted: true } },
      });

      // The queue moved on rather than staying blocked behind it.
      act(() => adapter.handler(request("app.inspect", {}, "after-stuck")));
      await vi.waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === "after-stuck")).toBe(true)
      );
      const after = adapter.responses.find(({ requestId }) => requestId === "after-stuck");
      expect(after.error).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails one command instead of the channel when execution never settles", async () => {
    // Settlement is bounded, but the business function a mutation awaits before it was not. A LIVE
    // stop from the error state returned a promise that never settled, and every later command hung
    // behind it in the serialized queue until the app restarted.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const inspectRevision = async (id) => {
      act(() => adapter.handler(request("app.inspect", {}, id)));
      await vi.waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === id)).toBe(true)
      );
      const response = adapter.responses.find(({ requestId }) => requestId === id);
      expect(response.error).toBeUndefined();
      return response.result.revision;
    };
    try {
      const hung = createDeferred();
      const view = mount({ executeAgentDock: vi.fn(() => hung.promise) });
      await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));

      act(() => adapter.handler(request("dock.enter", { edge: "top" }, "dock-hung")));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });

      const response = adapter.responses.find(({ requestId }) => requestId === "dock-hung");
      expect(response?.error).toMatchObject({
        code: -32032,
        data: { reason: "requestNotSettled", details: { method: "dock.enter" } },
      });

      // The queue moved on, and the abandoned request's revision batch no longer swallows the
      // revision bumps of changes made outside Agent Control.
      const initial = await inspectRevision("after-hung");
      act(() => view.store.setTree({ type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" }));
      const first = await inspectRevision("after-first-change");
      act(() => view.store.setTree({ type: "leaf", tabs: ["waveform"], activeTab: "waveform" }));
      const second = await inspectRevision("after-second-change");
      expect(first).toBeGreaterThan(initial);
      expect(second).toBeGreaterThan(first);

      // Let the abandoned command reach its settlement wait, so unmounting rejects a handled promise.
      await act(async () => hung.resolve());
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels timed-out File preparation and refuses a late start", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const probe = createDeferred();
      const cancel = vi.fn();
      const start = vi.fn();
      const executeAgentTransport = vi.fn(async (_method, _params, guardFileEntry, signal) => {
        signal.addEventListener("abort", cancel, { once: true });
        await probe.promise;
        guardFileEntry(true);
        start();
      });
      mount({ executeAgentTransport });
      await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));
      act(() =>
        adapter.handler(
          request(
            "transport.file.analyze",
            { path: "/audio/slow.wav", expectedRevision: 0 },
            "slow-file-probe"
          )
        )
      );
      await act(async () => vi.advanceTimersByTimeAsync(8_100));

      expect(
        adapter.responses.find(({ requestId }) => requestId === "slow-file-probe")?.error.data
          .reason
      ).toBe("requestNotSettled");
      expect(cancel).toHaveBeenCalledOnce();
      await act(async () => probe.resolve());
      expect(start).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks revision at the queue head before compiling or mutating", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    act(() => view.store.setTree({ type: "leaf", tabs: ["stats"], activeTab: "stats" }));

    const response = await send(
      request(
        "workspace.applyLayout",
        {
          expectedRevision: 0,
          layout: { type: "panel", key: "new", moduleId: "spectrum" },
        },
        "stale"
      )
    );

    expect(response.error).toMatchObject({
      code: -32004,
      data: expect.objectContaining({ reason: "revisionConflict" }),
    });
    expect(view.store.state.tree).toEqual({
      type: "leaf",
      tabs: ["stats"],
      activeTab: "stats",
    });
    expect(flush).not.toHaveBeenCalled();
  });

  it("reports the committed revision when persistence fails", async () => {
    const flush = vi.fn(async () => {
      throw new Error("disk full");
    });
    mount({ flush });
    await waitUntilReady();
    const response = await send(
      request(
        "workspace.applyLayout",
        { layout: { type: "panel", panelId: "spectrum" } },
        "failed-flush"
      )
    );
    expect(response.error).toMatchObject({
      code: -32030,
      data: {
        reason: "persistenceFailed",
        details: { stateCommitted: true, revision: 1 },
      },
    });
    expect(response).not.toHaveProperty("result");
  });

  it("serializes requests and never sends a late response after unmount", async () => {
    /** @type {(value?: unknown) => void} */
    let releaseFlush;
    const flush = vi.fn(() => new Promise((resolve) => (releaseFlush = resolve)));
    const view = mount({ flush });
    await waitUntilReady();

    act(() => {
      adapter.handler(
        request(
          "workspace.applyLayout",
          { layout: { type: "panel", panelId: "spectrum" } },
          "first"
        )
      );
      adapter.handler(request("app.inspect", {}, "second"));
    });
    await waitFor(() => expect(releaseFlush).toBeTypeOf("function"));
    expect(adapter.responses).toHaveLength(0);

    view.unmount();
    releaseFlush();
    await Promise.resolve();
    await Promise.resolve();
    expect(adapter.responses).toHaveLength(0);
  });
});
