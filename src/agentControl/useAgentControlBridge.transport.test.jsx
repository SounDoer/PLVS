/** @vitest-environment jsdom */
import {
  goldenResult,
  adapter,
  runtime,
  transport,
  dock,
  DEVICE_OUTPUT_ID,
  DEVICE_INPUT_ID,
  deviceSnapshot,
  request,
  Harness,
  mount,
  adapterSettles,
  waitUntilReady,
  send,
  createDeferred,
} from "./agentControlBridgeTestHarness.jsx";
import { describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import { WorkspaceProvider } from "../workspace/WorkspaceContext.jsx";
import { buildFileAnalysisReport } from "../lib/fileAnalysisReport.js";
import { commandEntriesForFamily } from "./commandManifest.js";

describe("useAgentControlBridge", () => {
  describe("Device Control", () => {
    it("handles every advertised Device query with bounded public state", async () => {
      mount();
      await waitUntilReady();
      const capabilities = await send(request("app.capabilities"));
      for (const { wireMethod: method } of commandEntriesForFamily("device")) {
        expect(capabilities.result.methods).toContain(method);
      }

      const listed = await send(request("device.list", {}, "device-list"));
      expect(listed.result).toMatchObject({
        revision: 0,
        generation: 1,
        automatic: { id: "default", available: true },
        devices: [
          { id: DEVICE_OUTPUT_ID, kind: "systemOutput" },
          { id: DEVICE_INPUT_ID, kind: "input" },
        ],
        truncated: false,
      });
      expect(listed.result).not.toHaveProperty("allDevices");
      expect(listed.result).not.toHaveProperty("signature");

      const inspected = await send(request("device.inspect", {}, "device-inspect"));
      expect(inspected.result).toMatchObject({
        revision: 0,
        generation: 1,
        selection: { requestedId: "default", mode: "automatic", available: true },
        live: { running: false, transition: null, usingRequestedSelection: false },
      });
    });

    it("refreshes and lists running applications, then selects one through the same owner", async () => {
      const app = {
        id: "app-00112233445566778899aabbccddeeff",
        label: "QuickTime Player",
        processId: 4808,
        processIds: [4808],
        windowTitle: "private-document.wav",
      };
      const refresh = vi.fn(async ({ setDeviceState }) => {
        setDeviceState((current) => ({ ...current, captureApplications: [app] }));
        return [app];
      });
      const preview = vi.fn(async () => ({ label: app.label, sampleRateHz: 48_000, channels: 2 }));
      const commit = vi.fn(async (deviceId, { setDeviceState }) => {
        setDeviceState((current) => ({ ...current, requestedId: deviceId }));
      });
      mount({
        refreshAgentApplications: refresh,
        previewAgentDevice: preview,
        commitAgentDevice: commit,
      });
      await waitUntilReady();

      const listed = await send(request("device.list", {}, "device-list-apps"));
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(listed.result.applications).toEqual([
        {
          id: app.id,
          label: app.label,
          kind: "application",
          sampleRateHz: null,
          channelCount: null,
        },
      ]);
      expect(JSON.stringify(listed.result)).not.toContain("private-document");
      expect(JSON.stringify(listed.result)).not.toContain("4808");

      const selected = await send(
        request("device.select", { deviceId: app.id, expectedGeneration: 1 })
      );
      expect(commit).toHaveBeenCalledWith(app.id, expect.anything());
      expect(selected.result.state.selection).toMatchObject({
        requestedId: app.id,
        available: true,
        resolved: { id: app.id, kind: "application" },
      });
    });

    it("selects an exact stopped device after two preflight checks and advances revision once", async () => {
      const preview = vi.fn(async () => ({
        label: "Microphone",
        sampleRateHz: 48_000,
        channels: 2,
      }));
      const commit = vi.fn(async (deviceId, { setDeviceState }) => {
        setDeviceState((current) => ({ ...current, requestedId: deviceId }));
      });
      mount({ previewAgentDevice: preview, commitAgentDevice: commit });
      await waitUntilReady();
      const selected = await send(
        request("device.select", {
          deviceId: DEVICE_INPUT_ID,
          expectedGeneration: 1,
        })
      );
      expect(preview).toHaveBeenCalledTimes(2);
      expect(commit).toHaveBeenCalledOnce();
      expect(selected.result).toMatchObject({
        dryRun: false,
        revision: 1,
        generation: 1,
        changed: true,
        effects: [],
        warnings: [],
        plan: { from: "default", to: DEVICE_INPUT_ID, restartLive: false },
        state: {
          selection: { requestedId: DEVICE_INPUT_ID, mode: "exact", available: true },
          live: { running: false },
        },
      });
      const transportAfter = await send(request("transport.inspect", {}, "transport-after-device"));
      expect(transportAfter.result.live.state).toBe("stopped");
      expect(transportAfter.result.files.sessions).toEqual([]);
    });

    it("refuses a manual Source switch while the Mix editor is open before preview or restart", async () => {
      const preview = vi.fn();
      const commit = vi.fn();
      const beginRestart = vi.fn();
      mount({
        agentDeviceLive: { state: "running", transition: null, usingRequestedSelection: true },
        deviceMixEditorOpen: true,
        previewAgentDevice: preview,
        commitAgentDevice: commit,
        beginAgentDeviceRestart: beginRestart,
      });
      await waitUntilReady();
      const response = await send(
        request("device.select", {
          deviceId: DEVICE_INPUT_ID,
          expectedGeneration: 1,
          allowMeasurementRestart: true,
        })
      );
      expect(response.error.data).toMatchObject({
        reason: "transitionInProgress",
        details: { state: "mixEditor" },
      });
      expect(preview).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
      expect(beginRestart).not.toHaveBeenCalled();
    });

    it("dry-runs a running switch without confirmation or mutation", async () => {
      const preview = vi.fn(async () => ({}));
      const commit = vi.fn();
      const beginRestart = vi.fn();
      mount({
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        previewAgentDevice: preview,
        commitAgentDevice: commit,
        beginAgentDeviceRestart: beginRestart,
      });
      await waitUntilReady();
      const response = await send(
        request("device.select", {
          deviceId: DEVICE_INPUT_ID,
          expectedGeneration: 1,
          dryRun: true,
        })
      );
      expect(response.result).toMatchObject({
        dryRun: true,
        revision: 0,
        changed: true,
        effects: ["measurementRestart"],
        confirmationsRequired: ["allowMeasurementRestart"],
        state: { live: { running: true, usingRequestedSelection: true } },
      });
      expect(preview).toHaveBeenCalledOnce();
      expect(commit).not.toHaveBeenCalled();
      expect(beginRestart).not.toHaveBeenCalled();
    });

    it("treats a running exact no-op as side-effect free", async () => {
      const selected = { ...structuredClone(deviceSnapshot), requestedId: DEVICE_INPUT_ID };
      const preview = vi.fn();
      const commit = vi.fn();
      const beginRestart = vi.fn();
      mount({
        agentDevice: selected,
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        previewAgentDevice: preview,
        commitAgentDevice: commit,
        beginAgentDeviceRestart: beginRestart,
      });
      await waitUntilReady();
      const response = await send(
        request("device.select", { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 })
      );
      expect(response.result).toMatchObject({
        revision: 0,
        changed: false,
        effects: [],
        warnings: [],
      });
      expect(preview).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
      expect(beginRestart).not.toHaveBeenCalled();
    });

    it("allows an explicit same-device selection to retry saving without changing revision", async () => {
      const retry = vi
        .fn()
        .mockRejectedValueOnce(
          Object.assign(new Error("disk full"), {
            stateCommitted: true,
          })
        )
        .mockResolvedValue(undefined);
      mount({
        agentDevice: { ...structuredClone(deviceSnapshot), requestedId: DEVICE_INPUT_ID },
        retryAgentDevicePersistence: retry,
      });
      await waitUntilReady();
      let sequence = 0;
      const select = (params = {}) =>
        send(
          request(
            "device.select",
            { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1, ...params },
            `device-retry-${++sequence}`
          )
        );
      await select({ dryRun: true });
      expect(retry).not.toHaveBeenCalled();
      expect((await select()).error?.data).toMatchObject({ reason: "persistenceFailed" });
      expect((await select()).result).toMatchObject({ changed: false, revision: 0 });
      expect(retry.mock.calls).toEqual([[DEVICE_INPUT_ID], [DEVICE_INPUT_ID]]);
    });

    it("waits for real running restart readiness before success", async () => {
      const ready = createDeferred();
      const beginRestart = vi.fn(() => ready.promise);
      mount({
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        beginAgentDeviceRestart: beginRestart,
      });
      await waitUntilReady();
      const raw = request(
        "device.select",
        {
          deviceId: DEVICE_INPUT_ID,
          expectedGeneration: 1,
          allowMeasurementRestart: true,
        },
        "device-ready"
      );
      act(() => adapter.handler(raw));
      await waitFor(() => expect(beginRestart).toHaveBeenCalledOnce());
      expect(adapter.responses.some(({ requestId }) => requestId === raw.id)).toBe(false);
      ready.resolve();
      await waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === raw.id)).toBe(true)
      );
      const response = adapter.responses.find(({ requestId }) => requestId === raw.id);
      expect(response.result).toMatchObject({
        revision: 1,
        changed: true,
        effects: ["measurementRestart"],
      });
    });

    it("rejects stale revision, stale generation, missing IDs, and transition before mutation", async () => {
      const preview = vi.fn();
      const commit = vi.fn();
      mount({ previewAgentDevice: preview, commitAgentDevice: commit });
      await waitUntilReady();
      const cases = [
        [
          { deviceId: DEVICE_INPUT_ID, expectedRevision: 9, expectedGeneration: 1 },
          "revisionConflict",
        ],
        [{ deviceId: DEVICE_INPUT_ID, expectedGeneration: 9 }, "deviceInventoryChanged"],
        [{ deviceId: "cap-missing", expectedGeneration: 1 }, "deviceNotFound"],
      ];
      for (const [params, code] of cases) {
        const response = await send(request("device.select", params, `device-${code}`));
        expect(response.error.data.reason).toBe(code);
      }
      expect(preview).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
    });

    it("requires confirmation before preflight or mutation while Live is running", async () => {
      const preview = vi.fn();
      const commit = vi.fn();
      mount({
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        previewAgentDevice: preview,
        commitAgentDevice: commit,
      });
      await waitUntilReady();
      const response = await send(
        request("device.select", { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 })
      );
      expect(response.error.data.reason).toBe("confirmationRequired");
      expect(preview).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
    });

    it("refuses unavailable Automatic while running and an existing restart transition", async () => {
      const unavailable = {
        ...structuredClone(deviceSnapshot),
        requestedId: DEVICE_INPUT_ID,
        automatic: { id: "default", label: "Automatic", available: false, resolved: null },
      };
      const commit = vi.fn();
      mount({
        agentDevice: unavailable,
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        commitAgentDevice: commit,
      });
      await waitUntilReady();
      const unavailableResponse = await send(
        request(
          "device.select",
          {
            deviceId: "default",
            expectedGeneration: 1,
            allowMeasurementRestart: true,
          },
          "automatic-running"
        )
      );
      expect(unavailableResponse.error.data.reason).toBe("deviceUnavailable");
      expect(commit).not.toHaveBeenCalled();

      cleanup();
      adapter.handler = null;
      adapter.responses.length = 0;
      adapter.ready.mockClear();
      mount({
        agentDeviceLive: {
          state: "running",
          transition: "restarting",
          usingRequestedSelection: false,
        },
        commitAgentDevice: commit,
      });
      await waitUntilReady();
      const transition = await send(
        request("device.select", { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 })
      );
      expect(transition.error.data.reason).toBe("transitionInProgress");
      expect(commit).not.toHaveBeenCalled();
    });

    it("persists for a selected File session without modifying it", async () => {
      const fileTransport = {
        ...structuredClone(transport),
        source: "file",
        files: {
          activeId: "file-1",
          analyzingId: null,
          sessions: [
            { id: "file-1", path: "C:/audio.wav", fileName: "audio.wav", state: "complete" },
          ],
        },
      };
      mount({ agentTransport: fileTransport });
      await waitUntilReady();
      const response = await send(
        request("device.select", { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 })
      );
      expect(response.result).toMatchObject({ changed: true, effects: [] });
      const after = await send(request("transport.inspect", {}, "file-after-device"));
      expect(after.result).toMatchObject({
        source: "file",
        files: { activeId: "file-1", analyzingId: null },
      });
    });

    it("rechecks generation after preview and fails a hotplug race before restart or commit", async () => {
      const commit = vi.fn();
      const beginRestart = vi.fn();
      const secondPreview = createDeferred();
      const preview = vi.fn().mockResolvedValueOnce({}).mockReturnValueOnce(secondPreview.promise);
      let owner;
      mount({
        previewAgentDevice: preview,
        commitAgentDevice: commit,
        beginAgentDeviceRestart: beginRestart,
        onDeviceState: (next) => (owner = next),
      });
      await waitUntilReady();
      const raw = request(
        "device.select",
        { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 },
        "hotplug-race"
      );
      act(() => adapter.handler(raw));
      await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
      act(() =>
        owner.setState((current) => ({
          ...current,
          generation: 2,
          devices: current.devices.filter(({ id }) => id !== DEVICE_INPUT_ID),
          allDevices: current.allDevices.filter(({ id }) => id !== DEVICE_INPUT_ID),
        }))
      );
      secondPreview.resolve({});
      await waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === raw.id)).toBe(true)
      );
      const response = adapter.responses.find(({ requestId }) => requestId === raw.id);
      expect(response.error.data.reason).toBe("deviceInventoryChanged");
      expect(commit).not.toHaveBeenCalled();
      expect(beginRestart).not.toHaveBeenCalled();
    });

    it("allows unavailable Automatic only while stopped and returns its warning", async () => {
      const unavailable = {
        ...structuredClone(deviceSnapshot),
        requestedId: DEVICE_INPUT_ID,
        automatic: { id: "default", label: "Automatic", available: false, resolved: null },
      };
      const preview = vi.fn(async () => {
        throw new Error("no default output");
      });
      mount({ agentDevice: unavailable, previewAgentDevice: preview });
      await waitUntilReady();
      const response = await send(
        request("device.select", { deviceId: "default", expectedGeneration: 1 })
      );
      expect(response.result).toMatchObject({
        changed: true,
        warnings: ["automaticCurrentlyUnavailable"],
        state: { selection: { requestedId: "default", available: false } },
      });
    });

    it("reports persistence and restart failures with committed state", async () => {
      const persistence = vi.fn(async (deviceId, { setDeviceState }) => {
        setDeviceState((current) => ({ ...current, requestedId: deviceId }));
        const error = new Error("disk full");
        /** @type {Error & { stateCommitted?: boolean }} */ (error).stateCommitted = true;
        throw error;
      });
      mount({ commitAgentDevice: persistence });
      await waitUntilReady();
      const persisted = await send(
        request("device.select", { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 })
      );
      expect(persisted.error.data).toMatchObject({
        reason: "persistenceFailed",
        details: { stateCommitted: true, revision: 1 },
      });

      cleanup();
      adapter.handler = null;
      adapter.responses.length = 0;
      adapter.ready.mockClear();
      const failedRestart = vi.fn(async ({ setDeviceLiveState }) => {
        setDeviceLiveState({ state: "error", transition: null, usingRequestedSelection: false });
        throw new Error("device busy");
      });
      mount({
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        beginAgentDeviceRestart: failedRestart,
      });
      await waitUntilReady();
      const restarted = await send(
        request("device.select", {
          deviceId: DEVICE_INPUT_ID,
          expectedGeneration: 1,
          allowMeasurementRestart: true,
        })
      );
      expect(restarted.error.data).toMatchObject({
        reason: "deviceStartFailed",
        details: {
          stateCommitted: true,
          revision: 1,
          state: { selection: { requestedId: DEVICE_INPUT_ID }, live: { running: false } },
        },
      });
    });

    it("separates GUI selection revision from inventory generation changes", async () => {
      let owner;
      mount({ onDeviceState: (next) => (owner = next) });
      await waitUntilReady();
      act(() => owner.setState((current) => ({ ...current, generation: 2 })));
      const hotplug = await send(request("device.list", {}, "hotplug"));
      expect(hotplug.result).toMatchObject({ revision: 0, generation: 2 });

      act(() => owner.setState((current) => ({ ...current, requestedId: DEVICE_INPUT_ID })));
      const gui = await send(request("device.inspect", {}, "gui-selection"));
      expect(gui.result).toMatchObject({
        revision: 1,
        generation: 2,
        selection: { requestedId: DEVICE_INPUT_ID },
      });
    });
  });

  it("inspects the focused Transport lifecycle", async () => {
    mount();
    await waitUntilReady();
    const response = await send(request("transport.inspect", {}, "transport-inspect"));
    expect(response.result).toEqual({ revision: 0, ...transport });
  });

  it("applies a Transport source mutation and settles on its revision", async () => {
    mount();
    await waitUntilReady();

    const response = await send(
      request("transport.source.file", { expectedRevision: 0 }, "transport-source-file")
    );

    expect(response.result).toMatchObject({
      dryRun: false,
      revision: 1,
      changed: true,
      effects: [],
      warnings: [],
      state: { transport: { source: "file" } },
    });
  });

  it("does not execute a Transport dry-run", async () => {
    const executeTransport = vi.fn(async () => {});
    mount({ executeAgentTransport: executeTransport });
    await waitUntilReady();

    const response = await send(
      request("transport.source.file", { dryRun: true }, "transport-source-file-dry")
    );

    expect(response.result).toMatchObject({
      dryRun: true,
      revision: 0,
      changed: true,
      state: { transport: { source: "file" } },
    });
    expect(executeTransport).not.toHaveBeenCalled();
  });

  it("replaces a chart tail cursor on offset zero and waits for the revision even when the wire offset stays zero", async () => {
    mount({
      agentTransport: {
        ...transport,
        snapshot: { active: true, offsetSec: 0 },
        live: { ...transport.live, atLiveEdge: false },
      },
      chartTimestampMs: 1050,
    });
    await waitUntilReady();
    const select = (expectedRevision) =>
      send(
        request(
          "transport.snapshot.select",
          { offsetSec: 0, expectedRevision },
          "tail-" + expectedRevision
        )
      );
    const first = await select(0);
    expect(first.result).toMatchObject({ changed: true, revision: 1 });
    expect(first.result.state.transport.snapshot).toEqual({ active: true, offsetSec: 0 });
    expect((await select(1)).result).toMatchObject({ changed: false, revision: 1 });
  });

  it.each([false, true])(
    "selects and clears a retained snapshot through Transport (Dock: %s)",
    async (enabled) => {
      mount({ agentDock: { ...dock, enabled } });
      await waitUntilReady();

      const selected = await send(
        request(
          "transport.snapshot.select",
          { offsetSec: 12.5, expectedRevision: 0 },
          "snapshot-select"
        )
      );
      expect(selected.result).toMatchObject({
        changed: true,
        revision: 1,
        state: {
          transport: {
            snapshot: { active: true, offsetSec: 12.5 },
            live: { atLiveEdge: false },
          },
        },
      });

      const inspected = await send(request("transport.inspect", {}, "snapshot-inspect"));
      expect(inspected.result).toMatchObject({
        revision: 1,
        snapshot: { active: true, offsetSec: 12.5 },
      });

      const cleared = await send(
        request("transport.snapshot.clear", { expectedRevision: 1 }, "snapshot-clear")
      );
      expect(cleared.result).toMatchObject({
        changed: true,
        revision: 2,
        state: { transport: { snapshot: { active: false, offsetSec: null } } },
      });
    }
  );

  it("rejects a snapshot beyond retained history without executing", async () => {
    const executeTransport = vi.fn(async () => {});
    mount({ executeAgentTransport: executeTransport });
    await waitUntilReady();

    const response = await send(
      request("transport.snapshot.select", { offsetSec: 90.001 }, "snapshot-out-of-range")
    );
    expect(response.error).toMatchObject({
      code: -32602,
      data: {
        reason: "invalidTransport",
        details: { issues: [expect.objectContaining({ code: "outOfRange" })] },
      },
    });
    expect(executeTransport).not.toHaveBeenCalled();
  });

  it("reports completed Transport actions with their final state", async () => {
    mount();
    await waitUntilReady();

    const response = await send(
      request("transport.live.start", { expectedRevision: 0 }, "transport-start")
    );

    expect(response.result).toMatchObject({
      action: "transport.live.start",
      status: "completed",
      revision: 1,
      state: {
        transport: {
          source: "live",
          live: { state: "running", resolvedDeviceId: "device-1" },
        },
      },
    });
    expect(response.result).toMatchObject(goldenResult("action.transportLiveStart"));
    expect(response.result).not.toHaveProperty("changed");
    expect(response.result).not.toHaveProperty("dryRun");
  });

  it.each([
    ["transport.file.analyze", { path: "C:\\audio\\test.wav", expectedRevision: 0 }, transport],
    [
      "transport.file.reanalyze",
      { sessionId: "file-1", expectedRevision: 0 },
      {
        ...transport,
        source: "file",
        files: {
          activeId: "file-1",
          analyzingId: null,
          sessions: [
            {
              id: "file-1",
              path: "C:\\audio\\test.wav",
              fileName: "test.wav",
              state: "complete",
              error: null,
            },
          ],
        },
      },
    ],
  ])("reports accepted status for asynchronous %s", async (method, params, initialTransport) => {
    mount({ agentTransport: initialTransport });
    await waitUntilReady();

    const response = await send(request(method, params, `${method}-accepted`));

    expect(response.result).toMatchObject({
      action: method,
      status: "accepted",
      revision: 1,
      sessionId: "sessionId" in params ? params.sessionId : "file-new",
      runId: 2,
    });
  });

  it("waits for a particular File run even while a previous result is available", async () => {
    const session = { id: "file-1", runId: 2, runOutcome: null, state: "analyzing" };
    const snapshot = (run) => ({
      ...transport,
      source: "file",
      files: { ...transport.files, activeId: session.id, sessions: [{ ...session, ...run }] },
    });
    const view = mount({
      agentTransport: snapshot({ resultAvailable: true }),
      controlledAgentTransport: true,
    });
    await waitUntilReady();

    const older = await send(
      request("transport.file.wait", { sessionId: session.id, runId: 1 }, "old-run")
    );
    expect(older.result.outcome).toBe("superseded");
    const waiting = request(
      "transport.file.wait",
      { sessionId: session.id, runId: 2 },
      "current-run"
    );
    await act(async () => adapter.handler(waiting));
    expect(adapter.responses.some(({ requestId }) => requestId === waiting.id)).toBe(false);

    view.rerender(
      <WorkspaceProvider>
        <Harness
          agentTransport={snapshot({ state: "complete", runOutcome: "stopped" })}
          controlledAgentTransport
        />
      </WorkspaceProvider>
    );
    await adapterSettles(
      () => adapter.responses.some(({ requestId }) => requestId === waiting.id),
      "stopped file wait"
    );
    expect(
      adapter.responses.find(({ requestId }) => requestId === waiting.id).result
    ).toMatchObject({
      sessionId: session.id,
      runId: 2,
      outcome: "stopped",
    });
  });

  it("rejects stale Transport mutations before execution", async () => {
    const executeTransport = vi.fn(async () => {});
    mount({ executeAgentTransport: executeTransport });
    await waitUntilReady();

    const response = await send(
      request("transport.live.stop", { expectedRevision: 3 }, "transport-conflict")
    );

    expect(response.error).toMatchObject({
      code: -32004,
      data: {
        reason: "revisionConflict",
        path: "$.params.expectedRevision",
        details: { expectedRevision: 3, currentRevision: 0 },
      },
    });
    expect(executeTransport).not.toHaveBeenCalled();
  });

  it("reports Transport execution failures at the global revision", async () => {
    mount({
      executeAgentTransport: vi.fn(async () => Promise.reject(new Error("device refused"))),
      presets: {
        list: [{ id: "preset-1", name: "Mixing" }],
        activeId: null,
        dirty: false,
      },
    });
    await waitUntilReady();

    const renamed = await send(
      request(
        "preset.rename",
        { presetId: "preset-1", name: "Final Mix", expectedRevision: 0 },
        "preset-before-transport-failure"
      )
    );
    expect(renamed.result.revision).toBe(1);

    const response = await send(
      request("transport.live.start", { expectedRevision: 1 }, "transport-execution-failure")
    );

    expect(response.error).toMatchObject({
      data: {
        reason: "applicationFailed",
        details: { revision: 1 },
      },
    });
  });

  it("reports a capture that fails after the engine started instead of timing out", async () => {
    const execute = vi.fn(async (/** @type {string} */ _method, ..._rest) => ({}));
    const view = mount({
      agentTransport: transport,
      controlledAgentTransport: true,
      executeAgentTransport: execute,
    });
    await waitUntilReady();

    const starting = request("transport.live.start", { expectedRevision: 0 }, "start-then-fail");
    await act(async () => adapter.handler(starting));
    expect(execute.mock.calls[0][0]).toBe("transport.live.start");
    expect(adapter.responses.some(({ requestId }) => requestId === starting.id)).toBe(false);

    const message =
      "This output combines several devices (an aggregate device), which PLVS cannot measure yet.";
    view.rerender(
      <WorkspaceProvider>
        <Harness
          agentTransport={{
            ...transport,
            live: { ...transport.live, state: "error", error: { message } },
          }}
          controlledAgentTransport
          executeAgentTransport={execute}
        />
      </WorkspaceProvider>
    );
    await adapterSettles(
      () => adapter.responses.some(({ requestId }) => requestId === starting.id),
      "the failed start"
    );
    const response = adapter.responses.find(({ requestId }) => requestId === starting.id);
    expect(response.error).toMatchObject({
      code: -32063,
      data: {
        reason: "deviceStartFailed",
        details: {
          stateCommitted: true,
          state: { transport: { live: { state: "error", error: { message } } } },
        },
      },
    });
    expect(response.error.message).toContain(message);
  });

  it("passes a File track refusal through instead of reporting an execution failure", async () => {
    const refusal = {
      reason: "fileTrackSelectionRequired",
      path: "$.params.trackIndex",
      message: "The file has several audio tracks; choose one with --track <index>.",
      code: -32087,
      details: { path: "C:/movie.mkv", tracks: [{ index: 1 }, { index: 2 }] },
    };
    mount({ executeAgentTransport: vi.fn(async () => Promise.reject(refusal)) });
    await waitUntilReady();

    const response = await send(
      request("transport.file.analyze", { path: "C:/movie.mkv", expectedRevision: 0 }, "tracks")
    );

    expect(response.error).toMatchObject({
      code: -32087,
      data: { reason: "fileTrackSelectionRequired", details: refusal.details },
    });
    const after = await send(request("transport.inspect", {}, "tracks-after"));
    expect(after.result.revision).toBe(0);
  });

  it("completes a File analyze that selects the unchanged file's existing result", async () => {
    const fileTransport = {
      ...structuredClone(transport),
      source: "file",
      files: {
        activeId: "file-1",
        analyzingId: null,
        sessions: [
          { id: "file-1", path: "C:/audio.wav", fileName: "audio.wav", state: "complete" },
        ],
      },
    };
    mount({
      agentTransport: fileTransport,
      executeAgentTransport: vi.fn(async () => ({
        sessionId: "file-1",
        reused: true,
        result: { status: "completed", sessionId: "file-1" },
      })),
    });
    await waitUntilReady();

    const response = await send(
      request("transport.file.analyze", { path: "C:/audio.wav", expectedRevision: 0 }, "reuse")
    );

    expect(response.result).toMatchObject({
      action: "transport.file.analyze",
      status: "completed",
      sessionId: "file-1",
      state: { transport: { files: { activeId: "file-1", analyzingId: null } } },
    });
  });
});

