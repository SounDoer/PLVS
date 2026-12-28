import { expect, it } from "vitest";
import { displayFooter, displayTransport } from "./displayPresentation.js";

it("hides the Live input for File readers and restores it on return", () => {
  for (const followDesktop of [true, false]) {
    const reader = { followDesktop, profileDocument: { name: "Mix" } };
    expect(displayFooter({ ...reader, sourceMode: "file" }, "Output · Speakers", {})).toMatchObject(
      { sourceLabel: "", loudnessProfileName: "Mix" }
    );
    expect(displayFooter(reader, "Output · Speakers", {}).sourceLabel).toBe("Output · Speakers");
  }
});

const live = {
  sourceMode: "live",
  liveLifecycle: "running",
  elapsedMs: 63000,
  selectedOffset: -1,
  canClear: true,
};

it("requires explicit control and a settled Live state for each action", () => {
  expect(displayTransport(live)).toMatchObject({
    sourceLocked: true,
    canClear: false,
    state: { statusLabel: "00:01:03", actionKind: null, primaryActionDisabled: true },
  });
  expect(displayTransport(live, true)).toMatchObject({
    canClear: true,
    state: { actionKind: "stopLive" },
  });
  expect(
    displayTransport({ ...live, liveLifecycle: "stopped", canClear: false }, true)
  ).toMatchObject({
    canClear: false,
    state: { statusLabel: "Ready", actionKind: "startLive" },
  });
  for (const liveLifecycle of ["starting", "stopping"]) {
    expect(displayTransport({ ...live, liveLifecycle }, true)).toMatchObject({
      busy: true,
      canClear: false,
      state: { actionKind: null, primaryActionDisabled: true },
    });
  }
});

it("keeps an unavailable frozen time distinct from the current Live clock", () => {
  expect(
    displayTransport({ ...live, selectedOffset: 4, readState: "pending" }, true)
  ).toMatchObject({
    timeMs: null,
    busy: true,
    state: { statusLabel: "—", chromeState: "snapshot", actionKind: "returnToLive" },
  });
  expect(displayFooter({ followDesktop: true }, null, {})).toEqual({
    sourceLabel: "Not connected",
    loudnessProfileName: null,
    activePresetName: null,
  });
});

it("shows the selected File and cursor without granting actions during background work", () => {
  const fileSession = {
    id: "shown",
    fileName: "Mix.wav",
    state: "complete",
    summary: { durationMs: 12000 },
  };
  const input = {
    ...live,
    sourceMode: "file",
    fileSession,
    preparingFileId: "another",
    fileTaskBusy: true,
  };
  expect(displayTransport(input, true)).toMatchObject({
    busy: true,
    canClear: false,
    running: false,
    timeMs: 12000,
    state: { statusLabel: "00:00:12", actionKind: null },
  });
  expect(
    displayTransport({ ...input, selectedOffset: 5, targetTimestampMs: 7000 }, true)
  ).toMatchObject({
    timeMs: 7000,
    state: { statusLabel: "00:00:07", actionKind: null, primaryActionDisabled: true },
  });
  const attempt = {
    ...fileSession,
    state: "analyzing",
    progress: 0.25,
    attempt: { metadata: { durationMs: 12000 } },
  };
  expect(displayTransport({ ...input, fileSession: attempt }, true).state).toMatchObject({
    statusLabel: "25%",
    actionKind: null,
  });
});
