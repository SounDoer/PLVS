/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook } from "@testing-library/react";
import { WorkspaceProvider } from "../workspace/WorkspaceContext.jsx";
import { BlockingEditorsProvider } from "../hooks/BlockingEditorsContext.jsx";
import { UiNavigationProvider } from "../uiNavigation/UiNavigationContext.jsx";
import { LoudnessProfileProvider } from "../hooks/LoudnessProfileContext.jsx";
import { SettingsProvider } from "../settings/SettingsContext.jsx";
import { presetsStore, settingsStore, workspaceStore } from "../persistence/index.js";
import { stubMatchMedia } from "../testing/matchMedia.js";
import {
  MeterRuntimeProvider,
  useMeterRuntime,
  useMeterRuntimeAssembly,
} from "./MeterRuntimeContext.jsx";
import { SourceActionsProvider } from "./SourceActionsContext.jsx";
import {
  DisplaySnapshotProvider,
  useDisplaySnapshot,
  useDisplaySummary,
  useStoppedDisplay,
} from "./DisplaySnapshotContext.jsx";

function mount() {
  const seen = {
    assembly: /** @type {ReturnType<typeof useMeterRuntimeAssembly>} */ (null),
    runtime: /** @type {ReturnType<typeof useMeterRuntime>} */ (null),
    summary: /** @type {ReturnType<typeof useDisplaySummary>} */ (null),
    stopped: null,
    snapshot: /** @type {ReturnType<typeof useDisplaySnapshot>} */ (null),
  };
  function Probe() {
    seen.assembly = useMeterRuntimeAssembly();
    seen.runtime = useMeterRuntime();
    seen.summary = useDisplaySummary();
    seen.snapshot = useDisplaySnapshot();
    seen.stopped = useStoppedDisplay();
    return null;
  }
  render(
    <WorkspaceProvider>
      <MeterRuntimeProvider>
        <BlockingEditorsProvider>
          <UiNavigationProvider>
            <LoudnessProfileProvider>
              <SettingsProvider>
                <SourceActionsProvider>
                  <DisplaySnapshotProvider>
                    <Probe />
                  </DisplaySnapshotProvider>
                </SourceActionsProvider>
              </SettingsProvider>
            </LoudnessProfileProvider>
          </UiNavigationProvider>
        </BlockingEditorsProvider>
      </MeterRuntimeProvider>
    </WorkspaceProvider>
  );
  return seen;
}

