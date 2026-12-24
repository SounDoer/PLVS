import { fileSubscriptions } from "./fileViewInstruments.js";
import { reconcileLivePanels, resolveDisplayConfig } from "./displayConfig.js";
import { createLivePanelPeaks } from "../lib/livePanelPeaks.js";
import { createLiveSpectrumHolds } from "../lib/liveSpectrumHolds.js";
import { readSpectrumHold, readPanelPeaks } from "../lib/displayPeakControls.js";
import { describe, expect, it } from "vitest";
import { deriveAnalysisRequests } from "../analysis/analysisRequests.js";
import fixtures from "../../shared/analysis-request-key-fixtures.json";
import {
  deriveDisplayAnalysis,
  deriveBackendAnalysisRequests,
  deriveChannelLabelRuntime,
  deriveDialogueRuntime,
  displayDialogueEnabled,
} from "./appRuntimeDerivations.js";

/** @returns {import("../workspace/types.js").LeafNode} */
function leaf(ids) {
  return { type: "leaf", tabs: ids, activeTab: ids[0] };
}

/** @param {{ panelsById: any, panelOrder?: string[], panelControlsById?: any }} options */
function workspace({ panelsById, panelOrder = Object.keys(panelsById), panelControlsById = {} }) {
  return {
    tree: leaf(panelOrder),
    panelsById,
    panelOrder,
    panelControlsById,
  };
}

