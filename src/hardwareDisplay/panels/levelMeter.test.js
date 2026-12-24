import { createLivePanelPeaks } from "../../lib/livePanelPeaks.js";
import { displayFromHello } from "../protocol/capabilities.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDeviceLevelMeter, levelMeterReadings } from "./levelMeter.js";

const profile = {
  rules: [
    { id: "a", metricId: "truePeak", op: ">", value: -1, severity: "fail" },
    { id: "b", metricId: "momentary", op: ">", value: -10, severity: "warn" },
  ],
};

function session(panelControls) {
  const reader = createLivePanelPeaks();
  return (displayAudio, profileDocument = null) => {
    reader.ingest(
      {
        ...displayAudio,
        peakDb: displayAudio.peakDb ?? displayAudio.rmsDb,
        lufsMomentary: displayAudio.momentary,
        lufsShortTerm: displayAudio.shortTerm,
      },
      Date.now()
    );
    return buildDeviceLevelMeter({
      generation: 2,
      panel: 4,
      panelControls,
      displayAudio,
      profileDocument,
      readings: levelMeterReadings({
        panelControls,
        displayAudio,
        peakLabelContext: {},
        livePlayback: reader.playbackMax,
      }),
    });
  };
}

afterEach(() => vi.useRealTimers());

describe("buildDeviceLevelMeter", () => {
  it("words each channel's peak as the desktop does", () => {
    const send = session({ levelMeterMode: "peak", levelMeterTpMaxMarker: false });
    expect(send({ peakDb: [-6.04, -Infinity] })).toEqual({
      type: "panelData",
      generation: 2,
      panel: 4,
      data: { readouts: ["-6.0", "-"] },
      curves: {},
    });
  });

  it("marks TP Max in Peak, in the neutral colour without a profile", () => {
    const send = session({ levelMeterMode: "peak", levelMeterTpMaxMarker: true });
    const audio = { peakDb: [-6, -6], tpMax: -0.5 };
    expect(send(audio).data).toMatchObject({
      readouts: ["-6.0", "-6.0"],
      markerValue: -0.5,
      markerText: "-0.5",
      markerColor: 1,
    });
    expect(send(audio, profile).data.markerColor).toBe(3);
    expect(send({ ...audio, tpMax: -3 }, profile).data.markerColor).toBe(1);
    expect(send({ ...audio, tpMax: -Infinity }).data).not.toHaveProperty("markerValue");
  });

  it.each(["peak", "rms"])("uses Primary Text for the %s marker with Profiles off", (mode) => {
    const send = session({
      levelMeterMode: mode,
      levelMeterAxisMarkerByMode: { [mode]: "readout" },
    });
    const audio = { peakDb: [-4, -8], rmsDb: [-13, -15] };
    expect(send(audio).data.markerColor).toBe(1);
    expect(send(audio, profile).data.markerColor).toBe(1);
  });

  it("has no marker in RMS, and holds each channel's maximum with Playback Max", () => {
    const send = session({
      levelMeterMode: "rms",
      levelMeterPlaybackMax: true,
      levelMeterTpMaxMarker: true,
      levelMeterValueMarker: true,
    });
    send({ rmsDb: [-10, -30], tpMax: -1 });
    expect(send({ rmsDb: [-20, -20], tpMax: -1 }).data).toEqual({ readouts: ["-10.0", "-20.0"] });
  });

  it("restarts Playback Max when signal returns after silence", () => {
    vi.useFakeTimers();
    const send = session({
      levelMeterMode: "momentary",
      levelMeterPlaybackMax: true,
      levelMeterValueMarker: false,
    });
    expect(send({ peakDb: [-3], momentary: -12 }).data.readouts).toEqual(["-12.0"]);
    expect(send({ peakDb: [-3], momentary: -20 }).data.readouts).toEqual(["-12.0"]);
    expect(send({ peakDb: [-100], momentary: -60 }).data.readouts).toEqual(["-12.0"]);
    vi.advanceTimersByTime(500);
    expect(send({ peakDb: [-9], momentary: -25 }).data.readouts).toEqual(["-25.0"]);
  });

  it("floats the M value on a vertical scale in place of the bar's number", () => {
    const controls = {
      levelMeterMode: "momentary",
      levelMeterValueMarker: true,
      levelMeterPlaybackMax: false,
    };
    const vertical = session(controls);
    expect(vertical({ peakDb: [-3], momentary: -8 }, profile).data).toEqual({
      readouts: [""],
      markerValue: -8,
      markerText: "-8.0",
      markerColor: 2,
    });
    expect(vertical({ peakDb: [-100], momentary: -Infinity }).data).toEqual({ readouts: ["-"] });
    expect(vertical({ peakDb: [-3], momentary: -819.1 }).data).toEqual({ readouts: ["-"] });
    const across = session({ ...controls, levelMeterOrientation: "left-to-right" });
    expect(across({ peakDb: [-3], momentary: -8 }).data.readouts).toEqual(["-8.0"]);
  });

  it("uses only the current reader after the previous owner is removed", () => {
    const settings = { levelMeterMode: "momentary", levelMeterPlaybackMax: true };
    const loud = session(settings);
    const quiet = session(settings);
    expect(loud({ peakDb: [-3], momentary: -10 }).data.readouts).toEqual(["-10.0"]);
    expect(quiet({ peakDb: [-3], momentary: -25 }).data.readouts).toEqual(["-25.0"]);
  });
});

