import { describe, expect, it } from "vitest";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";
import { DEFAULT_PANEL_CONTROLS } from "../lib/panelControls.js";
import {
  deriveAnalysisRequests,
  reconcileFilePanels,
  livePanelSubscriptions,
  spectrumHoldSubscriptions,
  deriveRetainedAnalysisKeys,
  spectrumRequestKeyFromControls,
  stereoMapRequestKeyFromControls,
  vectorscopeRequestKeyFromControls,
} from "./analysisRequests.js";

/** @returns {import("../workspace/types.js").LeafNode} */
function leaf(ids) {
  return { type: "leaf", tabs: ids, activeTab: ids[0] };
}

/** @param {{ panelsById: any, panelOrder?: string[], panelControlsById?: any, tree?: any }} options */
function state({ panelsById, panelOrder = Object.keys(panelsById), panelControlsById = {}, tree }) {
  return {
    tree: tree ?? leaf(panelOrder),
    panelsById,
    panelOrder,
    panelControlsById,
  };
}

it("subscribes Hold and Decay tabs to one computation, excluding Off and Spectrogram", () => {
  const panelsById = Object.fromEntries(
    ["a", "b", "c", "d", "e"].map((id) => [
      id,
      { id, moduleId: id === "c" ? "spectrogram" : "spectrum" },
    ])
  );
  const workspace = state({
    panelsById,
    panelControlsById: Object.fromEntries(
      Object.keys(panelsById).map((id) => [
        id,
        { spectrumMaxHold: id === "d" ? "decay" : id === "e" ? "off" : "hold" },
      ])
    ),
  });
  const { spectrumRequests } = deriveAnalysisRequests({ ...DEFAULT_WORKSPACE_STATE, ...workspace });
  expect(spectrumRequests).toHaveLength(1);
  const key = spectrumRequests[0].key;
  expect(spectrumHoldSubscriptions(workspace, spectrumRequests)).toEqual([
    { panelId: "a", key, mode: "hold" },
    { panelId: "b", key, mode: "hold" },
    { panelId: "d", key, mode: "decay" },
  ]);
});

function stereoMapControls(first, second, overrides = {}) {
  return {
    stereoMapPair: { x: first, y: second },
    stereoMapSpeedPercent: 25,
    stereoMapOctaveSmoothing: "1/12",
    ...overrides,
  };
}