describe("File analysis report", () => {
  const completeSession = {
    id: "file-analysis-1757548800000-k3j9x2",
    path: "C:\\audio\\mix.wav",
    fileName: "mix.wav",
    state: "complete",
    progress: 1,
    probe: {
      path: "C:\\audio\\mix.wav",
      fileName: "mix.wav",
      container: "wav",
      durationMs: 12000,
      selectedTrack: {
        index: 0,
        codec: "pcm_s16le",
        sampleRateHz: 48000,
        channels: 2,
        language: null,
      },
    },
    summary: {
      durationMs: 12000,
      sampleRateHz: 48000,
      channels: 2,
      integratedLufs: -23.1,
      lra: 4.2,
      mMaxLufs: -18,
      stMaxLufs: -20.5,
      truePeakMaxDbtp: -1.2,
      samplePeakMaxLDb: -1.5,
      samplePeakMaxRDb: -1.75,
      samplePeakMaxDb: -1.5,
      maximaLocations: {
        samplePeakMax: { channelIndex: 0, framePosition: 48000, timeSeconds: 1 },
        truePeakMax: null,
        mMaxWindowEnd: { framePosition: 48001, timeSeconds: 48001 / 48000 },
        stMaxWindowEnd: null,
      },
      channelPeaks: [
        {
          channelIndex: 0,
          samplePeakMaxDb: -1.5,
          truePeakMaxDbtp: -1.2,
          samplePeakMaxLocation: { framePosition: 48000, timeSeconds: 1 },
          truePeakMaxLocation: { framePosition: 48000.375, timeSeconds: 48000.375 / 48000 },
        },
        {
          channelIndex: 1,
          samplePeakMaxDb: -1.75,
          truePeakMaxDbtp: -1.4,
          samplePeakMaxLocation: null,
          truePeakMaxLocation: null,
        },
      ],
      dialogueIntegrated: null,
      dialogueLra: 0,
    },
    createdAt: 1757548790000,
    analyzedAt: 1757548800000,
    decodedFrames: 576000,
    analysisSettings: { dialogue: { enabled: false } },
    error: null,
  };
  const reportTransport = (sessions) => ({
    ...transport,
    source: "file",
    files: { activeId: sessions[0]?.id ?? null, analyzingId: null, sessions },
  });

  const broadcast = {
    id: "p1",
    name: "Broadcast",
    referenceLufs: -23,
    rules: [
      { metricId: "integrated", op: ">", value: -22.5, severity: "fail" },
      { metricId: "integrated", op: "<", value: -23.5, severity: "fail" },
    ],
  };
  const profileContext = (draft = null) => ({
    active: "profile:p1",
    document: broadcast,
    draft,
    profiles: [broadcast],
  });

  it("exports selected successful File results in request order using the report profile", async () => {
    const retained = {
      ...completeSession,
      id: "retained",
      runId: 5,
      resultId: "retained:4",
      fileName: "=retained.wav",
      state: "analyzing",
      resultAvailable: true,
    };
    mount({
      agentTransport: reportTransport([completeSession, retained]),
      loudnessProfile: profileContext(),
    });
    await waitUntilReady();

    const result = await send(
      request(
        "transport.file.exportStatistics",
        {
          sessionIds: [retained.id, completeSession.id],
        },
        "file-export-csv"
      )
    );
    expect(result.result.sessionIds).toEqual([retained.id, completeSession.id]);
    const [header, first, second] = result.result.csv.split("\r\n");
    expect(header).toMatch(/^\uFEFFschema_version,/);
    expect(first).toMatch(/^1,retained:4,/);
    expect(first).toContain("'=retained.wav");
    expect(first).toContain("Broadcast");
    expect(second).toContain(completeSession.fileName);
    const failed = await send(
      request(
        "transport.file.exportStatistics",
        {
          sessionIds: [completeSession.id, "missing"],
        },
        "file-export-missing"
      )
    );
    expect(failed.error.data).toMatchObject({ reason: "fileSessionNotFound" });
  });

  it("records the Loudness Profile in force when the report is made", async () => {
    mount({
      agentTransport: reportTransport([completeSession]),
      loudnessProfile: profileContext(),
    });
    await waitUntilReady();

    const response = await send(
      request("transport.file.report", { sessionId: completeSession.id }, "file-report-profile")
    );

    expect(response.result.report.loudnessProfile).toMatchObject({
      mode: "saved",
      id: "p1",
      name: "Broadcast",
      rules: broadcast.rules,
      byMetric: { integrated: "ok" },
      overall: "ok",
      counts: { ok: 1, warn: 0, fail: 0, notEvaluated: 0 },
    });
  });

  it("judges an open editor's draft as preview", async () => {
    mount({
      agentTransport: reportTransport([completeSession]),
      loudnessProfile: profileContext({ editingId: "p1", document: broadcast, dirty: true }),
    });
    await waitUntilReady();

    const response = await send(
      request("transport.file.report", { sessionId: completeSession.id }, "file-report-preview")
    );

    expect(response.result.report.loudnessProfile).toMatchObject({ mode: "preview", id: "p1" });
  });

  it("returns the report as Markdown on request", async () => {
    mount({ agentTransport: reportTransport([completeSession]) });
    await waitUntilReady();

    const response = await send(
      request(
        "transport.file.report",
        { sessionId: completeSession.id, reportFormat: "markdown" },
        "file-report-markdown"
      )
    );

    expect(response.result.sessionId).toBe(completeSession.id);
    expect(response.result.report).toBeUndefined();
    expect(response.result.markdown.startsWith("# PLVS Loudness Report\n")).toBe(true);
    expect(response.result.markdown).toContain("\n**mix.wav**\n");
    expect(response.result.markdown).toContain("\n- Integrated: -23.1 LUFS\n");
    expect(response.result.markdown).toContain(
      "- Ch2: Sample Peak Max -1.8 dBFS · True Peak Max -1.4 dBTP"
    );
  });

  it("returns the GUI export document for a completed session without changing state", async () => {
    const snapshot = reportTransport([completeSession]);
    mount({ agentTransport: snapshot });
    await waitUntilReady();

    const response = await send(
      request("transport.file.report", { sessionId: completeSession.id }, "file-report")
    );

    expect(response.result).toEqual({
      revision: 0,
      sessionId: completeSession.id,
      report: buildFileAnalysisReport(
        { ...completeSession, metadata: completeSession.probe },
        { appVersion: runtime.appVersion, exportedAt: response.result.report.exportedAt }
      ),
    });
    expect(response.result.report).toMatchObject({
      schemaVersion: 3,
      reportType: "fileAnalysis",
      app: { version: runtime.appVersion },
      source: { fileName: "mix.wav", container: "wav" },
      summary: {
        integratedLufs: -23.1,
        samplePeakMaxDb: -1.5,
        channelPeaks: completeSession.summary.channelPeaks,
        maximaLocations: completeSession.summary.maximaLocations,
      },
    });
    const after = await send(request("transport.inspect", {}, "file-report-after"));
    expect(after.result).toEqual({ revision: 0, ...snapshot });
  });

  it("reports an unknown session as fileSessionNotFound", async () => {
    mount({ agentTransport: reportTransport([completeSession]) });
    await waitUntilReady();

    const response = await send(
      request("transport.file.report", { sessionId: "missing" }, "file-report-missing")
    );

    expect(response.error).toMatchObject({
      code: -32080,
      data: { reason: "fileSessionNotFound", details: { sessionId: "missing" } },
    });
  });

  it.each(["probing", "analyzing", "stopped", "error"])(
    "refuses a %s session with fileAnalysisNotComplete",
    async (state) => {
      const session = { ...completeSession, state };
      mount({ agentTransport: reportTransport([session]) });
      await waitUntilReady();

      const response = await send(
        request("transport.file.report", { sessionId: session.id }, `file-report-${state}`)
      );

      expect(response.error).toMatchObject({
        code: -32085,
        data: {
          reason: "fileAnalysisNotComplete",
          details: { sessionId: session.id, state },
        },
      });
      const after = await send(request("transport.inspect", {}, `file-report-${state}-after`));
      expect(after.result.revision).toBe(0);
    }
  );

  it.each(["analyzing", "error"])(
    "reports a retained successful result during %s",
    async (state) => {
      const session = { ...completeSession, state, resultAvailable: true };
      mount({ agentTransport: reportTransport([session]) });
      await waitUntilReady();
      const response = await send(
        request("transport.file.report", { sessionId: session.id }, `file-retained-${state}`)
      );
      expect(response.error).toBeUndefined();
      expect(response.result.report.summary.integratedLufs).toBe(
        completeSession.summary.integratedLufs
      );
    }
  );
});
