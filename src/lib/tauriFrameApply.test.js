import { describe, expect, it, vi } from "vitest";
import { FrameIntake } from "./FrameIntake.js";
import * as tauriFrameApply from "./tauriFrameApply.js";

import { standIn } from "../testing/standIn.js";
const { buildTauriFrameApply, reduceMeterAudioFrame } = tauriFrameApply;

function makeOptions(overrides = {}) {
  return {
    histMaxSamples: 10,
    visualMaxSamples: 10,
    intake: {
      pushFrame() {},
      pushVisualHistRow() {},
    },
    frameRef: { current: 0 },
    defaultSampleRateRef: { current: 48000 },
    latestAudioRef: {
      current: {
        peakDb: [],
        rmsDb: [],
        samplePeakMaxL: -Infinity,
        samplePeakMaxR: -Infinity,
      },
    },
    setAudio() {},
    ...overrides,
  };
}

describe("buildTauriFrameApply", () => {
  it("records hidden Live peaks through Snapshot without replaying cached rows after clear", () => {
    const intake = new FrameIntake({ live: true });
    const holds = intake.liveSpectrumHolds;
    const a = { panelId: "a", key: "shared" };
    const b = { panelId: "b", key: "shared" };
    holds.reconcile([a, b]);
    const setAudio = vi.fn();
    let frozen = true;
    const { applyFrame } = buildTauriFrameApply({
      ...makeOptions(),
      intake,
      setAudio,
      ackFrames: vi.fn(),
      shouldPublishDisplay: () => !frozen,
    });
    applyFrame({
      bandGridId: 1,
      bandGridCentersHz: [100],
      spectrumResultsByKey: { shared: { smoothDb: [-5] } },
    });
    expect(setAudio).not.toHaveBeenCalled();
    frozen = false;
    holds.reconcile([b, a]);
    holds.read("a", "shared").clear();
    applyFrame({});
    expect(holds.read("a", "shared").primary).toBeNull();
    expect(holds.read("b", "shared").primary[0]).toBe(-5);
    holds.reconcile([a]);
    holds.reconcile([a, b]);
    expect(holds.read("b", "shared").primary).toBeNull();
    applyFrame({ bandGridId: 1, spectrumResultsByKey: { shared: { smoothDb: [-10] } } });
    holds.reconcile([{ ...a, key: "new" }, b]);
    expect(holds.read("a", "new").primary).toBeNull();
    expect(holds.read("a", "shared")).toBeNull();
    expect(holds.read("b", "shared").primary[0]).toBe(-10);
    // A resend of the same grid preserves peaks. A new grid of equal size cannot.
    for (const [id, center, expected] of [
      [1, 100, -10],
      [2, 200, -30],
    ]) {
      applyFrame({
        bandGridId: id,
        bandGridCentersHz: [center],
        spectrumResultsByKey: { shared: { smoothDb: [-30] } },
      });
      expect(holds.read("b", "shared").primary[0]).toBe(expected);
    }
    intake.reset();
    expect(holds.read("b", "shared").primary).toBeNull();
  });
  it("uses the engine's sample maxima even when the peak happened between renders", () => {
    const previous = { samplePeakMaxL: -Infinity, samplePeakMaxR: -Infinity };
    const next = reduceMeterAudioFrame(previous, {
      peakDb: [-35, -41],
      samplePeakMaxByChannel: [-8, -6],
      truePeakMaxByChannel: [-7, -5],
    });
    expect(next.samplePeakMaxByChannel).toEqual([-8, -6]);
    expect(next.truePeakMaxByChannel).toEqual([-7, -5]);
    const reset = reduceMeterAudioFrame(next, {
      samplePeakMaxByChannel: [],
      truePeakMaxByChannel: [-7, -5],
    });
    expect(reset.samplePeakMaxByChannel).toEqual([]);
    expect(reset.truePeakMaxByChannel).toEqual([-7, -5]);
  });

  it("exports the frame reducer as a pure function", () => {
    expect(tauriFrameApply.reduceMeterAudioFrame).toEqual(expect.any(Function));
    const previous = {
      peakDb: [-30],
      rmsDb: [-32],
      samplePeakMaxL: -8,
      samplePeakMaxR: -9,
      spectrumResultsByKey: { old: true },
      vectorscopeResultsByKey: { old: true },
    };

    const next = tauriFrameApply.reduceMeterAudioFrame(previous, {
      peakDb: [-12],
      lufsMomentary: -18,
      lufsMMax: -10,
      lufsStMax: -11,
      truePeakMaxDbtp: -1,
      sampleLDb: -3,
      sampleRDb: -4,
      spectrumResultsByKey: { next: true },
      vectorscopeResultsByKey: { next: true },
    });

    expect(previous).toEqual({
      peakDb: [-30],
      rmsDb: [-32],
      samplePeakMaxL: -8,
      samplePeakMaxR: -9,
      spectrumResultsByKey: { old: true },
      vectorscopeResultsByKey: { old: true },
    });
    expect(next).toMatchObject({
      peakDb: [-12],
      rmsDb: [-32],
      momentary: -18,
      mMax: -10,
      stMax: -11,
      tpMax: -1,
      samplePeakMaxL: -3,
      samplePeakMaxR: -4,
      spectrumResultsByKey: { next: true },
      vectorscopeResultsByKey: { next: true },
    });
  });

  it("reports each dialogue detector failure episode once and keeps the code in audio state", () => {
    const onDialogueDetectionError = vi.fn();
    const latestAudioRef = makeOptions().latestAudioRef;
    const { applyFrame } = buildTauriFrameApply(
      standIn(makeOptions({ latestAudioRef, onDialogueDetectionError }))
    );

    applyFrame({ dialogueDetectionError: "initializationFailed" });
    applyFrame({ dialogueDetectionError: "initializationFailed" });
    expect(latestAudioRef.current.dialogueDetectionError).toBe("initializationFailed");
    expect(onDialogueDetectionError).toHaveBeenCalledTimes(1);
    expect(onDialogueDetectionError).toHaveBeenLastCalledWith(
      "initializationFailed",
      "Dialogue Detection could not start. Programme loudness is still available."
    );

    applyFrame({});
    applyFrame({ dialogueDetectionError: "runtimeFailed" });
    expect(onDialogueDetectionError).toHaveBeenCalledTimes(2);
    expect(onDialogueDetectionError).toHaveBeenLastCalledWith(
      "runtimeFailed",
      "Dialogue Detection stopped. Programme loudness is still available."
    );
  });

  it("updates loudness maxima from the frame payload", () => {
    let audioState = {
      peakDb: [],
      samplePeakMaxL: -Infinity,
      samplePeakMaxR: -Infinity,
      vectorscopePairX: 0,
      vectorscopePairY: 1,
    };
    const setAudio = (next) => {
      audioState = next;
    };
    const latestAudioRef = { current: audioState };
    const { applyFrame } = buildTauriFrameApply(standIn(makeOptions({ setAudio, latestAudioRef })));

    applyFrame({
      peakDb: [],
      lufsMomentary: -18,
      lufsShortTerm: -20,
      lufsMMax: -12.3,
      lufsStMax: -14.5,
      integrated: -23,
      lra: 3.2,
      truePeakMaxDbtp: -1,
      truePeakL: -1.2,
      truePeakR: -1.4,
      sampleLDb: -3,
      sampleRDb: -4,
      correlation: 0.5,
    });

    expect(audioState.mMax).toBe(-12.3);
    expect(audioState.stMax).toBe(-14.5);
    expect(latestAudioRef.current).toBe(audioState);
  });

  it("publishes the raw frame and complete reduced audio in the same handler turn", () => {
    const onReducedFrame = vi.fn();
    const latestAudioRef = makeOptions().latestAudioRef;
    const frame = { seq: 8, peakDb: [-7], rmsDb: [-20], integrated: -23 };
    const { applyFrame } = buildTauriFrameApply(
      standIn(makeOptions({ latestAudioRef, onReducedFrame, shouldPublishDisplay: () => false }))
    );

    applyFrame(frame);

    expect(onReducedFrame).toHaveBeenCalledOnce();
    expect(onReducedFrame).toHaveBeenCalledWith(frame, latestAudioRef.current);
    expect(latestAudioRef.current).toMatchObject({
      peakDb: [-7],
      rmsDb: [-20],
      integrated: -23,
    });
  });

  it("acks the latest seq every 6th frame so the bridge can bound its backlog", () => {
    const ackFrames = vi.fn();
    const { applyFrame } = buildTauriFrameApply(standIn(makeOptions({ ackFrames })));
    for (let i = 1; i <= 12; i++) {
      applyFrame({ peakDb: [], seq: i });
    }
    // frameRef hits 6 and 12 → two acks, each carrying that frame's seq.
    expect(ackFrames.mock.calls).toEqual([[6], [12]]);
  });

  it("does not ack when the frame carries no seq", () => {
    const ackFrames = vi.fn();
    const { applyFrame } = buildTauriFrameApply(standIn(makeOptions({ ackFrames })));
    for (let i = 1; i <= 6; i++) {
      applyFrame({ peakDb: [] });
    }
    expect(ackFrames).not.toHaveBeenCalled();
  });

  it("freezes the live display when shouldDriveDisplay is false but still ingests and acks", () => {
    const setAudio = vi.fn();
    const ackFrames = vi.fn();
    const pushFrame = vi.fn();
    const latest = { marker: "active-source" };
    const latestAudioRef = { current: latest };
    const { applyFrame } = buildTauriFrameApply(
      standIn(
        makeOptions({
          setAudio,
          ackFrames,
          latestAudioRef,
          intake: { pushFrame, pushVisualHistRow() {} },
          shouldDriveDisplay: () => false,
        })
      )
    );

    for (let i = 1; i <= 6; i++) {
      applyFrame({ peakDb: [], seq: i });
    }

    // Display is frozen for the inactive (background) session...
    expect(setAudio).not.toHaveBeenCalled();
    // ...but the analyzing session's intake keeps filling and the bridge keeps draining.
    expect(pushFrame).toHaveBeenCalledTimes(6);
    expect(ackFrames).toHaveBeenCalledWith(6);
    expect(latestAudioRef.current).toBe(latest);
  });

  it("reduces active frames while snapshot publication is paused and keeps ingesting and acking", () => {
    const setAudio = vi.fn();
    const ackFrames = vi.fn();
    const pushFrame = vi.fn();
    const latestAudioRef = {
      current: makeOptions().latestAudioRef.current,
    };
    const { applyFrame } = buildTauriFrameApply(
      standIn(
        makeOptions({
          setAudio,
          ackFrames,
          latestAudioRef,
          intake: { pushFrame, pushVisualHistRow() {} },
          shouldPublishDisplay: () => false,
        })
      )
    );

    for (let i = 1; i <= 6; i++) {
      applyFrame({
        seq: i,
        peakDb: [-20 + i],
        sampleLDb: i === 2 ? -8 : i === 5 ? -3 : undefined,
        sampleRDb: i === 3 ? -7 : i === 6 ? -2 : undefined,
      });
    }

    expect(setAudio).not.toHaveBeenCalled();
    expect(pushFrame).toHaveBeenCalledTimes(6);
    expect(ackFrames).toHaveBeenCalledWith(6);
    expect(latestAudioRef.current).toMatchObject({
      peakDb: [-14],
      samplePeakMaxL: -3,
      samplePeakMaxR: -2,
    });
  });

  it("publishes the reduced latest frame normally in live mode", () => {
    const setAudio = vi.fn();
    const latestAudioRef = { current: makeOptions().latestAudioRef.current };
    const { applyFrame } = buildTauriFrameApply(standIn(makeOptions({ setAudio, latestAudioRef })));

    applyFrame({ peakDb: [-9], lufsMomentary: -12 });

    expect(latestAudioRef.current).toMatchObject({ peakDb: [-9], momentary: -12 });
    expect(setAudio).toHaveBeenCalledOnce();
    expect(setAudio).toHaveBeenCalledWith(latestAudioRef.current);
  });

  it("reads updated history capacities from refs without rebuilding the frame handler", () => {
    const pushFrame = vi.fn();
    const histMaxSamples = { current: 10 };
    const visualMaxSamples = { current: 20 };
    const { applyFrame } = buildTauriFrameApply(
      standIn(
        makeOptions({
          histMaxSamples,
          visualMaxSamples,
          intake: { pushFrame, pushVisualHistRow() {} },
        })
      )
    );

    applyFrame({ peakDb: [] });
    histMaxSamples.current = 30;
    visualMaxSamples.current = 40;
    applyFrame({ peakDb: [] });

    expect(pushFrame.mock.calls[0][1]).toBe(10);
    expect(pushFrame.mock.calls[0][4]).toBe(20);
    expect(pushFrame.mock.calls[1][1]).toBe(30);
    expect(pushFrame.mock.calls[1][4]).toBe(40);
  });

  it("propagates per-key spectrum/vectorscope live results into audio state", () => {
    let audioState = { spectrumResultsByKey: {}, vectorscopeResultsByKey: {} };
    const latestAudioRef = { current: audioState };
    const setAudio = (next) => {
      audioState = next;
    };
    const { applyFrame } = buildTauriFrameApply(standIn(makeOptions({ setAudio, latestAudioRef })));
    const spectrumResultsByKey = { "spectrum:pair:0:1:combined": { smoothDb: [-30, -40] } };
    const vectorscopeResultsByKey = { "vectorscope:pair:0:1": { path: "v" } };
    applyFrame({
      peakDb: [],
      bandGridId: 1,
      bandGridCentersHz: [100, 1000],
      spectrumResultsByKey,
      vectorscopeResultsByKey,
    });
    expect(audioState.spectrumResultsByKey).toBe(spectrumResultsByKey);
    expect(audioState.vectorscopeResultsByKey).toBe(vectorscopeResultsByKey);
  });

  it("carries whether the loudness layout is known, defaulting to known", () => {
    const { reduceMeterAudioFrame } = tauriFrameApply;
    expect(reduceMeterAudioFrame({}, { loudnessLayoutKnown: false }).loudnessLayoutKnown).toBe(
      false
    );
    expect(reduceMeterAudioFrame({}, { loudnessLayoutKnown: true }).loudnessLayoutKnown).toBe(true);
    expect(reduceMeterAudioFrame({ loudnessLayoutKnown: false }, {}).loudnessLayoutKnown).toBe(
      false
    );
    expect(reduceMeterAudioFrame({}, {}).loudnessLayoutKnown).toBe(true);
  });

  it("carries the band grid forward across frames that omit it", () => {
    let audioState = { spectrumResultsByKey: {}, vectorscopeResultsByKey: {} };
    const latestAudioRef = { current: audioState };
    const { applyFrame } = buildTauriFrameApply(
      standIn(makeOptions({ setAudio: (next) => (audioState = next), latestAudioRef }))
    );
    const centers = [100, 1000];

    applyFrame({
      peakDb: [],
      bandGridId: 1,
      bandGridCentersHz: centers,
      spectrumResultsByKey: { a: { smoothDb: [-30, -40] } },
    });
    // A later frame sends the id alone; the row still has to arrive plottable.
    applyFrame({
      peakDb: [],
      bandGridId: 1,
      spectrumResultsByKey: { a: { smoothDb: [-31, -41] } },
    });
    expect(audioState.spectrumResultsByKey.a.bandCentersHz).toBe(centers);

    // A grid we were never sent -- its frame was dropped -- must not be plotted against the old
    // one. The engine resends within a second.
    applyFrame({
      peakDb: [],
      bandGridId: 2,
      spectrumResultsByKey: { a: { smoothDb: [-32, -42] } },
    });
    expect(audioState.spectrumResultsByKey).toEqual({});
  });
});

it("clears source roles when the next session has no native metadata", () => {
  const roles = ["R", "L"];
  const state = reduceMeterAudioFrame({}, { autoChannelRoles: roles });
  expect(state.autoChannelRoles).toEqual(roles);
  expect(reduceMeterAudioFrame(state, {}).autoChannelRoles).toBeNull();
});