describe("analysisRequests", () => {
  it("requests one shared spatial history across panels and display modes", () => {
    const panelsById = Object.fromEntries(
      ["first", "second"].map((id) => [id, { id, moduleId: "spatial-scope" }])
    );
    const make = (ids) =>
      state({
        panelsById,
        tree: leaf(ids),
        panelControlsById: { second: { spatialScopeFrequencyBands: true } },
      });
    for (const ids of [[], ["first"], ["second"], ["first", "second"]]) {
      const requests = deriveAnalysisRequests(
        /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (make(ids))
      );
      expect(Boolean(requests.spatialFrequency)).toBe(ids.length > 0);
      expect(requests.spectrumRequests).toEqual([]);
    }
  });

  it("keeps every optional Grid display control out of analysis identity", () => {
    const panelsById = {
      loudness: { id: "loudness", moduleId: "loudness" },
      spectrum: { id: "spectrum", moduleId: "spectrum" },
      spectrogram: { id: "spectrogram", moduleId: "spectrogram" },
      stereo: { id: "stereo", moduleId: "stereo-map" },
    };
    const baselineControls = Object.fromEntries(
      Object.keys(panelsById).map((panelId) => [panelId, { ...DEFAULT_PANEL_CONTROLS }])
    );
    const baseline = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({ panelsById, panelControlsById: baselineControls })
      )
    );
    const withGrids = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({
          panelsById,
          panelControlsById: {
            ...baselineControls,
            loudness: { ...baselineControls.loudness, loudnessGrid: true },
            spectrum: { ...baselineControls.spectrum, spectrumGrid: true },
            spectrogram: { ...baselineControls.spectrogram, spectrogram3dFloor: true },
            stereo: {
              ...baselineControls.stereo,
              stereoMapGrid: true,
            },
          },
        })
      )
    );

    expect(withGrids).toEqual(baseline);
  });

  it("keeps Vectorscope Polar Sample persistence out of request identity", () => {
    const baseline = vectorscopeRequestKeyFromControls(DEFAULT_PANEL_CONTROLS);

    expect(
      vectorscopeRequestKeyFromControls({
        ...DEFAULT_PANEL_CONTROLS,
        vectorscopePolarSamplePersistenceMs: 0,
      })
    ).toBe(baseline);
    expect(
      vectorscopeRequestKeyFromControls({
        ...DEFAULT_PANEL_CONTROLS,
        vectorscopePolarSamplePersistenceMs: 1000,
      })
    ).toBe(baseline);
  });

  it("keeps the same spectral request until the last Waveform leaves the tree", () => {
    const panelsById = { w: { id: "w", moduleId: "waveform" } };
    const requests = (controls, tree = leaf(["w"])) =>
      deriveAnalysisRequests(
        /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
          state({ panelsById, tree, panelControlsById: { w: controls } })
        )
      );
    const hidden = requests({ waveformFrequencyColor: false, waveformCentroid: false });
    expect(hidden.spectralWaveform).toBe(true);
    expect(requests({ waveformFrequencyColor: true })).toEqual(hidden);
    expect(requests({ waveformCentroid: true })).toEqual(hidden);
    expect(requests({}, leaf([])).spectralWaveform).toBe(false);
  });

  it("deduplicates identical spectrum requests", () => {
    const s = state({
      panelsById: {
        spectrum: { id: "spectrum", moduleId: "spectrum" },
        "spectrum-2": { id: "spectrum-2", moduleId: "spectrum" },
      },
    });

    const result = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (s)
    );

    expect(result.spectrumRequests).toHaveLength(1);
    expect(result.spectrumRequests[0]).toMatchObject({
      key: "spectrum:pair:0:1:combined:sp25:smoff",
      panelIds: ["spectrum", "spectrum-2"],
      speedPercent: 25,
    });
  });

  it("keeps different spectrum controls as different requests", () => {
    const s = state({
      panelsById: {
        spectrum: { id: "spectrum", moduleId: "spectrum" },
        "spectrum-2": { id: "spectrum-2", moduleId: "spectrum" },
      },
      panelControlsById: {
        spectrum: DEFAULT_PANEL_CONTROLS,
        "spectrum-2": {
          ...DEFAULT_PANEL_CONTROLS,
          spectrumChannel: { type: "single", ch: 2 },
          spectrumView: "ms",
        },
      },
    });

    const requests = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (s)
    ).spectrumRequests;
    expect(requests.map((r) => r.key)).toEqual([
      "spectrum:pair:0:1:combined:sp25:smoff",
      "spectrum:single:2:combined:sp25:smoff",
    ]);
    expect(requests[1].view).toBe("combined");
  });

  it("does not include max hold in the spectrum request key", () => {
    expect(
      spectrumRequestKeyFromControls({ ...DEFAULT_PANEL_CONTROLS, spectrumMaxDecay: false })
    ).toBe(spectrumRequestKeyFromControls({ ...DEFAULT_PANEL_CONTROLS, spectrumMaxDecay: true }));
  });

  it("does not include Y-axis display controls in the spectrum request key", () => {
    expect(
      spectrumRequestKeyFromControls({
        ...DEFAULT_PANEL_CONTROLS,
        spectrumYMaxDb: -24,
        spectrumYRangeDb: 60,
      })
    ).toBe(spectrumRequestKeyFromControls(DEFAULT_PANEL_CONTROLS));
  });

  it("excludes every Stereo Map display-only control from the request key", () => {
    const measurementControls = {
      stereoMapPair: { x: 2, y: 3 },
      stereoMapSpeedPercent: 50,
      stereoMapOctaveSmoothing: "1/6",
    };
    const expected = stereoMapRequestKeyFromControls(measurementControls);

    expect(
      stereoMapRequestKeyFromControls({
        ...measurementControls,
        stereoMapMode: "correlation",
      })
    ).toBe(expected);
    expect(
      stereoMapRequestKeyFromControls({
        ...measurementControls,
        stereoMapMaxHold: "hold",
      })
    ).toBe(expected);
    expect(
      stereoMapRequestKeyFromControls({
        ...measurementControls,
        stereoMapXMinFreq: 100,
        stereoMapXMaxFreq: 10000,
      })
    ).toBe(expected);
    expect(
      stereoMapRequestKeyFromControls({
        ...measurementControls,
        stereoMapMonoLossYMinDb: -60,
      })
    ).toBe(expected);
    expect(
      stereoMapRequestKeyFromControls({
        ...measurementControls,
        stereoMapMsRatioYMinDb: -96,
        stereoMapMsRatioYMaxDb: 48,
      })
    ).toBe(expected);
  });

  it("deduplicates matching Stereo Map Workspace instances", () => {
    const result = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({
          panelsById: {
            map: { id: "map", moduleId: "stereo-map" },
            "map-2": { id: "map-2", moduleId: "stereo-map" },
          },
          panelControlsById: {
            map: stereoMapControls(0, 1),
            "map-2": stereoMapControls(0, 1),
          },
        })
      ),
      { channelCount: 2 }
    );

    expect(result.stereoMapRequests).toEqual([
      {
        key: "stereoMap:pair:0:1:sp25:sm12",
        panelIds: ["map", "map-2"],
        pair: { first: 0, second: 1 },
        speedPercent: 25,
        octaveSmoothing: "1/12",
      },
    ]);
  });

  it("deduplicates matching Workspace and future Dock Stereo Map instances", () => {
    const controls = stereoMapControls(0, 1);
    const result = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({
          panelsById: { map: { id: "map", moduleId: "stereo-map" } },
          panelControlsById: { map: controls },
        })
      ),
      {
        channelCount: 2,
        additionalPanelInstances: [{ panelId: "dock-map", moduleId: "stereo-map", controls }],
      }
    );

    expect(result.stereoMapRequests).toHaveLength(1);
    expect(result.stereoMapRequests[0].panelIds).toEqual(["map", "dock:dock-map"]);
  });

  it("keeps distinct Workspace and future Dock Stereo Map requests", () => {
    const workspaceIds = ["map", "map-2", "map-3", "map-4"];
    const result = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({
          panelsById: Object.fromEntries(
            workspaceIds.map((id) => [id, { id, moduleId: "stereo-map" }])
          ),
          panelOrder: workspaceIds,
          panelControlsById: Object.fromEntries(
            workspaceIds.map((id, index) => [id, stereoMapControls(index, index + 1)])
          ),
        })
      ),
      {
        channelCount: 6,
        additionalPanelInstances: [
          {
            panelId: "map",
            moduleId: "stereo-map",
            controls: stereoMapControls(4, 5),
          },
        ],
      }
    );

    expect(result.stereoMapRequests).toHaveLength(5);
    expect(result.stereoMapRequests.at(-1)).toEqual(
      expect.objectContaining({ panelIds: ["dock:map"] })
    );
  });

  it("keeps same-key Workspace and future Dock panel identities distinct", () => {
    const controls = stereoMapControls(0, 1);
    const result = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({
          panelsById: { map: { id: "map", moduleId: "stereo-map" } },
          panelControlsById: { map: controls },
        })
      ),
      {
        channelCount: 2,
        additionalPanelInstances: [{ panelId: "map", moduleId: "stereo-map", controls }],
      }
    );

    expect(result.stereoMapRequests[0].panelIds).toEqual(["map", "dock:map"]);
    expect(new Set(result.stereoMapRequests[0].panelIds).size).toBe(2);
  });

  it("admits more than four unique Stereo Map keys", () => {
    const panelOrder = Array.from({ length: 5 }, (_, index) => `map-${index + 1}`);
    const panelsById = Object.fromEntries(
      panelOrder.map((id) => [id, { id, moduleId: "stereo-map" }])
    );
    const panelControlsById = Object.fromEntries(
      panelOrder.map((id, index) => [id, stereoMapControls(index, index + 1)])
    );

    const result = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({ panelsById, panelOrder, panelControlsById })
      ),
      {
        channelCount: 6,
      }
    );

    expect(result.stereoMapRequests).toHaveLength(5);
  });

  it("derives Spectrum and Stereo Map requests independently", () => {
    const spectrumIds = Array.from({ length: 4 }, (_, index) => `spectrum-${index + 1}`);
    const stereoMapIds = Array.from({ length: 4 }, (_, index) => `map-${index + 1}`);
    const panelOrder = [...spectrumIds, ...stereoMapIds];
    const panelsById = Object.fromEntries([
      ...spectrumIds.map((id) => [id, { id, moduleId: "spectrum" }]),
      ...stereoMapIds.map((id) => [id, { id, moduleId: "stereo-map" }]),
    ]);
    const panelControlsById = Object.fromEntries([
      ...spectrumIds.map((id, index) => [
        id,
        { ...DEFAULT_PANEL_CONTROLS, spectrumChannel: { type: "single", ch: index } },
      ]),
      ...stereoMapIds.map((id, index) => [id, stereoMapControls(index, index + 1)]),
    ]);

    const result = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({ panelsById, panelOrder, panelControlsById })
      ),
      {
        channelCount: 5,
      }
    );

    expect(result.spectrumRequests).toHaveLength(4);
    expect(result.stereoMapRequests).toHaveLength(4);
  });

  it("does not request Stereo Map for mono input or an unavailable pair", () => {
    const workspaceState = state({
      panelsById: { map: { id: "map", moduleId: "stereo-map" } },
      panelControlsById: { map: stereoMapControls(0, 1) },
    });

    expect(
      deriveAnalysisRequests(
        /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (workspaceState),
        { channelCount: 1 }
      ).stereoMapRequests
    ).toEqual([]);

    const unavailablePairState = state({
      panelsById: { map: { id: "map", moduleId: "stereo-map" } },
      panelControlsById: { map: stereoMapControls(0, 2) },
    });
    expect(
      deriveAnalysisRequests(
        /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (unavailablePairState),
        { channelCount: 2 }
      ).stereoMapRequests
    ).toEqual([]);
  });

  // A channel count that is not a usable integer means "not known yet", not "not enough channels":
  // it is 0 on a fresh launch and again after every switch to file mode, because it is derived from
  // the shape of the live meter frame. Dropping the request there costs a whole file analysis --
  // the file worker snapshots the request list once at start and never re-reads it, so the run
  // produces no Stereo Map at all. Request it and let the engine bind the pair against the real
  // channel count it decodes.
  it.each([undefined, 0, Number.NaN, 2.5])(
    "still requests Stereo Map when the effective channel count is unknown (%s)",
    (channelCount) => {
      const workspaceState = state({
        panelsById: { map: { id: "map", moduleId: "stereo-map" } },
        panelControlsById: { map: stereoMapControls(0, 1) },
      });

      expect(
        deriveAnalysisRequests(
          /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (workspaceState),
          { channelCount }
        ).stereoMapRequests
      ).toEqual([
        {
          key: "stereoMap:pair:0:1:sp25:sm12",
          panelIds: ["map"],
          pair: { first: 0, second: 1 },
          speedPercent: 25,
          octaveSmoothing: "1/12",
        },
      ]);
    }
  );

  it("deduplicates an additional Stereo Map instance with an existing key", () => {
    const workspaceIds = ["map-1", "map-2", "map-3", "map-4"];
    const result = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({
          panelsById: Object.fromEntries(
            workspaceIds.map((id) => [id, { id, moduleId: "stereo-map" }])
          ),
          panelOrder: workspaceIds,
          panelControlsById: Object.fromEntries(
            workspaceIds.map((id, index) => [id, stereoMapControls(index, index + 1)])
          ),
        })
      ),
      {
        channelCount: 5,
        additionalPanelInstances: [
          {
            panelId: "duplicate",
            moduleId: "stereo-map",
            controls: stereoMapControls(0, 1),
          },
        ],
      }
    );

    expect(result.stereoMapRequests).toHaveLength(4);
    expect(result.stereoMapRequests[0].panelIds).toEqual(["map-1", "dock:duplicate"]);
  });

  it("includes speed in the spectrum request key", () => {
    expect(
      spectrumRequestKeyFromControls({
        ...DEFAULT_PANEL_CONTROLS,
        spectrumSpeedPercent: 25,
      })
    ).toBe("spectrum:pair:0:1:combined:sp25:smoff");
  });

  it("does not include tilt in the spectrum request key", () => {
    // Tilt is display shaping applied on the render side, so two panels that differ only in tilt
    // share one engine consumer and one history slab. See `spectrumTiltOffsets`.
    const tilted = spectrumRequestKeyFromControls({
      ...DEFAULT_PANEL_CONTROLS,
      spectrumTiltDbPerOctave: 1.25,
    });
    expect(tilted).toBe(spectrumRequestKeyFromControls(DEFAULT_PANEL_CONTROLS));
  });

  it("includes spectrogram in spectrum-like requests", () => {
    const s = state({
      panelsById: {
        spectrogram: { id: "spectrogram", moduleId: "spectrogram" },
      },
    });

    expect(
      deriveAnalysisRequests(/** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (s))
        .spectrumRequests[0].panelIds
    ).toEqual(["spectrogram"]);
  });

  it("derives vectorscope pair requests", () => {
    const s = state({
      panelsById: {
        vectorscope: { id: "vectorscope", moduleId: "vectorscope" },
      },
      panelControlsById: {
        vectorscope: {
          ...DEFAULT_PANEL_CONTROLS,
          vectorscopePair: { x: 1, y: 2 },
        },
      },
    });

    expect(
      deriveAnalysisRequests(/** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (s))
        .vectorscopeRequests[0]
    ).toMatchObject({
      key: "vectorscope:pair:1:2",
      pair: { x: 1, y: 2 },
      panelIds: ["vectorscope"],
    });
  });

  it("deduplicates vectorscope modes that use the same pair", () => {
    const s = state({
      panelsById: {
        vectorscope: { id: "vectorscope", moduleId: "vectorscope" },
        "vectorscope-2": { id: "vectorscope-2", moduleId: "vectorscope" },
      },
      panelControlsById: {
        vectorscope: {
          ...DEFAULT_PANEL_CONTROLS,
          vectorscopeMode: "polarSample",
        },
        "vectorscope-2": {
          ...DEFAULT_PANEL_CONTROLS,
          vectorscopeMode: "polarLevel",
          vectorscopePolarLevelMaxHold: "hold",
        },
      },
    });

    expect(
      deriveAnalysisRequests(/** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (s))
        .vectorscopeRequests
    ).toEqual([
      {
        key: "vectorscope:pair:0:1",
        pair: { x: 0, y: 1 },
        panelIds: ["vectorscope", "vectorscope-2"],
      },
    ]);
  });

  it("admits more than four unique Vectorscope keys", () => {
    const panelOrder = Array.from({ length: 5 }, (_, index) => `vectorscope-${index + 1}`);
    const panelsById = Object.fromEntries(
      panelOrder.map((id) => [id, { id, moduleId: "vectorscope" }])
    );
    const panelControlsById = Object.fromEntries(
      panelOrder.map((id, index) => [
        id,
        { ...DEFAULT_PANEL_CONTROLS, vectorscopePair: { x: index, y: index + 1 } },
      ])
    );

    const result = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({ panelsById, panelOrder, panelControlsById })
      )
    );

    expect(result.vectorscopeRequests).toHaveLength(5);
  });

  it("includes every unique request key in panel order", () => {
    const panelsById = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [
        `spectrum-${i + 1}`,
        { id: `spectrum-${i + 1}`, moduleId: "spectrum" },
      ])
    );
    const panelOrder = Object.keys(panelsById);
    const panelControlsById = Object.fromEntries(
      panelOrder.map((id, i) => [
        id,
        {
          ...DEFAULT_PANEL_CONTROLS,
          spectrumChannel: { type: "single", ch: i },
        },
      ])
    );

    const result = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({ panelsById, panelOrder, panelControlsById })
      )
    );

    expect(result.spectrumRequests).toHaveLength(5);
    expect(result.spectrumRequests.map((request) => request.panelIds[0])).toEqual(panelOrder);
  });

  it("ignores stale panels not present in the tree", () => {
    const result = deriveAnalysisRequests(
      /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (
        state({
          panelsById: {
            spectrum: { id: "spectrum", moduleId: "spectrum" },
            "spectrum-2": { id: "spectrum-2", moduleId: "spectrum" },
          },
          panelOrder: ["spectrum", "spectrum-2"],
          tree: leaf(["spectrum"]),
        })
      )
    );

    expect(result.spectrumRequests[0].panelIds).toEqual(["spectrum"]);
  });

  describe("deriveRetainedAnalysisKeys", () => {
    it("keeps a key per open panel", () => {
      const panelsById = {};
      const panelControlsById = {};
      for (let i = 0; i < 5; i += 1) {
        panelsById[`spec-${i}`] = { moduleId: "spectrum" };
        panelControlsById[`spec-${i}`] = {
          ...DEFAULT_PANEL_CONTROLS,
          spectrumSpeedPercent: 10 * (i + 1),
        };
      }
      const retained = deriveRetainedAnalysisKeys(state({ panelsById, panelControlsById }));
      expect(retained.spectrum.size).toBe(5);
    });

    it("puts Spectrogram panels in the Spectrum family and retains open Vectorscope panels", () => {
      const retained = deriveRetainedAnalysisKeys(
        state({
          panelsById: {
            spec: { moduleId: "spectrum" },
            gram: { moduleId: "spectrogram" },
            vec: { moduleId: "vectorscope" },
          },
          panelControlsById: {
            spec: { ...DEFAULT_PANEL_CONTROLS, spectrumView: "ms" },
            gram: { ...DEFAULT_PANEL_CONTROLS, spectrumView: "combined" },
            vec: DEFAULT_PANEL_CONTROLS,
          },
        })
      );
      expect(retained.spectrum.size).toBe(2);
      expect(retained.vectorscope).toContain(
        vectorscopeRequestKeyFromControls(DEFAULT_PANEL_CONTROLS)
      );
    });

    it("keeps a Stereo Map key even when no channel pair is available", () => {
      // deriveAnalysisRequests gates Stereo Map on channelCount, because Rust cannot compute it
      // without a pair. Retention must not: channelCount comes from the live frame shape, so a
      // device blip would otherwise delete hours of history.
      const workspace = state({
        panelsById: { sm: { moduleId: "stereo-map" } },
        panelControlsById: { sm: DEFAULT_PANEL_CONTROLS },
      });
      expect(
        deriveAnalysisRequests(
          /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (workspace),
          { channelCount: 1 }
        ).stereoMapRequests
      ).toHaveLength(0);
      expect(deriveRetainedAnalysisKeys(workspace).stereoMap).toContain(
        stereoMapRequestKeyFromControls(DEFAULT_PANEL_CONTROLS)
      );
    });

    it("shares the same retained measurement across Stereo Map modes", () => {
      const workspace = state({
        panelsById: {
          position: { moduleId: "stereo-map" },
          correlation: { moduleId: "stereo-map" },
        },
        panelControlsById: {
          position: { ...DEFAULT_PANEL_CONTROLS, stereoMapMode: "position" },
          correlation: { ...DEFAULT_PANEL_CONTROLS, stereoMapMode: "correlation" },
        },
      });
      const retained = deriveRetainedAnalysisKeys(workspace);
      const key = stereoMapRequestKeyFromControls(DEFAULT_PANEL_CONTROLS);

      expect(retained.stereoMap).toEqual(new Set([key]));
    });

    it("ignores panels that are not in the tree", () => {
      const retained = deriveRetainedAnalysisKeys({
        tree: leaf(["spec"]),
        panelsById: { spec: { moduleId: "spectrum" }, gone: { moduleId: "vectorscope" } },
        panelOrder: ["spec", "gone"],
        panelControlsById: {},
      });
      expect(retained.spectrum.size).toBe(1);
      expect(retained.vectorscope.size).toBe(0);
    });
  });

  describe("subset invariant: every computed key is retained", () => {
    // The load-bearing property of the whole eviction feature: deriveAnalysisRequests' output must
    // always be a subset of deriveRetainedAnalysisKeys' output, for every request-producing module.
    // If a key Rust is actively computing is ever missing from the retained set, FrameIntake's
    // sweep deletes that slab every grace period -- silently, with no error and no failing test
    // other than this one.
    const FAMILIES = [
      { requestField: "spectrumRequests", retainedField: "spectrum" },
      { requestField: "vectorscopeRequests", retainedField: "vectorscope" },
      { requestField: "stereoMapRequests", retainedField: "stereoMap" },
    ];

    it("keeps every computed key inside the retained set", () => {
      const workspace = state({
        panelsById: {
          spectrum: { id: "spectrum", moduleId: "spectrum" },
          spectrogram: { id: "spectrogram", moduleId: "spectrogram" },
          vectorscope: { id: "vectorscope", moduleId: "vectorscope" },
          map: { id: "map", moduleId: "stereo-map" },
        },
        panelControlsById: {
          spectrum: DEFAULT_PANEL_CONTROLS,
          spectrogram: { ...DEFAULT_PANEL_CONTROLS, spectrumChannel: { type: "single", ch: 2 } },
          vectorscope: { ...DEFAULT_PANEL_CONTROLS, vectorscopePair: { x: 1, y: 2 } },
          map: stereoMapControls(0, 1),
        },
      });

      const requested = deriveAnalysisRequests(
        /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ (workspace),
        { channelCount: 2 }
      );
      const retained = deriveRetainedAnalysisKeys(workspace);

      for (const { requestField, retainedField } of FAMILIES) {
        const requestedKeys = requested[requestField].map((request) => request.key);
        expect(requestedKeys.length).toBeGreaterThan(0);
        const missing = requestedKeys.filter((key) => !retained[retainedField].has(key));
        expect(
          missing,
          `${requestField} key(s) missing from retained.${retainedField}: ${JSON.stringify(missing)}`
        ).toEqual([]);
      }
    });
  });
});

it("keeps File Hold and the Polar fan without subscribing to Live Decay", () => {
  const workspace = state({
    panelsById: Object.fromEntries(
      ["spectrum", "vectorscope", "stereo-map", "held"].map((id) => [
        id,
        { id, moduleId: id === "held" ? "spectrum" : id },
      ])
    ),
    panelControlsById: {
      spectrum: { spectrumMaxHold: "decay" },
      held: { spectrumMaxHold: "hold" },
      vectorscope: { vectorscopeMode: "polarLevel", vectorscopePolarLevelMaxHold: "decay" },
      "stereo-map": { stereoMapMaxHold: "decay" },
    },
  });
  const requests = deriveAnalysisRequests({ ...DEFAULT_WORKSPACE_STATE, ...workspace });
  let peaks, holds;
  reconcileFilePanels(
    {
      livePanelPeaks: { reconcile: (value) => (peaks = value) },
      liveSpectrumHolds: { reconcile: (value) => (holds = value) },
    },
    workspace,
    requests
  );
  expect(holds).toMatchObject([{ panelId: "held", mode: "hold" }]);
  expect(peaks.filter((p) => p.kind !== "markers")).toMatchObject([
    { kind: "polar", choice: "off" },
  ]);
  expect(
    livePanelSubscriptions(workspace, requests).peaks.filter((p) => p.choice === "decay")
  ).toHaveLength(2);
  expect(
    spectrumHoldSubscriptions(workspace, requests.spectrumRequests).map((s) => s.mode)
  ).toContain("decay");
});