describe("DisplaySnapshotProvider", () => {
  beforeEach(() => {
    localStorage.clear();
    stubMatchMedia();
    settingsStore.reset();
    workspaceStore.reset();
    presetsStore.reset();
  });

  it("reports no channels before any frame and follows the live frame's channel count", () => {
    const seen = mount();

    expect(seen.snapshot.channelCount).toBe(0);
    expect(seen.snapshot.hasHistoryData).toBe(false);

    act(() => seen.assembly.display.setAudio((current) => ({ ...current, peakDb: [-3, -4, -5] })));

    expect(seen.snapshot.channelCount).toBe(3);
    expect(seen.snapshot.displayAudio.peakDb).toEqual([-3, -4, -5]);
  });

  it("keeps the summary stable across meter frames and follows in-place history writes", () => {
    const seen = mount();
    const initial = seen.summary;
    const publish = () =>
      act(() => seen.assembly.display.setAudio((current) => ({ ...current, peakDb: [-8, -4] })));
    publish();
    expect(seen.summary).toBe(initial);
    expect(seen.snapshot.displayAudio.peakDb).toEqual([-8, -4]);
    const intake = seen.assembly.routing.intakeRef.current;
    intake.pushHistRow({ timestampMs: 100 }, 1);
    publish();
    const first = seen.summary;
    expect(first).not.toBe(initial);
    expect(first.hasHistoryData).toBe(true);
    expect(first.histSourceList).toHaveLength(1);
    intake.pushHistRow({ timestampMs: 200 }, 1);
    publish();
    expect(seen.summary.histSourceList).toBe(first.histSourceList);
    expect(seen.summary.histSourceList).toHaveLength(1);
    expect(seen.summary.histSourceList.at(0).timestampMs).toBe(200);
    expect(seen.summary.historyVersion).toBeGreaterThan(first.historyVersion);
    expect(seen.summary.sourceTransportState).toBe(first.sourceTransportState);
  });

  it("uses one frozen clock across chart, offset and latest-row selections", () => {
    vi.useFakeTimers();
    try {
      const seen = mount();
      const { display, routing } = seen.assembly;
      const intake = routing.intakeRef.current;
      for (let ms = 130805; ms <= 131405; ms += 100) intake.pushHistRow({ timestampMs: ms }, 10);
      intake.pushWaveformBlocks(
        { startMs: 131416, blockMs: 5, channels: 1, pairs: [-0.5, 0.5] },
        8
      );
      act(() => display.clock.startTimer());
      act(() => vi.advanceTimersByTime(131510));
      const offset = 0.5016777266402787;
      const timestampMs = 131405 - offset * 1000;
      act(() => display.selectSnapshot(offset, { timestampMs }));
      const point = {
        targetTimestampMs: timestampMs,
        scalarTimestampMs: 130905,
        selectedSnapshotTimeMs: 131510 - (131421 - timestampMs),
      };
      expect(seen.snapshot).toMatchObject(point);
      expect(seen.summary.sourceTransportState.statusLabel).toBe("00:02:10");
      intake.pushHistRow({ timestampMs: 132405 }, 10);
      act(() => vi.advanceTimersByTime(1000));
      act(() => display.selectSnapshot(offset));
      expect(seen.snapshot).toMatchObject(point);
      expect(seen.summary.sourceTransportState.statusLabel).toBe("00:02:10");

      act(() => display.setSelectedOffset(0));
      expect(seen.snapshot.selectedSnapshotTimeMs).toBe(131494);
      act(() => display.selectSnapshot(0, { timestampMs: 131415 }));
      expect(seen.snapshot.selectedSnapshotTimeMs).toBe(131504);
      act(() => display.selectSnapshot(0));
      expect(seen.snapshot.selectedSnapshotTimeMs).toBe(131494);
      act(() => display.clearSnapshot());
      expect(seen.snapshot.selectedSnapshotTimeMs).toBeNull();
      act(() => display.selectSnapshot(0));
      expect(seen.snapshot.selectedSnapshotTimeMs).toBe(132510);
    } finally {
      vi.useRealTimers();
    }
  });

  it("seeds a stopped follower from the Live edge behind the frozen selection", () => {
    const seen = mount();
    const { display, routing } = seen.assembly;
    routing.intakeRef.current.pushHistRow({ timestampMs: 100, peakDb: [-25, -25] }, 10);
    act(() => display.selectSnapshot(0, { timestampMs: 100 }));
    const latest = { ...display.latestAudioRef.current, peakDb: [-4, -5] };
    display.latestAudioRef.current = latest;
    act(() => display.selectSnapshot(0, { timestampMs: 101 }));
    expect(seen.stopped.displayAudio).toBe(latest);
    expect(seen.snapshot.displayAudio).not.toBe(latest);
    act(() => seen.runtime.startLive());
    expect(seen.stopped).toBeNull();
  });

  it("describes the transport pill: ready, then running", () => {
    const seen = mount();

    expect(seen.summary.sourceTransportState).toMatchObject({
      sourceLabel: "Live",
      statusLabel: "Ready",
      actionKind: "startLive",
    });

    act(() => seen.runtime.startLive());

    expect(seen.summary.sourceTransportState).toMatchObject({
      chromeState: "live",
      actionKind: "stopLive",
    });
  });

  it("advances the running transport clock without meter frames", async () => {
    vi.useFakeTimers();
    try {
      const seen = mount();
      await act(async () => {
        seen.runtime.startLive();
      });

      expect(seen.summary.sourceTransportState.statusLabel).toBe("00:00:00");
      act(() => vi.advanceTimersByTime(2_200));

      expect(seen.snapshot.channelCount).toBe(0);
      expect(seen.summary.sourceTransportState.statusLabel).toBe("00:00:02");

      act(() => seen.assembly.display.selectSnapshot(0.5));
      const snapshotTime = seen.summary.sourceTransportState.statusLabel;
      act(() => vi.advanceTimersByTime(2_000));
      expect(seen.summary.sourceTransportState.statusLabel).toBe(snapshotTime);

      act(() => seen.assembly.display.clearSnapshot());
      expect(seen.summary.sourceTransportState.statusLabel).toBe("00:00:04");
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses the hook outside the provider", () => {
    expect(() => renderHook(() => useDisplaySnapshot())).toThrow(
      "useDisplaySnapshot must be used inside DisplaySnapshotProvider"
    );
  });

  it("keeps displaying the successful audio while a replacement is staged, then swaps on completion", async () => {
    const seen = mount();
    act(() => seen.runtime.switchSource("file"));
    act(() => seen.runtime.beginFileAnalysis("C:/mix.wav", {}));
    const id = seen.runtime.activeFileId;
    act(() => {
      seen.assembly.ledger.updateSession(id, (entry) => ({
        ...entry,
        state: "complete",
        summary: { integratedLufs: -23 },
        audio: { peakDb: [-3, -4], integrated: -23 },
      }));
      seen.assembly.ledger.setAnalyzingFileId(null);
    });
    act(() => seen.assembly.display.selectSnapshot(0.1));
    await act(async () => {
      await seen.runtime.reanalyzeFile(id, {});
    });
    expect(seen.assembly.display.selectedOffset).toBe(0.1);
    act(() => seen.assembly.display.clearSnapshot());
    act(() => seen.assembly.display.setAudio((audio) => ({ ...audio, integrated: -8 })));
    expect(seen.snapshot.displayAudio.integrated).toBe(-23);
    act(() =>
      seen.assembly.ledger.updateSession(id, (entry) => ({
        ...entry,
        state: "complete",
        summary: { integratedLufs: -20 },
        audio: { peakDb: [-1, -2], integrated: -20 },
      }))
    );
    expect(seen.snapshot.displayAudio.integrated).toBe(-20);
    expect(seen.snapshot.displayAudio.peakDb).toEqual([-1, -2]);
  });
});
