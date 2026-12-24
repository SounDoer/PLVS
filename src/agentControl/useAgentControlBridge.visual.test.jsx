/** @vitest-environment jsdom */
import {
  adapter,
  dock,
  defaultView,
  request,
  mount,
  waitUntilReady,
  send,
  createDeferred,
  visualControl,
} from "./agentControlBridgeTestHarness.jsx";
import { describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";

describe("useAgentControlBridge", () => {
  describe("Visual Capture", () => {
    it("describes runtime availability and returns screenshot metadata without mutating state", async () => {
      const visual = visualControl();
      const measurementContext = {
        getLiveMeasurement: () => ({ generation: 7, record: { sequence: 412 } }),
      };
      const view = mount({ agentVisual: visual, measurementContext });
      await waitUntilReady();
      const beforeWorkspace = view.store.state;

      const capabilities = await send(request("app.capabilities", {}, "visual-capabilities"));
      expect(capabilities.result.features.visual).toEqual({ screenshot: true, recording: false });
      expect(capabilities.result.methods).toEqual(
        expect.arrayContaining(["visual.describe", "visual.screenshot"])
      );
      const described = await send(request("visual.describe", {}, "visual-describe"));
      expect(described.result).toMatchObject({
        revision: 0,
        platform: "windows",
        screenshot: { available: true, format: "png" },
        recording: { available: false },
        runtime: {
          windowForm: "normal",
          availableScreenshotTargets: ["main", "workspace", "panel", "named"],
        },
      });

      const screenshot = await send(
        request(
          "visual.screenshot",
          {
            target: { kind: "workspace" },
            expectedRevision: 0,
            expectedUiGeneration: 0,
          },
          "visual-shot"
        )
      );
      expect(visual.settle).toHaveBeenCalledWith(
        { kind: "workspace" },
        expect.objectContaining({
          expectedRevision: 0,
          expectedUiGeneration: 0,
          getUiGeneration: expect.any(Function),
          signal: expect.any(AbortSignal),
        })
      );
      expect(visual.captureScreenshot).toHaveBeenCalledWith({
        windowLabel: "main",
        rect: { x: 10, y: 20, width: 300, height: 200 },
        viewport: { width: 800, height: 600 },
        devicePixelRatio: 1.25,
      });
      expect(screenshot.result).toMatchObject({
        revision: 0,
        uiGeneration: 0,
        measurement: { generation: 7, sequence: 412 },
        artifact: { artifactId: "art-1", kind: "screenshot", mediaType: "image/png" },
        target: { kind: "workspace" },
      });
      expect(view.store.state).toBe(beforeWorkspace);
      const after = await send(request("app.capabilities", {}, "visual-after"));
      expect(after.result.revision).toBe(0);
    });

    it("captures only a negotiated display on the observed connection without revealing a window", async () => {
      const target = { kind: "hardwareDisplay" };
      const status = {
        state: "connected",
        connectionId: 42,
        hello: { screenshot: false },
        trialId: null,
      };
      const captureDisplayScreenshot = vi.fn().mockResolvedValue({ width: 1024, height: 600 });
      const visual = visualControl({
        getHardwareDisplayInfo: async () => ({ status }),
        captureDisplayScreenshot,
      });
      visual.platformCapabilities.screenshot.targets.push(target.kind);
      mount({ agentVisual: visual });
      await waitUntilReady();
      const shot = (params, id) => send(request("visual.screenshot", { target, ...params }, id));
      const old = await send(request("visual.describe", {}, "old-description"));
      expect(old.result.runtime.availableScreenshotTargets).not.toContain(target.kind);
      expect((await shot({}, "old")).error.data.reason).toBe("targetUnavailable");
      status.hello.screenshot = true;
      status.trialId = "pending";
      expect((await shot({}, "trial")).error.data.reason).toBe("targetUnavailable");
      status.trialId = null;
      const description = await send(request("visual.describe", {}, "supported"));
      expect(description.result.runtime.availableScreenshotTargets).toContain(target.kind);
      expect((await shot({ expectedRevision: 8 }, "stale")).error.data.reason).toBe(
        "revisionConflict"
      );
      expect((await shot({ expectedUiGeneration: 8 }, "stale-ui")).error.data.reason).toBe(
        "uiGenerationConflict"
      );
      expect(captureDisplayScreenshot).not.toHaveBeenCalled();
      expect((await shot({ expectedRevision: 0 }, "ok")).result).toMatchObject({
        target,
        artifact: { width: 1024, height: 600 },
      });
      expect(captureDisplayScreenshot).toHaveBeenCalledWith(42);
      status.state = "disconnected";
      const disconnected = await send(request("visual.describe", {}, "disconnected"));
      expect(disconnected.result.runtime.availableScreenshotTargets).not.toContain(target.kind);
      expect((await shot({}, "lost")).error.data.reason).toBe("targetUnavailable");
      expect(captureDisplayScreenshot).toHaveBeenCalledTimes(1);
      expect(visual.settle).not.toHaveBeenCalled();
      expect(visual.captureScreenshot).not.toHaveBeenCalled();
    });

    it("rejects a currently unavailable semantic target before settlement", async () => {
      const visual = visualControl({
        getRuntime: () => ({
          windowForm: "dock",
          sourceMode: "live",
          availableScreenshotTargets: ["main"],
          availableAudioSources: ["none"],
        }),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();

      const response = await send(
        request("visual.screenshot", { target: { kind: "workspace" } }, "visual-unavailable")
      );

      expect(response.error).toMatchObject({ data: { reason: "targetUnavailable" } });
      expect(visual.settle).not.toHaveBeenCalled();
      expect(visual.captureScreenshot).not.toHaveBeenCalled();
    });

    it.each([
      ["panelNotFound", "settle"],
      ["panelNotVisible", "settle"],
      ["revisionConflict", "settle"],
      ["uiGenerationConflict", "settle"],
      ["renderNotSettled", "settle"],
      ["captureFailed", "capture"],
      ["artifactWriteFailed", "capture"],
    ])("maps %s to a stable public failure without an artifact", async (reason, stage) => {
      const visual = visualControl();
      if (stage === "settle") {
        visual.settle.mockRejectedValueOnce({ reason });
      } else {
        visual.captureScreenshot.mockRejectedValueOnce({ reason });
      }
      mount({ agentVisual: visual });
      await waitUntilReady();
      const response = await send(
        request("visual.screenshot", { target: { kind: "main" } }, `visual-${reason}`)
      );
      expect(response.error).toMatchObject({ data: { reason } });
      if (stage === "settle") expect(visual.captureScreenshot).not.toHaveBeenCalled();
    });

    it("keeps screenshot work outside the mutation queue and rejects a concurrent capture", async () => {
      const firstSettlement = createDeferred();
      const visual = visualControl({ settle: vi.fn(() => firstSettlement.promise) });
      mount({ agentVisual: visual });
      await waitUntilReady();

      act(() =>
        adapter.handler(request("visual.screenshot", { target: { kind: "main" } }, "visual-first"))
      );
      await waitFor(() => expect(visual.settle).toHaveBeenCalledTimes(1));
      const busy = await send(
        request("visual.screenshot", { target: { kind: "workspace" } }, "visual-busy")
      );
      expect(busy.error).toMatchObject({ data: { reason: "captureBusy" } });

      const inspection = await send(request("app.inspect", {}, "during-visual"));
      expect(inspection.result.revision).toBe(0);

      firstSettlement.resolve({
        windowLabel: "main",
        rect: { x: 0, y: 0, width: 800, height: 600 },
        viewport: { width: 800, height: 600 },
        devicePixelRatio: 1,
        revision: 0,
      });
      await waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === "visual-first")).toBe(true)
      );
    });

    it("cancels an owned screenshot settlement when the bridge unmounts", async () => {
      /** @type {any} */
      let observedSignal;
      const visual = visualControl({
        settle: vi.fn((_target, { signal }) => {
          observedSignal = signal;
          return new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject({ reason: "captureFailed" }), {
              once: true,
            });
          });
        }),
      });
      const view = mount({ agentVisual: visual });
      await waitUntilReady();
      act(() =>
        adapter.handler(
          request("visual.screenshot", { target: { kind: "main" } }, "visual-unmount")
        )
      );
      await waitFor(() => expect(observedSignal).toBeInstanceOf(AbortSignal));
      view.unmount();
      expect(observedSignal.aborted).toBe(true);
      expect(visual.captureScreenshot).not.toHaveBeenCalled();
    });

    it("defaults Live recording to measured source and forwards resize privately", async () => {
      const recordingId = `rec-${"a".repeat(32)}`;
      let publishGeometry;
      const visual = visualControl({
        platformCapabilities: {
          platform: "windows",
          screenshot: { available: true, targets: ["main", "workspace"] },
          recording: {
            available: true,
            targets: ["main", "workspace"],
            audioSources: ["none", "measuredSource"],
            cursorModes: ["none", "visible"],
          },
        },
        subscribe: vi.fn((_target, onGeometry) => {
          publishGeometry = onGeometry;
          return vi.fn();
        }),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();

      const capabilities = await send(request("app.capabilities", {}, "recording-capabilities"));
      expect(capabilities.result.features.visual.recording).toBe(true);
      expect(capabilities.result.methods).toEqual(
        expect.arrayContaining([
          "visual.recording.start",
          "visual.recording.inspect",
          "visual.recording.wait",
          "visual.recording.stop",
        ])
      );
      const response = await send(
        request(
          "visual.recording.start",
          { target: { kind: "workspace" }, fps: 30, maxDurationSeconds: 5 },
          "recording-start"
        )
      );
      expect(visual.startRecording).toHaveBeenCalledWith({
        windowLabel: "main",
        rect: { x: 10, y: 20, width: 300, height: 200 },
        viewport: { width: 800, height: 600 },
        devicePixelRatio: 1.25,
        fps: 30,
        maxDurationSeconds: 5,
        audio: "measuredSource",
        cursor: "none",
        sourceMode: "live",
        audioState: "liveStopped",
        screenRegion: false,
      });
      expect(response.result.recording).toMatchObject({
        recordingId,
        state: "recording",
        target: { kind: "workspace" },
        startedRevision: 0,
        audio: { source: "measuredSource" },
      });
      act(() =>
        publishGeometry({
          rect: { x: 1, y: 2, width: 400, height: 300 },
          viewport: { width: 900, height: 700 },
        })
      );
      await waitFor(() =>
        expect(visual.updateRecordingGeometry).toHaveBeenCalledWith({
          recordingId,
          rect: { x: 1, y: 2, width: 400, height: 300 },
          viewport: { width: 900, height: 700 },
        })
      );
      expect(visual.setRecordingState).toHaveBeenCalledWith("recording");
    });

    it("keeps a hidden indicator suppressed through polling, inspect and stop, then defaults back to visible", async () => {
      const visual = visualControl({
        platformCapabilities: {
          platform: "windows",
          screenshot: { available: true, targets: ["main"] },
          recording: {
            available: true,
            targets: ["main"],
            audioSources: ["none", "measuredSource"],
            cursorModes: ["none", "visible"],
          },
        },
      });
      const mounted = mount({ agentVisual: visual });
      await waitUntilReady();
      const started = await send(
        request(
          "visual.recording.start",
          {
            target: { kind: "main" },
            indicator: "hidden",
          },
          "hidden-start"
        )
      );
      expect(started.result.recording).toMatchObject({ state: "recording", indicator: "hidden" });
      const recordingId = started.result.recording.recordingId;
      await waitFor(() => expect(visual.inspectRecording).toHaveBeenCalled());
      const inspected = await send(
        request("visual.recording.inspect", { recordingId }, "hidden-inspect")
      );
      expect(inspected.result.recording).toMatchObject({ state: "recording", indicator: "hidden" });
      visual.inspectRecording.mockResolvedValue({
        recordingId,
        state: "completed",
        durationMs: 100,
        capturedFrames: 3,
        droppedFrames: 0,
        bytes: 1000,
      });
      const stopped = await send(request("visual.recording.stop", { recordingId }, "hidden-stop"));
      expect(stopped.result.recording).toMatchObject({ state: "completed", indicator: "hidden" });
      expect(visual.setRecordingState.mock.calls.every(([state]) => state === null)).toBe(true);
      const nextId = `rec-${"d".repeat(32)}`;
      const nativeStart = await visual.startRecording.mock.results[0].value;
      visual.startRecording.mockResolvedValueOnce({ ...nativeStart, recordingId: nextId });
      const next = await send(
        request(
          "visual.recording.start",
          {
            target: { kind: "main" },
          },
          "visible-next"
        )
      );
      expect(next.result.recording.indicator).toBe("visible");
      expect(visual.setRecordingState).toHaveBeenLastCalledWith("recording");
      visual.stopRecording.mockClear();
      mounted.unmount();
      expect(visual.stopRecording).toHaveBeenCalledExactlyOnceWith(nextId);
    });

    it("defaults File recording to none and rejects explicit measured-source audio", async () => {
      const visual = visualControl({
        platformCapabilities: {
          platform: "windows",
          screenshot: { available: true, targets: ["main"] },
          recording: {
            available: true,
            targets: ["main"],
            audioSources: ["none", "measuredSource"],
            cursorModes: ["none", "visible"],
          },
        },
        getRuntime: () => ({
          windowForm: "normal",
          sourceMode: "file",
          availableScreenshotTargets: ["main"],
          availableAudioSources: ["none"],
        }),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();

      const started = await send(
        request(
          "visual.recording.start",
          { target: { kind: "main" }, cursor: "visible" },
          "file-default-audio"
        )
      );
      expect(started.result.recording.audio).toEqual({ source: "none" });
      expect(visual.startRecording).toHaveBeenCalledWith(
        expect.objectContaining({
          audio: "none",
          cursor: "visible",
          sourceMode: "file",
          audioState: "sourceModeFile",
        })
      );

      visual.startRecording.mockClear();
      const rejected = await send(
        request(
          "visual.recording.start",
          { target: { kind: "main" }, audio: "measuredSource" },
          "file-measured-audio"
        )
      );
      expect(rejected.error).toMatchObject({ data: { reason: "audioUnavailable" } });
      expect(visual.startRecording).not.toHaveBeenCalled();
    });

    it("falls back to silent Live recording when the platform has no measured audio", async () => {
      const visual = visualControl({
        platformCapabilities: {
          platform: "macos",
          screenshot: { available: true, targets: ["main"] },
          recording: {
            available: true,
            targets: ["main"],
            audioSources: ["none"],
            cursorModes: ["none", "visible"],
          },
        },
        getRuntime: () => ({
          windowForm: "normal",
          sourceMode: "live",
          availableScreenshotTargets: ["main"],
          availableAudioSources: ["none"],
        }),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();

      const response = await send(
        request("visual.recording.start", { target: { kind: "main" } }, "mac-silent-default")
      );
      expect(response.result.recording.audio).toEqual({ source: "none" });
      expect(visual.startRecording).toHaveBeenCalledWith(
        expect.objectContaining({ audio: "none", sourceMode: "live" })
      );
    });

    it("keeps recording wait outside the mutation queue and returns terminal correlation metadata", async () => {
      const recordingId = `rec-${"b".repeat(32)}`;
      const inspected = createDeferred();
      const visual = visualControl({
        platformCapabilities: {
          platform: "windows",
          screenshot: { available: true, targets: ["main"] },
          recording: {
            available: true,
            targets: ["main"],
            audioSources: ["none"],
            cursorModes: ["none", "visible"],
          },
        },
        inspectRecording: vi.fn(() => inspected.promise),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();
      act(() =>
        adapter.handler(
          request("visual.recording.wait", { recordingId, timeoutMs: 1000 }, "recording-wait")
        )
      );
      await waitFor(() => expect(visual.inspectRecording).toHaveBeenCalled());
      const inspection = await send(request("app.inspect", {}, "during-recording-wait"));
      expect(inspection.result.revision).toBe(0);
      inspected.resolve({ recordingId, state: "completed", artifact: { artifactId: "art-2" } });
      await waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === "recording-wait")).toBe(true)
      );
      const response = adapter.responses.find(({ requestId }) => requestId === "recording-wait");
      expect(response.result).toMatchObject({
        outcome: "terminal",
        revision: 0,
        recording: { recordingId, state: "completed", endedRevision: 0 },
      });
      expect(visual.setRecordingState).not.toHaveBeenCalled();
    });

    it("requests idempotent stop and returns the finalized recording", async () => {
      const recordingId = `rec-${"c".repeat(32)}`;
      const visual = visualControl({
        platformCapabilities: {
          platform: "windows",
          screenshot: { available: true, targets: ["main"] },
          recording: {
            available: true,
            targets: ["main"],
            audioSources: ["none"],
            cursorModes: ["none", "visible"],
          },
        },
        inspectRecording: vi.fn(async () => ({
          recordingId,
          state: "completed",
          artifact: { artifactId: "art-3" },
        })),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();
      const response = await send(
        request("visual.recording.stop", { recordingId }, "recording-stop")
      );
      expect(visual.stopRecording).toHaveBeenCalledWith(recordingId);
      expect(response.result.recording).toMatchObject({
        recordingId,
        state: "completed",
        endedRevision: 0,
      });
    });
  });

  it("describes, inspects, dry-runs, and commits the focused View resource", async () => {
    const flush = vi.fn(async () => {});
    mount({ flush, presets: { activeId: "preset-1", dirty: false } });
    await waitUntilReady();

    const described = await send(request("view.describe", {}, "view-describe"));
    expect(described.result).toMatchObject({
      revision: 0,
      view: defaultView,
      runtime: { windowPresentation: { state: "active", owner: "view" } },
      availability: { glassEnabled: { writable: false, reason: "platformUnsupported" } },
      schema: { surfaceOpacity: { type: "integer", minimum: 0, maximum: 100 } },
    });

    const dryRun = await send(
      request(
        "view.update",
        { patch: { pinned: true, focusView: { compactPanels: true } }, dryRun: true },
        "view-dry-run"
      )
    );
    expect(dryRun.result).toMatchObject({
      dryRun: true,
      revision: 0,
      changed: true,
      effects: ["panelPresentation", "alwaysOnTop", "compactPanels"],
      state: {
        view: { pinned: true, focusView: { compactPanels: true } },
        preset: { activeId: "preset-1", dirty: true },
      },
    });
    const unchanged = await send(request("view.inspect", {}, "view-after-dry-run"));
    expect(unchanged.result).toMatchObject({ revision: 0, view: defaultView });

    const committed = await send(
      request("view.update", { patch: { pinned: true, surfaceOpacity: 82 } }, "view-update")
    );
    expect(committed.error).toBeUndefined();
    expect(committed.result).toMatchObject({
      dryRun: false,
      revision: 1,
      changed: true,
      effects: ["alwaysOnTop", "surfaceOpacity"],
      state: {
        view: { pinned: true, surfaceOpacity: 82 },
        preset: { activeId: "preset-1", dirty: true },
      },
    });
    expect(flush).toHaveBeenCalledTimes(1);
    const inspected = await send(request("view.inspect", {}, "view-after-update"));
    expect(inspected.result).toMatchObject({
      revision: 1,
      view: { pinned: true, surfaceOpacity: 82 },
    });
  });

  it("enforces View validation and platform availability before applying", async () => {
    const applyAgentView = vi.fn();
    mount({ applyAgentView });
    await waitUntilReady();

    const invalid = await send(
      request("view.update", { patch: { surfaceOpacity: 80.5 } }, "view-invalid")
    );
    expect(invalid.error).toMatchObject({
      code: -32602,
      data: {
        reason: "invalidView",
        details: { issues: [{ code: "invalidRange", path: "$.surfaceOpacity" }] },
      },
    });
    const unavailable = await send(
      request("view.update", { patch: { glassEnabled: true } }, "view-unavailable")
    );
    expect(unavailable.error).toMatchObject({
      code: -32012,
      data: { reason: "controlUnavailable", details: { reason: "platformUnsupported" } },
    });
    expect(applyAgentView).not.toHaveBeenCalled();
  });

  it("allows View reset to clear stale Glass state on an unsupported platform", async () => {
    mount({ agentView: { ...defaultView, pinned: true, glassEnabled: true } });
    await waitUntilReady();
    const response = await send(request("view.reset", {}, "view-reset"));
    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      revision: 1,
      changed: true,
      state: { view: defaultView },
    });
  });

  it("reports View native application failure without committing public state", async () => {
    const failure = Object.assign(new Error("native failed"), {
      rollback: "completed",
      partial: false,
      changed: [],
    });
    mount({ applyAgentView: vi.fn(async () => Promise.reject(failure)) });
    await waitUntilReady();
    const response = await send(
      request("view.update", { patch: { pinned: true } }, "view-native-failure")
    );
    expect(response.error).toMatchObject({
      code: -32050,
      data: {
        reason: "applicationFailed",
        details: { partial: false, rollback: "completed", changed: [], revision: 0 },
      },
    });
    const inspected = await send(request("view.inspect", {}, "view-after-native-failure"));
    expect(inspected.result).toMatchObject({ revision: 0, view: defaultView });
  });

  it("inspects and describes Dock against the Workspace revision", async () => {
    mount();
    await waitUntilReady();
    const inspected = await send(request("dock.inspect", {}, "dock-inspect"));
    const described = await send(request("dock.describe", {}, "dock-describe"));
    expect(inspected.result).toMatchObject({
      revision: 0,
      supported: true,
      enabled: false,
      panels: [{ id: "waveform", moduleId: "waveform" }],
    });
    expect(inspected.result).not.toHaveProperty("presetsRevision");
    expect(described.result).toMatchObject({
      revision: 0,
      supported: true,
      height: { min: 68, max: 4294967295 },
    });
  });

  it("reads, describes and preserves the Dock Loudness reference layer under a reference", async () => {
    // The Dock handlers used to pass the bare Dock context, which never carried the active
    // profile's reference, so `ref` was dropped from every read and could not be written.
    mount({
      hasLoudnessReference: true,
      agentDock: {
        ...dock,
        panelsById: { loudness: { id: "loudness", moduleId: "loudness" } },
        panelOrder: ["loudness"],
        controlsByPanelId: {
          loudness: {
            loudnessHistoryVisibleLayerIds: ["momentary", "shortTerm", "ref"],
            loudnessYMinDb: -64,
            loudnessYMaxDb: 0,
            showReadouts: false,
          },
        },
      },
    });
    await waitUntilReady();

    const inspected = await send(request("dock.inspect", {}, "dock-reference-inspect"));
    expect(inspected.result.panels[0].controls.layers).toEqual([
      "momentary",
      "shortTerm",
      "reference",
    ]);

    const described = await send(
      request("dock.panel.describe", { panelId: "loudness" }, "dock-reference-describe")
    );
    expect(described.result.schema.layers.options).toContain("reference");

    const applied = await send(
      request(
        "dock.layout.apply",
        { layout: { panels: [{ panelId: "loudness", controls: {} }] }, dryRun: true },
        "dock-reference-layout"
      )
    );
    expect(applied.result.state.dock.panels[0].controls.layers).toContain("reference");
  });

  it("refreshes monitor discovery and rejects removed monitors without committing", async () => {
    let monitors = [{ id: "old", name: "Old" }];
    const readMonitorInventory = vi.fn(async () => ({ monitors, monitorInventoryReady: true }));
    const executeDock = vi.fn();
    const flush = vi.fn();
    mount({ agentDockContext: { readMonitorInventory }, executeAgentDock: executeDock, flush });
    await waitUntilReady();
    expect((await send(request("dock.describe", {}, "monitor-before"))).result.monitors).toEqual(
      monitors
    );
    monitors = [{ id: "new", name: "New" }];
    expect((await send(request("dock.describe", {}, "monitor-after"))).result.monitors).toEqual(
      monitors
    );
    const missing = await send(request("dock.enter", { monitor: "old" }, "removed-monitor"));
    expect(missing.error.data.reason).toBe("monitorNotFound");
    const preview = await send(
      request("dock.enter", { monitor: "new", dryRun: true }, "new-monitor")
    );
    expect(preview.result.state.dock.monitor).toBe("new");
    expect(preview.result.revision).toBe(0);
    expect(readMonitorInventory).toHaveBeenCalledTimes(4);
    expect(executeDock).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("fails a monitor read before mutation and retries it on the next request", async () => {
    const readMonitorInventory = vi
      .fn()
      .mockRejectedValueOnce(new Error("display service unavailable"))
      .mockResolvedValue({ monitors: [{ id: "new", name: "New" }], monitorInventoryReady: true });
    const executeDock = vi.fn();
    const flush = vi.fn();
    mount({ agentDockContext: { readMonitorInventory }, executeAgentDock: executeDock, flush });
    await waitUntilReady();
    const failed = await send(request("dock.enter", { monitor: "new" }, "inventory-failure"));
    expect(failed.error.data.reason).toBe("commandFailed");
    expect(executeDock).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
    const retried = await send(
      request("dock.enter", { monitor: "new", dryRun: true }, "inventory-retry")
    );
    expect(retried.result.state.dock.monitor).toBe("new");
    expect(retried.result.revision).toBe(0);
  });

  it("preserves the monitorNotFound reason from Dock validation", async () => {
    mount({
      agentDockContext: {
        monitors: [{ id: "monitor-1", name: "Display 1" }],
        monitorInventoryReady: true,
      },
    });
    await waitUntilReady();

    const response = await send(
      request("dock.enter", { monitor: "missing" }, "dock-monitor-missing")
    );

    expect(response.error).toMatchObject({
      data: {
        reason: "monitorNotFound",
        details: { issues: [expect.objectContaining({ code: "monitorNotFound" })] },
      },
    });
  });

  it("atomically replaces the Dock layout and settles on Workspace revision", async () => {
    mount();
    await waitUntilReady();
    const response = await send(
      request(
        "dock.layout.apply",
        { layout: { panels: [{ key: "meter", moduleId: "levelMeter", controls: {} }] } },
        "dock-layout"
      )
    );
    expect(response.result).toMatchObject({
      revision: 1,
      dryRun: false,
      changed: true,
      createdPanels: { meter: "levelMeter" },
      state: {
        dock: { panels: [{ id: "levelMeter", moduleId: "levelMeter" }] },
        preset: { activeId: null, dirty: false },
      },
    });
    expect(response.result).not.toHaveProperty("dock");
    expect(response.result).not.toHaveProperty("preset");
  });

  it("truthfully previews and no-ops Dock mutations", async () => {
    const executeDock = vi.fn(async () => {});
    const flush = vi.fn(async () => {});
    mount({ executeAgentDock: executeDock, flush });
    await waitUntilReady();

    const noOp = await send(request("dock.exit", {}, "dock-exit-no-op"));
    const dryRun = await send(request("dock.enter", { dryRun: true }, "dock-enter-dry-run"));

    expect(noOp.result).toMatchObject({
      revision: 0,
      dryRun: false,
      changed: false,
      state: { dock: { enabled: false } },
    });
    expect(dryRun.result).toMatchObject({
      revision: 0,
      dryRun: true,
      changed: true,
      state: { dock: { enabled: true } },
    });
    expect(executeDock).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("settles Dock entry on the native overlay fallback", async () => {
    mount({
      agentDock: { ...dock, enabled: false, reserveSpace: true },
      resolveAgentDock: (projected) => ({ ...projected, reserveSpace: false }),
    });
    await waitUntilReady();

    const response = await send(
      request("dock.enter", { edge: "top", reserveSpace: true }, "dock-overlay-fallback")
    );

    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      changed: true,
      warnings: [{ code: "dockReservationConflict", requested: true, effective: false }],
      state: { dock: { enabled: true, edge: "top", reserveSpace: false } },
    });
  });

  it("reports the observable Dock state when native execution fails", async () => {
    mount({ executeAgentDock: vi.fn(async () => Promise.reject(new Error("native refused"))) });
    await waitUntilReady();

    const transportChanged = await send(
      request("transport.source.file", { expectedRevision: 0 }, "transport-before-dock-failure")
    );
    expect(transportChanged.result.revision).toBe(1);

    const response = await send(
      request("dock.enter", { expectedRevision: 1 }, "dock-native-failure")
    );

    expect(response.error).toMatchObject({
      code: -32050,
      data: {
        reason: "applicationFailed",
        details: {
          stage: "execution",
          partial: false,
          changed: ["dock.enabled"],
          revision: 1,
          dock: { enabled: false },
        },
      },
    });
  });

  it("reports a committed Dock mutation when persistence fails", async () => {
    const flush = vi.fn(async () => Promise.reject(new Error("disk full")));
    mount({ flush });
    await waitUntilReady();

    const response = await send(
      request(
        "dock.layout.apply",
        { layout: { panels: [{ key: "meter", moduleId: "levelMeter", controls: {} }] } },
        "dock-persistence-failure"
      )
    );

    expect(response.error).toMatchObject({
      code: -32030,
      data: {
        reason: "persistenceFailed",
        details: {
          stage: "persistence",
          partial: true,
          changed: ["dock.panels"],
          revision: 1,
          dock: { panels: [{ id: "levelMeter" }] },
        },
      },
    });
  });
});
