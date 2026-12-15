import { describe, expect, it, vi } from "vitest";
import {
  buildTransportSnapshot,
  clearLiveMeasurement,
  planTransportMutation,
  projectTransportMutation,
  selectImportTrack,
  transportLifecycleSignature,
} from "./transportControl.js";

describe("clearLiveMeasurement", () => {
  it.each(["live", "file"])("resets only the foreground Live display from %s", async (mode) => {
    const target = { selection: { mode }, meter: {} };
    const runtime = {
      liveClearTarget: () => target,
      clearLiveForControl: vi.fn().mockResolvedValue(true),
    };
    const reset = vi.fn();
    await clearLiveMeasurement(runtime, reset);
    expect(runtime.clearLiveForControl).toHaveBeenCalledExactlyOnceWith(target);
    if (mode === "live") expect(reset).toHaveBeenCalledExactlyOnceWith(target);
    else expect(reset).not.toHaveBeenCalled();
  });
  it("propagates strict failures without clearing the display", async () => {
    const reset = vi.fn();
    const runtime = {
      liveClearTarget: () => ({ selection: { mode: "live" } }),
      clearLiveForControl: vi.fn().mockRejectedValue(new Error("busy")),
    };
    await expect(clearLiveMeasurement(runtime, reset)).rejects.toThrow("busy");
    expect(reset).not.toHaveBeenCalled();
  });
});

const runtime = {
  sourceMode: "file",
  liveLifecycle: "stopped",
  liveResolvedDeviceId: null,
  liveStartedAt: null,
  liveLastError: null,
  liveStopReason: null,
  activeFileId: "file-1",
  analyzingFileId: null,
  fileSessions: [
    {
      id: "file-1",
      path: "C:\\audio\\mix.wav",
      fileName: "mix.wav",
      state: "complete",
      progress: 1,
      metadata: {
        durationMs: 1000,
        selectedTrack: { index: 0, channels: 2, channelRoles: ["L", "R"] },
      },
      summary: { integratedLufs: -23 },
      createdAt: 10,
      analyzedAt: 20,
      decodedFrames: 48000,
      analysisSettings: { dialogueVadEngine: "firered" },
      error: null,
      intake: { rows: [1, 2, 3] },
    },
  ],
};

const context = {
  requestedDeviceId: "default",
  selectedOffset: -1,
  docked: false,
  historyAvailable: true,
  historyMaxOffsetSec: 10,
};

