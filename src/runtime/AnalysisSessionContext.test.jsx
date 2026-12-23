/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook } from "@testing-library/react";
import { WorkspaceProvider } from "../workspace/WorkspaceContext.jsx";
import { BlockingEditorsProvider } from "../hooks/BlockingEditorsContext.jsx";
import { UiNavigationProvider } from "../uiNavigation/UiNavigationContext.jsx";
import { LoudnessProfileProvider } from "../hooks/LoudnessProfileContext.jsx";
import { SettingsProvider, useAppSettings } from "../settings/SettingsContext.jsx";
import { SceneGuardProvider } from "../hooks/SceneGuardContext.jsx";
import { DockProvider } from "../dock/DockContext.jsx";
import * as persistence from "../persistence/index.js";
import { presetsStore, settingsStore, workspaceStore } from "../persistence/index.js";
import { stubMatchMedia } from "../testing/matchMedia.js";
import {
  MeterRuntimeProvider,
  useMeterRuntime,
  useMeterRuntimeAssembly,
} from "./MeterRuntimeContext.jsx";
import { useSharedTimeViewport } from "../workspace/useSharedTimeViewport.js";
import { SourceProvider } from "./SourceContext.jsx";
import { SourceActionsProvider, useSourceActions } from "./SourceActionsContext.jsx";
import {
  DisplaySnapshotProvider,
  useDisplayChannels,
  useDisplaySnapshot,
} from "./DisplaySnapshotContext.jsx";
import { AnalysisSessionProvider, useAnalysisSession } from "./AnalysisSessionContext.jsx";
import { useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";

function Providers({ children }) {
  return (
    <WorkspaceProvider>
      <MeterRuntimeProvider>
        <BlockingEditorsProvider>
          <UiNavigationProvider>
            <LoudnessProfileProvider>
              <SettingsProvider>
                <SceneGuardProvider>
                  <DockProvider>
                    <SourceProvider>
                      <SourceActionsProvider>
                        <DisplaySnapshotProvider>
                          <AnalysisSessionProvider>{children}</AnalysisSessionProvider>
                        </DisplaySnapshotProvider>
                      </SourceActionsProvider>
                    </SourceProvider>
                  </DockProvider>
                </SceneGuardProvider>
              </SettingsProvider>
            </LoudnessProfileProvider>
          </UiNavigationProvider>
        </BlockingEditorsProvider>
      </MeterRuntimeProvider>
    </WorkspaceProvider>
  );
}

function mount() {
  const seen = {
    renders: 0,
    actionRenders: 0,
    channelRenders: 0,
    lastPeak: null,
    session: /** @type {ReturnType<typeof useAnalysisSession>} */ (null),
    assembly: /** @type {ReturnType<typeof useMeterRuntimeAssembly>} */ (null),
    settings: /** @type {ReturnType<typeof useAppSettings>} */ (null),
    workspace: /** @type {ReturnType<typeof useWorkspaceStore>} */ (null),
    runtime: /** @type {ReturnType<typeof useMeterRuntime>} */ (null),
    actions: /** @type {ReturnType<typeof useSourceActions>} */ (null),
    viewport: /** @type {ReturnType<typeof useSharedTimeViewport>} */ (null),
  };
  function Probe() {
    seen.lastPeak = useDisplaySnapshot().displayAudio.peakDb?.[0];
    seen.workspace = useWorkspaceStore();
    seen.session = useAnalysisSession();
    seen.assembly = useMeterRuntimeAssembly();
    seen.settings = useAppSettings();
    seen.runtime = useMeterRuntime();
    seen.viewport = useSharedTimeViewport();
    seen.actions = useSourceActions();
    return null;
  }
  function ChannelsOnly() {
    useDisplayChannels();
    seen.channelRenders += 1;
    return null;
  }
  function ActionsOnly() {
    useSourceActions();
    seen.actionRenders += 1;
    return null;
  }
  function SessionOnly() {
    useAnalysisSession();
    seen.renders += 1;
    return null;
  }
  render(
    <Providers>
      <Probe />
      <SessionOnly />
      <ActionsOnly />
      <ChannelsOnly />
    </Providers>
  );
  return seen;
}

describe("AnalysisSessionProvider", () => {
  beforeEach(() => {
    localStorage.clear();
    stubMatchMedia();
    settingsStore.reset();
    workspaceStore.reset();
    presetsStore.reset();
  });

  it("waits for persistence before acknowledging a File-mode Live edit", async () => {
    const seen = mount();
    act(() => seen.runtime.switchSource("file"));
    let saved;
    const barrier = new Promise((resolve) => {
      saved = resolve;
    });
    const flush = vi.spyOn(persistence, "flushPersistence").mockImplementation(async () => {
      await barrier;
    });
    try {
      await act(async () => {
        let completed = false;
        const change = seen.session.changeLiveDialogueDetection(false).then((ok) => {
          completed = ok;
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(flush).toHaveBeenCalled();
        expect(settingsStore.read().liveDialogueDetection).toBe(false);
        expect(completed).toBe(false);
        saved();
        await change;
        expect(completed).toBe(true);
      });
    } finally {
      saved();
      flush.mockRestore();
    }
  });

  it("reports a failed save separately from a rejected measurement change", async () => {
    const seen = mount();
    act(() => seen.runtime.switchSource("file"));
    const flush = vi
      .spyOn(persistence, "flushPersistence")
      .mockRejectedValueOnce(new Error("write failed"));
    try {
      await act(async () => {
        expect(await seen.session.changeLiveDialogueDetection(false)).toBe(false);
      });
      expect(seen.settings.liveDialogueDetection).toBe(false);
      expect(settingsStore.read().liveDialogueDetection).toBe(false);
    } finally {
      flush.mockRestore();
    }
  });

  it("preserves a File attempt's original computed views while current panels differ", () => {
    const seen = mount();
    act(() => {
      seen.runtime.switchSource("file");
      seen.runtime.beginFileAnalysis("C:/mix.wav", {});
    });
    const intake = seen.assembly.routing.fileAnalysisIntake;
    for (let i = 0; i < 9; i++) {
      intake.pushVisualHistRow(
        {
          timestampMs: i * 1000,
          spectrumByKey: { "original-file-request": { bandCentersHz: [1000], smoothDb: [-23] } },
        },
        100,
        48000
      );
    }
    expect(intake.getVisualSpectrumHistByKey("original-file-request").length).toBe(9);
  });

  it("offers stereo choices while idle and follows the channel count", () => {
    const seen = mount();

    expect(seen.session.channelCount).toBe(0);
    expect(seen.session.spectrumChannelOptions.length).toBeGreaterThan(0);

    act(() =>
      seen.assembly.display.setAudio((current) => ({
        ...current,
        peakDb: [-1, -2, -3, -4, -5, -6],
      }))
    );

    expect(seen.session.channelCount).toBe(6);
    expect(seen.session.channelLabelRuntime.channelAutoLabels).toHaveLength(6);
  });

  it("stores a custom channel label for the current channel count and resets it", async () => {
    const seen = mount();
    act(() => seen.assembly.display.setAudio((current) => ({ ...current, peakDb: [-1, -2] })));

    await act(async () => seen.session.setChannelLabelToken(0, "C"));
    expect(seen.settings.channelLabelOverrides[2][0]).toBe("C");
    // Applying measurement rules clears readings for the same source, whose controls stay open.
    expect(seen.session.channelCount).toBe(2);
    expect(seen.session.channelLabelRuntime.channelLabelOverride).toBeTruthy();

    await act(async () => seen.session.resetChannelLabels());
    expect(seen.settings.channelLabelOverrides[2]).toBeUndefined();
  });

  it("keeps saved Live roles independent of File channel labels", async () => {
    settingsStore.patch({ channelLabelOverrides: { 2: ["R", "L"] } });
    const seen = mount();
    const frame = () =>
      act(() =>
        seen.assembly.display.setAudio((audio) => ({
          ...audio,
          peakDb: [-1, -2],
          autoChannelRoles: ["L", "R"],
        }))
      );
    frame();
    expect(seen.session.channelLabelRuntime.channelLabelTokens).toEqual(["R", "L"]);

    await act(async () => seen.runtime.switchSource("file"));
    frame();
    expect(seen.session.channelLabelRuntime.channelLabelTokens).toEqual(["L", "R"]);
    await act(async () => seen.session.setChannelLabelToken(0, "C"));
    expect(seen.settings.channelLabelOverrides[2]).toEqual(["R", "L"]);

    await act(async () => seen.runtime.switchSource("live"));
    frame();
    expect(seen.session.channelLabelRuntime.channelLabelTokens).toEqual(["R", "L"]);
  });

  it.each([
    { automatic: ["L", "R"], expected: undefined },
    { automatic: ["R", "L"], expected: ["L", "R"] },
  ])(
    "selecting Stereo compares the ordered roles against $automatic",
    async ({ automatic, expected }) => {
      settingsStore.patch({ channelLabelOverrides: { 2: ["C", "R"] } });
      const seen = mount();
      act(() =>
        seen.assembly.display.setAudio((audio) => ({
          ...audio,
          peakDb: [-1, -2],
          autoChannelRoles: automatic,
        }))
      );
      await act(async () => seen.session.setChannelLayout("stereo"));
      expect(seen.settings.channelLabelOverrides[2]).toEqual(expected);
    }
  );

  it("keeps source actions independent of meter frames and follows role changes at equal width", () => {
    const seen = mount();
    const frame = (peak, roles, loudnessLayoutKnown = true) =>
      act(() =>
        seen.assembly.display.setAudio((audio) => ({
          ...audio,
          peakDb: [peak, peak],
          autoChannelRoles: roles,
          loudnessLayoutKnown,
        }))
      );
    frame(-2, ["L", "R"]);
    const actions = seen.actionRenders;
    const sessions = seen.renders;
    const channels = seen.channelRenders;
    for (let peak = -3; peak >= -12; peak--) {
      frame(peak, ["L", "R"]);
      expect(seen.lastPeak).toBe(peak);
    }
    expect(seen.channelRenders).toBe(channels);
    expect(seen.actionRenders).toBe(actions);
    expect(seen.renders).toBe(sessions);
    frame(-4, ["R", "L"]);
    expect(seen.channelRenders).toBe(channels + 1);
    expect(seen.session.sourceChannels.layoutId).toBe("custom");
    frame(-4, ["R", "L"], false);
    expect(seen.session.sourceChannels.layoutId).toBeNull();
    expect(seen.session.channelLabelRuntime.channelLabelTokens).toEqual(["R", "L"]);
    expect(seen.actionRenders).toBe(actions);
  });

  it("keeps its consumers still while frames with the same channel count arrive", () => {
    const seen = mount();
    act(() => seen.assembly.display.setAudio((current) => ({ ...current, peakDb: [-1, -2] })));
    const rendersAfterFirstFrame = seen.renders;

    act(() => seen.assembly.display.setAudio((current) => ({ ...current, peakDb: [-7, -8] })));
    act(() => seen.assembly.display.setAudio((current) => ({ ...current, tpMax: -3 })));

    expect(seen.renders).toBe(rendersAfterFirstFrame);
  });

  it("analyses the fallback on a narrower source without rewriting the requested channels", () => {
    workspaceStore.patch({
      tree: DEFAULT_WORKSPACE_STATE.tree,
      panelsById: DEFAULT_WORKSPACE_STATE.panelsById,
      panelOrder: DEFAULT_WORKSPACE_STATE.panelOrder,
      panelControlsById: {
        ...DEFAULT_WORKSPACE_STATE.panelControlsById,
        spectrum: {
          ...DEFAULT_WORKSPACE_STATE.panelControlsById.spectrum,
          spectrumMaxHold: "hold",
          spectrumChannel: { type: "pair", x: 4, y: 5 },
        },
      },
    });
    const seen = mount();
    const holds = seen.assembly.liveIntakeRef.current.liveSpectrumHolds;
    const spectrumKey = () =>
      seen.session.derivedAnalysisRequests.spectrumRequests.find(({ panelIds }) =>
        panelIds.includes("spectrum")
      ).key;
    const spectrumChannels = () =>
      seen.session.derivedAnalysisRequests.spectrumRequests
        .filter(({ panelIds }) => panelIds.includes("spectrum"))
        .map(({ channel }) => channel);
    const stored = () => seen.workspace.state.panelControlsById.spectrum.spectrumChannel;
    const frame = (channels) =>
      act(() =>
        seen.assembly.display.setAudio((current) => ({
          ...current,
          peakDb: Array.from({ length: channels }, () => -20),
        }))
      );

    frame(2);
    expect(spectrumChannels()).toEqual([{ type: "pair", x: 0, y: 1 }]);
    expect(stored()).toEqual({ type: "pair", x: 4, y: 5 });

    const fallback = spectrumKey();
    holds.ingest({ [fallback]: { smoothDb: [-10] } });
    expect(holds.read("spectrum", fallback).primary[0]).toBe(-10);
    frame(10);
    expect(holds.read("spectrum", fallback)).toBeNull();
    expect(holds.read("spectrum", spectrumKey()).primary).toBeNull();
    const wide = spectrumKey();
    holds.ingest({ [wide]: { smoothDb: [-7] } });
    act(() => seen.runtime.switchSource("file"));
    frame(2);
    expect(holds.read("spectrum", wide).primary[0]).toBe(-7);
    act(() => seen.runtime.switchSource("live"));
    frame(10);
    expect(holds.read("spectrum", wide).primary[0]).toBe(-7);
    expect(spectrumChannels()).toEqual([{ type: "pair", x: 4, y: 5 }]);
    expect(stored()).toEqual({ type: "pair", x: 4, y: 5 });
    expect(workspaceStore.read().panelControlsById.spectrum.spectrumChannel).toEqual({
      type: "pair",
      x: 4,
      y: 5,
    });
  });

  it("refuses the hook outside the provider", () => {
    expect(() => renderHook(() => useAnalysisSession())).toThrow(
      "useAnalysisSession must be used inside AnalysisSessionProvider"
    );
  });

  it.each(["header", "runtime"])(
    "restores the Live time range after File review via %s",
    async (path) => {
      const seen = mount();
      const change = (mode) =>
        path === "header" ? seen.actions.onSourceModeChange(mode) : seen.runtime.switchSource(mode);
      const live = { windowSec: 37, offsetSec: 3 };
      act(() => seen.workspace.setAxisViewport("time", live));
      act(() => change("file"));
      await act(async () => {
        seen.runtime.beginFileAnalysis("C:/short.wav", {});
      });
      act(() => {
        seen.assembly.ledger.updateSession(seen.runtime.activeFileId, (entry) => ({
          ...entry,
          state: "complete",
          summary: { durationMs: 12000 },
        }));
        seen.assembly.ledger.setAnalyzingFileId(null);
      });
      expect(seen.viewport.sharedTimeViewport).toEqual({ windowSec: 12, offsetSec: 0 });
      act(() => seen.viewport.setHistoryWindowSec(10));
      await act(async () => persistence.flushPersistence());
      expect(workspaceStore.read().axisViewports.time).toEqual(live);
      act(() => change("live"));
      expect(seen.viewport.sharedTimeViewport).toEqual(live);
    }
  );

  it("honours a Preset applied in File instead of restoring the previous Preset's time", () => {
    const seen = mount();
    act(() => seen.runtime.switchSource("file"));
    const next = { windowSec: 42, offsetSec: 0 };
    act(() =>
      seen.workspace.setView({
        ...seen.workspace.state,
        axisViewports: { ...seen.workspace.state.axisViewports, time: next },
      })
    );
    act(() => seen.viewport.setHistoryWindowSec(10));
    act(() => seen.runtime.switchSource("live"));
    expect(seen.viewport.sharedTimeViewport).toEqual(next);
  });

  it.each([120_000, undefined])(
    "preserves File inspection when Live retention changes (duration %s)",
    async (durationMs) => {
      const seen = mount();
      act(() => seen.runtime.switchSource("file"));
      act(() => seen.runtime.beginFileAnalysis("C:/mix.wav", {}));
      act(() => {
        seen.assembly.ledger.updateSession(seen.runtime.activeFileId, (entry) => ({
          ...entry,
          state: "complete",
          summary: { durationMs },
        }));
        seen.assembly.ledger.setAnalyzingFileId(null);
      });
      act(() => {
        seen.viewport.setHistoryWindowSec(25);
        seen.viewport.setHistoryOffsetSec(7);
        seen.assembly.display.setSelectedOffset(2);
      });
      await act(async () => seen.settings.setHistoryRetentionSec(7200));
      expect(seen.assembly.display.selectedOffset).toBe(2);
      expect(seen.viewport.sharedTimeViewport.windowSec).toBe(25);
      expect(seen.viewport.sharedTimeViewport.offsetSec).toBe(7);
    }
  );

  it("keeps Live Snapshot when Live retention changes", async () => {
    const seen = mount();
    act(() => seen.assembly.display.setSelectedOffset(2));
    await act(async () => seen.settings.setHistoryRetentionSec(7200));
    expect(seen.assembly.display.selectedOffset).toBe(2);
  });
});