it("keeps the shared Sample Peak Max independent of Decay and the bar", () => {
  const send = session({
    levelMeterMode: "peak",
    levelMeterMaxHold: "decay",
    levelMeterReadoutByMode: { peak: "samplePeakMax" },
    levelMeterAxisMarkerByMode: { peak: "readout" },
  });
  expect(send({ peakDb: [-30, -40], samplePeakMaxByChannel: [-3, -7] }).data).toMatchObject({
    readouts: ["-3.0", "-7.0"],
    markerValue: -3,
  });
});

it("sends per-channel acceleration ages only with an active timed checkpoint", () => {
  const send = (envelope) =>
    buildDeviceLevelMeter({
      generation: 1,
      panel: 1,
      readings: [-20, -25],
      panelControls: { levelMeterMode: "peak", levelMeterMaxHold: "decay" },
      displayAudio: {},
      envelope,
      decayAgeMs: [300, 0, 500],
      display: displayFromHello({ moduleChannels: { levelMeter: 2 } }),
    }).data;
  expect(send([-20, -8, 0, -25, -10, 500, -25, -18, 0]).decayAgeMs).toEqual([300, 0]);
  expect(send([]).decayAgeMs).toBeUndefined();
});

it("limits held channels and the Readout marker while retaining all-channel TP Max", () => {
  const send = (marker) =>
    buildDeviceLevelMeter({
      generation: 1,
      panel: 1,
      display: displayFromHello({ limits: { maxChannels: 12 }, moduleChannels: { levelMeter: 2 } }),
      readings: [-12, -9, -1],
      envelope: [-40, -12, -1, -30, -9, -1, -20, -1, -1],
      displayAudio: { tpMax: -0.1 },
      panelControls: {
        levelMeterMode: "peak",
        levelMeterMaxHold: "hold",
        levelMeterReadoutByMode: { peak: "samplePeakMax" },
        levelMeterAxisMarkerByMode: { peak: marker },
      },
    }).data;
  expect(send("readout")).toMatchObject({
    readouts: ["-12.0", "-9.0"],
    peakEnvelope: [-40, -12, -1, -30, -9, -1],
    markerValue: -9,
  });
  expect(send("truePeakMax").markerValue).toBe(-0.1);
});

it("uses the frozen Playback Max without feeding a scrub back to the Live tracker", () => {
  const reader = createLivePanelPeaks();
  reader.ingest({ peakDb: [-10], lufsMomentary: -14 }, 100);
  const frame = {
    panelControls: { levelMeterMode: "momentary", levelMeterPlaybackMax: true },
    peakLabelContext: {},
    livePlayback: reader.playbackMax,
    displayAudio: { peakDb: [-10], momentary: -14 },
  };
  expect(levelMeterReadings(frame)).toEqual([-14]);
  expect(
    levelMeterReadings({
      ...frame,
      snapshotPlaybackMax: () => -26,
      displayAudio: { peakDb: [-1], momentary: -2 },
    })
  ).toEqual([-26]);
  expect(levelMeterReadings({ ...frame, displayAudio: { peakDb: [-20], momentary: -21 } })).toEqual(
    [-14]
  );
});

it("resumes with the intake maximum accumulated while inspecting Snapshot", () => {
  const frame = {
    panelControls: { levelMeterMode: "momentary", levelMeterPlaybackMax: true },
    peakLabelContext: {},
    displayAudio: { peakDb: [-30], momentary: -32 },
    livePlayback: () => -6,
  };
  expect(levelMeterReadings({ ...frame, snapshotPlaybackMax: () => -24 })).toEqual([-24]);
  expect(levelMeterReadings(frame)).toEqual([-6]);
});