describe("Transport Control", () => {
  it("allows explicit restoration only for released results and refuses a busy task slot", () => {
    const snapshot = buildTransportSnapshot(runtime, context);
    expect(
      planTransportMutation(snapshot, "transport.file.restore", { sessionId: "file-1" }, context)
        .refusal.code
    ).toBe("historyUnavailable");
    Object.assign(snapshot.files.sessions[0], {
      historyReleased: true,
      historyAvailable: false,
      probe: { sourceVersion: { sha256: "original" } },
    });
    expect(
      planTransportMutation(snapshot, "transport.file.restore", { sessionId: "file-1" }, context)
        .changed
    ).toEqual(["transport.files"]);
    const released = transportLifecycleSignature(snapshot);
    snapshot.files.sessions[0].historyReleased = false;
    expect(transportLifecycleSignature(snapshot)).not.toBe(released);
    snapshot.files.preparingId = "file-1";
    expect(
      planTransportMutation(snapshot, "transport.file.analyze", {}, context).refusal.code
    ).toBe("analysisInProgress");
  });
  it("serializes lifecycle state without intake objects", () => {
    const snapshot = buildTransportSnapshot(runtime, context);
    expect(snapshot).toEqual({
      source: "file",
      snapshot: { active: false, offsetSec: null },
      live: {
        state: "stopped",
        requestedDeviceId: "default",
        resolvedDeviceId: null,
        startedAt: null,
        atLiveEdge: true,
        error: null,
        stopReason: null,
      },
      files: {
        activeId: "file-1",
        analyzingId: null,
        preparingId: null,
        sessions: [
          {
            id: "file-1",
            path: "C:\\audio\\mix.wav",
            fileName: "mix.wav",
            state: "complete",
            progress: 1,
            runId: 0,
            runOutcome: null,
            probe: {
              durationMs: 1000,
              selectedTrack: { index: 0, channels: 2, channelRoles: ["L", "R"] },
            },
            summary: { integratedLufs: -23 },
            createdAt: 10,
            analyzedAt: 20,
            decodedFrames: 48000,
            analysisSettings: { dialogueVadEngine: "firered" },
            error: null,
            historyReleased: false,
            historyAvailable: true,
          },
        ],
      },
    });
    expect(JSON.stringify(snapshot)).not.toContain("intake");
  });

  it("separates attempt errors from retained result provenance without exposing its buffers", () => {
    const previous = runtime.fileSessions[0];
    const session = {
      ...previous,
      state: "error",
      analyzedAt: 99,
      successfulResult: { ...previous, intake: { privateHistory: true } },
    };
    const snapshot = buildTransportSnapshot({ ...runtime, fileSessions: [session] }, context);
    expect(snapshot.files.sessions[0]).toMatchObject({
      state: "error",
      resultAvailable: true,
      analyzedAt: previous.analyzedAt,
      summary: previous.summary,
    });
    expect(JSON.stringify(snapshot)).not.toContain("privateHistory");
  });

  it("does not revise for progress but revises for lifecycle and selection", () => {
    const snapshot = buildTransportSnapshot(runtime, context);
    const progressed = structuredClone(snapshot);
    progressed.files.sessions[0].progress = 0.5;
    expect(transportLifecycleSignature(progressed)).toBe(transportLifecycleSignature(snapshot));
    progressed.files.sessions[0].state = "error";
    expect(transportLifecycleSignature(progressed)).not.toBe(transportLifecycleSignature(snapshot));
    const selected = structuredClone(snapshot);
    selected.snapshot = { active: true, offsetSec: 2.5 };
    expect(transportLifecycleSignature(selected)).not.toBe(transportLifecycleSignature(snapshot));
  });

  it("strictly plans retained snapshot selection and clearing", () => {
    const snapshot = buildTransportSnapshot(runtime, context);
    expect(
      planTransportMutation(snapshot, "transport.snapshot.select", { offsetSec: 2.5 }, context)
    ).toMatchObject({ changed: ["transport.snapshot"], issues: [], refusal: null });
    expect(
      projectTransportMutation(snapshot, "transport.snapshot.select", { offsetSec: 2.5 })
    ).toMatchObject({
      snapshot: { active: true, offsetSec: 2.5 },
      live: { atLiveEdge: false },
    });

    const selected = buildTransportSnapshot(runtime, { ...context, selectedOffset: 2.5 });
    expect(
      planTransportMutation(selected, "transport.snapshot.select", { offsetSec: 2.5 }, context)
        .changed
    ).toEqual([]);
    expect(
      planTransportMutation(selected, "transport.snapshot.clear", {}, context).changed
    ).toEqual(["transport.snapshot"]);
    expect(projectTransportMutation(selected, "transport.snapshot.clear")).toMatchObject({
      snapshot: { active: false, offsetSec: null },
      live: { atLiveEdge: true },
    });
  });

  it("rejects unavailable and out-of-range selection but allows retained Dock snapshots", () => {
    const snapshot = buildTransportSnapshot(runtime, context);
    expect(
      planTransportMutation(
        snapshot,
        "transport.snapshot.select",
        { offsetSec: 0 },
        {
          ...context,
          historyAvailable: false,
        }
      ).refusal
    ).toEqual({ code: "historyUnavailable" });
    expect(
      planTransportMutation(snapshot, "transport.snapshot.select", { offsetSec: 10.001 }, context)
        .issues
    ).toEqual([expect.objectContaining({ code: "outOfRange", path: "$.offsetSec" })]);
    expect(
      planTransportMutation(snapshot, "transport.snapshot.select", { offsetSec: 10 }, context)
        .issues
    ).toEqual([]);
    expect(
      planTransportMutation(
        snapshot,
        "transport.snapshot.select",
        { offsetSec: 1 },
        {
          ...context,
          docked: true,
        }
      ).refusal
    ).toBeNull();
  });

  it("plans explicit source and LIVE actions with confirmation and no-op semantics", () => {
    const stopped = buildTransportSnapshot(runtime, context);
    expect(planTransportMutation(stopped, "transport.live.stop", {}, context).changed).toEqual([]);
    expect(planTransportMutation(stopped, "transport.source.live", {}, context)).toMatchObject({
      changed: ["transport.source"],
      effects: [],
    });
    const analyzing = {
      ...stopped,
      files: { ...stopped.files, analyzingId: "file-1" },
    };
    expect(
      planTransportMutation(analyzing, "transport.live.start", {}, context).confirmation
    ).toEqual({ requiredFlag: "allowStopFileAnalysis" });
  });

  it("refuses Transport mutations during a Device restart", () => {
    const snapshot = buildTransportSnapshot(runtime, context);
    expect(
      planTransportMutation(
        snapshot,
        "transport.live.stop",
        {},
        {
          ...context,
          deviceTransitioning: true,
        }
      ).refusal
    ).toEqual({ code: "transitionInProgress", state: "restarting" });
  });

  it("validates file targets and refuses FILE entry while docked", () => {
    const snapshot = buildTransportSnapshot(runtime, context);
    expect(
      planTransportMutation(snapshot, "transport.file.select", { sessionId: "missing" }, context)
        .issues
    ).toEqual([expect.objectContaining({ code: "fileSessionNotFound" })]);
    expect(
      planTransportMutation(snapshot, "transport.source.file", {}, { ...context, docked: true })
        .refusal
    ).toEqual({ code: "dockActive" });
    expect(
      planTransportMutation(
        { ...snapshot, source: "live" },
        "transport.file.reanalyze",
        { sessionId: "file-1" },
        { ...context, docked: true }
      ).refusal
    ).toEqual({ code: "dockActive" });
  });

  it("keeps all FILE results when importing another file", () => {
    const snapshot = buildTransportSnapshot(runtime, context);
    snapshot.files.sessions = Array.from({ length: 5 }, (_, index) => ({
      ...snapshot.files.sessions[0],
      id: `file-${index + 1}`,
      state: "complete",
    }));
    snapshot.files.activeId = "file-5";
    expect(
      planTransportMutation(snapshot, "transport.file.analyze", {}, context).evictedSessions
    ).toEqual([]);
    expect(
      planTransportMutation(snapshot, "transport.file.remove", { sessionId: "file-2" }, context)
        .affectedSessions
    ).toEqual([expect.objectContaining({ id: "file-2" })]);
    expect(
      planTransportMutation(snapshot, "transport.file.clear", {}, context).affectedSessions
    ).toHaveLength(5);
  });

  it("projects final state for side-effect-free Transport mutations", () => {
    const snapshot = buildTransportSnapshot(runtime, context);
    const live = {
      ...snapshot,
      source: "live",
      live: { ...snapshot.live, state: "running" },
    };

    expect(projectTransportMutation(snapshot, "transport.source.live", {})).toMatchObject({
      source: "live",
    });
    expect(projectTransportMutation(live, "transport.source.file", {})).toMatchObject({
      source: "file",
      live: { state: "stopped" },
    });
    expect(
      projectTransportMutation(live, "transport.file.select", { sessionId: "file-1" })
    ).toMatchObject({
      source: "file",
      live: { state: "stopped" },
      files: { activeId: "file-1" },
    });
    expect(
      projectTransportMutation(snapshot, "transport.file.remove", { sessionId: "file-1" })
    ).toMatchObject({
      files: { activeId: null, sessions: [] },
    });
    const withFallback = structuredClone(snapshot);
    withFallback.files.sessions.push({ ...withFallback.files.sessions[0], id: "file-2" });
    expect(
      projectTransportMutation(withFallback, "transport.file.remove", { sessionId: "file-1" })
    ).toMatchObject({
      files: { activeId: "file-2", sessions: [expect.objectContaining({ id: "file-2" })] },
    });
    expect(projectTransportMutation(snapshot, "transport.file.clear", {})).toMatchObject({
      files: { activeId: null, analyzingId: null, sessions: [] },
    });
    expect(snapshot.source).toBe("file");
    expect(snapshot.files.sessions).toHaveLength(1);
  });
});