describe("app runtime derivations", () => {
  it("sends the wire payload the Rust side declares, built by the real deriver", () => {
    // Chained off deriveAnalysisRequests rather than a hand-written request object: the mapper
    // re-lists the fields the deriver assembled, so a hand-written input can omit a field on
    // both sides and pass while the real payload is missing it. That is exactly how
    // octaveSmoothing shipped absent and blanked every analysis panel.
    // The expected payload lives in the shared fixture, which the Rust test deserializes — so
    // this and SpectrumAnalysisRequest cannot drift apart unnoticed.
    const state = workspace({
      panelsById: { p1: { moduleId: "spectrum" }, p2: { moduleId: "vectorscope" } },
      panelOrder: ["p1", "p2"],
      panelControlsById: {},
    });
    const payload = deriveBackendAnalysisRequests(
      deriveAnalysisRequests(/** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (state))
    );
    expect(payload).toEqual({ ...fixtures.wirePayload, stereoMap: [], spectralWaveform: false });
  });

  it("maps aggregate analysis requests to the backend request shape", () => {
    expect(
      deriveBackendAnalysisRequests({
        spectrumRequests: [
          {
            key: "spectrum:single:2:combined:sp25:smoff",
            channel: { type: "single", ch: 2 },
            view: "combined",
            speedPercent: 25,
            octaveSmoothing: "off",
          },
        ],
        vectorscopeRequests: [{ key: "vectorscope:pair:0:1", pair: { x: 0, y: 1 } }],
        stereoMapRequests: [
          {
            key: "stereoMap:pair:0:1:sp25:sm12",
            pair: { first: 0, second: 1 },
            speedPercent: 25,
            octaveSmoothing: "1/12",
          },
        ],
        spectralWaveform: true,
      })
    ).toEqual({
      spectrum: [
        {
          key: "spectrum:single:2:combined:sp25:smoff",
          channel: { type: "single", ch: 2 },
          view: "combined",
          speedPercent: 25,
          octaveSmoothing: "off",
        },
      ],
      vectorscope: [{ key: "vectorscope:pair:0:1", x: 0, y: 1 }],
      stereoMap: [
        {
          key: "stereoMap:pair:0:1:sp25:sm12",
          pair: { first: 0, second: 1 },
          speedPercent: 25,
          octaveSmoothing: "1/12",
        },
      ],
      spectralWaveform: true,
    });
  });

  it("keeps Stereo Map backend requests byte-equivalent across display-only changes", () => {
    const measurementControls = {
      stereoMapPair: { x: 0, y: 1 },
      stereoMapSpeedPercent: 50,
      stereoMapOctaveSmoothing: "1/6",
    };
    const makePayload = (displayControls) =>
      deriveBackendAnalysisRequests(
        deriveAnalysisRequests(
          /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
            workspace({
              panelsById: { map: { id: "map", moduleId: "stereo-map" } },
              panelControlsById: {
                map: { ...measurementControls, ...displayControls },
              },
            })
          ),
          { channelCount: 2 }
        )
      );

    const baseline = makePayload({});
    const changed = makePayload({
      stereoMapMode: "correlation",
      stereoMapMaxHold: "hold",
      stereoMapXMinFreq: 100,
      stereoMapXMaxFreq: 10000,
      stereoMapMonoLossYMinDb: -60,
      stereoMapMsRatioYMinDb: -96,
      stereoMapMsRatioYMaxDb: 48,
    });

    expect(baseline.stereoMap).toHaveLength(1);
    expect(JSON.stringify(changed.stereoMap)).toBe(JSON.stringify(baseline.stereoMap));
  });

  it("exposes the selected layout id and the roles to send", () => {
    const roles = ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs", "Ltf", "Rtf", "Ltr", "Rtr"];
    const runtime = deriveChannelLabelRuntime({
      channelCount: 12,
      channelLabelOverrides: { 12: roles },
    });

    expect(runtime.channelRoles).toEqual(roles);
    expect(runtime.selectedLayoutId).toBe("7.1.4");
    expect(runtime.overrideLabels).toEqual(roles);
  });

  it("names an 8-channel auto-detected device as 7.1", () => {
    const runtime = deriveChannelLabelRuntime({
      channelCount: 8,
      channelLabelOverrides: {},
    });

    expect(runtime.channelAutoLabels).toEqual(["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"]);
    expect(runtime.selectedLayoutId).toBe("7.1");
  });

  it("shows Stereo for a new 2-channel device without creating an override", () => {
    const runtime = deriveChannelLabelRuntime({
      channelCount: 2,
      channelLabelOverrides: {},
    });

    expect(runtime.channelRoles).toBeNull();
    expect(runtime.channelLabelTokens).toEqual(["L", "R"]);
    expect(runtime.selectedLayoutId).toBe("stereo");
  });

  it("uses an assumed stereo label context while capture is idle", () => {
    const runtime = deriveChannelLabelRuntime({
      channelCount: 0,
      channelLabelOverrides: {},
    });

    expect(runtime.channelAutoLabels).toEqual([]);
    expect(runtime.selectedLayoutId).toBeNull();
    expect(runtime.peakLabelContext).toEqual({
      formatId: "stereo",
      resolvedLayout: undefined,
      overrideLabels: null,
    });
  });

  it("reports Custom only for an explicit role list that matches no layout", () => {
    const runtime = deriveChannelLabelRuntime({
      channelCount: 2,
      channelLabelOverrides: { 2: ["L", "M"] },
    });

    expect(runtime.selectedLayoutId).toBe("custom");
  });

  it("reports an unknown layout and no roles when auto detection cannot identify the format", () => {
    const runtime = deriveChannelLabelRuntime({
      channelCount: 12,
      channelLabelOverrides: {},
    });

    expect(runtime.channelRoles).toBeNull();
    expect(runtime.selectedLayoutId).toBeNull();
    expect(runtime.channelLabelTokens).toEqual(Array.from({ length: 12 }, () => "generic"));
  });

  it("uses an opt-out Live setting independent of Stats visibility", () => {
    expect(deriveDialogueRuntime({})).toEqual({ dialogueGating: true });
    expect(
      deriveDialogueRuntime({ liveDialogueDetection: false, statsVisibleIds: ["dialogueCoverage"] })
    ).toEqual({ dialogueGating: false });
  });

  it.each([true, false])(
    "uses the displayed File result with detection %s despite toolbar edits",
    (enabled) => {
      const settings = { liveDialogueDetection: !enabled, fileDialogueDetection: !enabled };
      const result = { analysisSettings: { dialogue: { enabled } } };
      expect(displayDialogueEnabled("file", settings, result)).toBe(enabled);
      expect(displayDialogueEnabled("file", settings, { successfulResult: result })).toBe(enabled);
      expect(displayDialogueEnabled("file", settings, null)).toBe(!enabled);
      expect(displayDialogueEnabled("live", settings, result)).toBe(!enabled);
    }
  );
});

it("uses native partial roles for labels without persisting a manual selection", () => {
  const runtime = deriveChannelLabelRuntime({
    channelCount: 4,
    channelLabelOverrides: {},
    autoChannelRoles: ["R", "L", "generic", "generic"],
  });
  expect(runtime.channelAutoLabels).toEqual(["R", "L", "Ch 3", "Ch 4"]);
  expect(runtime.peakLabelContext.overrideLabels).toEqual(runtime.channelAutoLabels);
  expect(runtime.channelRoles).toBeNull();
  expect(runtime.selectedLayoutId).toBeNull();
});

it("keeps user overrides ahead of system labels and rejects stale native topology", () => {
  const runtime = deriveChannelLabelRuntime({
    channelCount: 2,
    channelLabelOverrides: { 2: ["L", "R"] },
    autoChannelRoles: ["R", "L"],
  });
  expect(runtime.channelRoles).toEqual(["L", "R"]);
  expect(runtime.peakLabelContext.overrideLabels).toEqual(["L", "R"]);
  expect(
    deriveChannelLabelRuntime({
      channelCount: 2,
      channelLabelOverrides: {},
      autoChannelRoles: ["C"],
    }).channelAutoLabels
  ).toEqual(["L", "R"]);
});

it("keeps equal panel IDs local and resolves channel fallback per display", () => {
  const state = (x, y) =>
    workspace({
      panelsById: { p: { moduleId: "vectorscope" } },
      panelControlsById: { p: { vectorscopePair: { x, y } } },
    });
  const wide = { channelCount: 6 };
  const narrow = { channelCount: 2 };
  const other = state(4, 5);
  const get = (s, t) => deriveDisplayAnalysis(s, t).requests.vectorscope[0].key;
  expect(get(state(0, 1), wide)).toBe("vectorscope:pair:0:1");
  expect(get(other, wide)).toBe("vectorscope:pair:4:5");
  expect(get(other, narrow)).toBe("vectorscope:pair:0:1");
  expect(get(other, wide)).toBe("vectorscope:pair:4:5");
});

it("keeps Dock peaks independent even with the same panel ID and measurement", () => {
  const controls = {
    spectrumMaxHold: "hold",
    spectrumPeakMarkers: true,
    linkFrequencyViewport: false,
    spectrumXMinFreq: 20,
    spectrumXMaxFreq: 20000,
  };
  const state = workspace({
    panelsById: { a: { moduleId: "spectrum" } },
    panelControlsById: { a: controls },
  });
  const dockPanels = [
    { panelId: "a", moduleId: "spectrum", controls },
    {
      panelId: "b",
      moduleId: "vectorscope",
      controls: { vectorscopeMode: "polarLevel", vectorscopePolarLevelMaxHold: "hold" },
    },
    { panelId: "c", moduleId: "stereo-map", controls: { stereoMapMaxHold: "hold" } },
  ];
  const view = resolveDisplayConfig(
    { workspace: state, dockPanels, docked: true },
    { channels: 2 }
  );
  const livePanelPeaks = createLivePanelPeaks(),
    liveSpectrumHolds = createLiveSpectrumHolds();
  const intake = { livePanelPeaks, liveSpectrumHolds };
  const file = fileSubscriptions(view);
  expect(file.holds.map((h) => h.panelId)).toEqual(expect.arrayContaining(["dock:a", "a"]));
  expect(file.peaks.map((h) => h.panelId)).toEqual(
    expect.arrayContaining(["dock:a", "dock:b", "dock:c"])
  );
  reconcileLivePanels(intake, view, 1);
  expect(view.requests.spectrum).toHaveLength(1);
  const key = view.requests.spectrum[0].key;
  liveSpectrumHolds.ingest({ [key]: { bandCentersHz: [100], smoothDb: [-15] } }, 100);
  expect(livePanelPeaks.read("dock:a", key)?.config.kind).toBe("markers");
  expect(livePanelPeaks.read("dock:b", view.derived.vectorscopeRequests[0].key)?.config.kind).toBe(
    "polar"
  );
  expect(livePanelPeaks.read("dock:c", view.derived.stereoMapRequests[0].key)?.config.kind).toBe(
    "stereo"
  );
  const hold = liveSpectrumHolds.read("dock:a", key);
  expect(hold.primary[0]).toBe(-15);
  hold.clear();
  expect(liveSpectrumHolds.read("a", key).primary[0]).toBe(-15);
  reconcileLivePanels(intake, { ...view, docked: false }, 1);
  expect(liveSpectrumHolds.read("dock:a", key)).toBeNull();
  expect(readSpectrumHold(liveSpectrumHolds, "dock:a", key, "hold").primary).toBeNull();
  expect(readPanelPeaks(livePanelPeaks, "dock:a", key).tracker).toBeNull();
  expect(readPanelPeaks(null, "a", key)).toBeNull();
});