describe("selectImportTrack", () => {
  const track = (index, defaultTrack = false) => ({ index, codec: "aac", defaultTrack });
  const probe = (tracks) => ({
    path: "C:/movie.mkv",
    selectedTrack: tracks[0],
    audioTracks: tracks,
  });
  const refusalOf = (run) => {
    try {
      run();
    } catch (error) {
      return error;
    }
    return null;
  };

  it("takes the only track without an index", () => {
    expect(selectImportTrack(probe([track(1)])).selectedTrack.index).toBe(1);
  });

  it("refuses several tracks without an index and lists them", () => {
    expect(refusalOf(() => selectImportTrack(probe([track(1, true), track(2)])))).toMatchObject({
      reason: "fileTrackSelectionRequired",
      path: "$.params.trackIndex",
      details: { path: "C:/movie.mkv", tracks: [{ index: 1 }, { index: 2 }] },
    });
  });

  it("selects the requested track and refuses an unknown one", () => {
    const tracks = [track(1, true), track(2)];
    expect(selectImportTrack(probe(tracks), 2).selectedTrack.index).toBe(2);
    expect(refusalOf(() => selectImportTrack(probe(tracks), 5))).toMatchObject({
      reason: "invalidTransport",
      path: "$.params.trackIndex",
      code: -32602,
    });
  });
});
