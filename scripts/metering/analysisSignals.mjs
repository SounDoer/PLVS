import { CHANNEL_LAYOUTS } from "../../src/math/channelLayoutTable.js";
import { findSpectrumPeakCandidates } from "../../src/math/spectrumMath.js";
import { deriveStereoMapRow } from "../../src/math/stereoMapMath.js";
import { StereoMapHoldAccumulator } from "../../src/math/stereoMapHold.js";
import { StereoMapModeHistorySlab } from "../../src/lib/StereoMapModeHistorySlab.js";
import { spatialBalance } from "../../src/math/spatialBalance.js";
import { spatialScopeBandRow } from "../../src/math/spatialScopeScene.js";
import {
  density,
  dftTarget,
  displayOffset,
  powerDb,
  scaleFor,
  scopeReference,
  stereoReference,
} from "./analysisReference.mjs";

const rates = [44100, 48000, 88200, 96000, 176400, 192000];
const tau = 2 * Math.PI;
function near(metric, expected, unit, tolerance) {
  return { metric, expected, unit, min: expected - tolerance, max: expected + tolerance };
}
function exact(metric, expected) {
  return { metric, expected };
}
function generator(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 2147483648 - 1;
  };
}
function noise(size, seed, pink = false) {
  const random = generator(seed);
  if (!pink) return Float32Array.from({ length: size }, () => random() / 4);
  // Sum independently refreshed octave layers. Test the actual finite record,
  // without assigning a theoretical slope to a single draw.
  const layers = new Float64Array(12);
  return Float32Array.from({ length: size }, (_, i) => {
    let sum = random();
    for (let j = 0; j < layers.length; j++) {
      if (i % 2 ** j === 0) layers[j] = random();
      sum += layers[j];
    }
    return sum / 16;
  });
}

function indexOfBand(grid, hz) {
  const i = grid.findIndex((value) => Math.abs(value - hz) < 1e-7);
  if (i < 0) throw new Error("Missing analysis band at " + hz + " Hz");
  return i;
}

function spectrum(rate, name, tones, hz, { bins = [], labels = [], split = false } = {}) {
  const scale = scaleFor(rate);
  const frames = 16384 * scale;
  const id = "spectrum/" + rate + "/" + name;
  const step = rate / (4096 * scale);
  const signal = ["white", "pink"].includes(name)
    ? noise(frames, 17, name === "pink")
    : Float32Array.from({ length: frames }, (_, i) =>
        name === "impulse"
          ? i === frames - 361
            ? 0.75
            : 0
          : tones.reduce((sum, f) => sum + 0.4 * Math.sin((tau * f * i) / rate), 0)
      );
  const chunks = split ? [frames - 2049, 1, 997, 1051] : [frames];
  const checks = [exact("lowerHz", 20), exact("upperHz", 20000)];
  for (const f of hz) {
    const level = powerDb(density(signal, rate, f)) + displayOffset;
    const metric = "level @ " + f + " Hz";
    const tolerance = 0.01;
    checks.push(near(metric, dftTarget(id, metric, level, tolerance), "dB", tolerance));
  }
  for (const f of labels) {
    // Test a localized peak, with a frequency limit expressed in native bins.
    checks.push(
      near("peak near " + f + " Hz", f, "Hz", step * 0.05),
      near("bin error @ " + f, 0, "bins", 0.05)
    );
  }
  if (bins.length) {
    const integrated = bins.reduce((sum, k) => sum + density(signal, rate, k * step) * step, 0);
    // Parseval for an on-bin sinusoid with peak 0.4 and a symmetric Hann window.
    const windowPower = 0.4 ** 2 * (3 / 8) * (1 - 1 / (4096 * scale));
    checks.push(
      near("bandPower", integrated, "linear", integrated * 0.001),
      near("windowPower", windowPower, "linear", 1e-6)
    );
  }
  return {
    id,
    kind: "spectrum",
    signals: [signal],
    input: { rate, chunks, tones, seed: 17, bins, stepHz: step },
    reference: "Symmetric Hann DFT, Speed 0, smoothing off, tilt 0",
    checks,
    measure(last, first) {
      const grid = first.bandGridCentersHz;
      const db = last.spectrumResultsByKey.probe.smoothDb;
      if (grid.length !== db.length) throw new Error("Missing Spectrum row");
      const values = { lowerHz: grid[0], upperHz: grid.at(-1) };
      for (const f of hz) values["level @ " + f + " Hz"] = db[indexOfBand(grid, f)];
      if (labels.length) {
        const peaks = findSpectrumPeakCandidates(
          grid.map((fCenter) => ({ fCenter })),
          db,
          { minProminenceDb: 3 }
        );
        for (const f of labels) {
          const freq = peaks.find((p) => Math.abs(p.freq - f) < step * 2)?.freq;
          values["peak near " + f + " Hz"] = freq;
          values["bin error @ " + f] = (freq - f) / step;
        }
      }
      if (bins.length) {
        values.bandPower = bins.reduce(
          (sum, k) => sum + 10 ** ((db[indexOfBand(grid, k * step)] - displayOffset) / 10) * step,
          0
        );
        values.windowPower = values.bandPower;
      }
      return values;
    },
  };
}

export function spectrumFixtures() {
  const cases = [];
  for (const rate of rates) {
    const step = rate / (4096 * scaleFor(rate));
    const hz = 128 * step;
    cases.push(
      spectrum(rate, "on-bin", [hz], [hz], {
        labels: [hz],
        bins: Array.from({ length: 9 }, (_, i) => 124 + i),
        split: rate !== 48000,
      })
    );
    const off = hz + step * 0.375;
    cases.push(spectrum(rate, "off-bin", [off], [hz, hz + step], { labels: [off] }));
  }
  const step = 48000 / 4096;
  const pair = [80 * step, 86 * step];
  cases.push(spectrum(48000, "close-pair", pair, pair, { labels: pair }));
  cases.push(spectrum(48000, "on-bin-split", [1500], [1500], { split: true, labels: [1500] }));
  for (const hz of [20, 20000]) cases.push(spectrum(48000, "edge-" + hz, [hz], [hz]));
  for (const [center, width] of [
    [200, step / 4],
    [2000, step],
  ]) {
    const k = Math.floor(center / width);
    const points = [k * width, (k + 1) * width];
    for (const hz of [...points, center]) cases.push(spectrum(48000, "cross-" + hz, [hz], points));
  }
  for (const name of ["impulse", "white", "pink"]) {
    cases.push(spectrum(48000, name, [], [20, 93.75, 199.21875, 750, 1992.1875, 6000, 20000]));
  }
  return cases;
}

function limit(value) {
  if (value === Infinity) return "aboveRange";
  if (value === -Infinity) return "belowRange";
  return value;
}

function stereo(
  name,
  {
    rate = 48000,
    left = 0.5,
    right = 0.5,
    phase = 0,
    swap = false,
    pan = false,
    random = false,
    delay = 0,
    quiet = false,
    fadeDb = 0,
  } = {}
) {
  const scale = scaleFor(rate);
  const frames = 16384 * scale;
  const hz = rate / (32 * scale);
  const theta = (tau * hz) / rate;
  const pair = swap ? [2, 1] : [1, 2];
  const build = (gain, second) =>
    Float32Array.from({ length: pan ? 2 * frames : frames }, (_, i) => {
      const strength = pan ? (i < frames === second ? 0.125 : 0.5) : gain;
      const angle = theta * (i - (second ? delay : 0));
      const value =
        second && phase === 180
          ? -Math.sin(angle)
          : Math.sin(angle + (second ? (phase * Math.PI) / 180 : 0));
      return strength * (value + (fadeDb ? 10 ** (-fadeDb / 20) * Math.sin(angle / 2) : 0));
    });
  // Channel 0 is a decoy so an implementation hardwired to the first pair fails.
  const l = random ? noise(frames, 7) : build(left, false);
  const r = random ? noise(frames, 93) : build(right, true);
  const signals = [noise(l.length, 311), l, r];
  const [a, b] = pair.map((i) => signals[i]);
  const id = "stereo/" + name;
  const ref = stereoReference(a, b, rate, hz);
  const chunks = pan ? [frames, frames] : [frames - 2049, 1, 2048];
  const checks = [
    exact("pair", pair.join(",")),
    near("scopeCorrelation", scopeReference(a, b, rate), "ratio", 1e-6),
    near("energyDb", ref.energyDb, "dB", 0.002),
  ];
  // Relative power and cross-power errors use the same peak scale even around C=0.
  const eps = Math.max(ref.pl, ref.pr) * 0.00002;
  for (const key of ["pl", "pr", "c"])
    checks.push(near(key, dftTarget(id, key, ref[key], eps), "linear", eps));
  const modes = ["position", "correlation", "monoLossDb", "msRatioDb"];
  for (const mode of modes) {
    const db = mode.endsWith("Db");
    const unit = db ? "dB" : "ratio";
    const tolerance = db ? 0.005 : 0.00002;
    const target = quiet ? null : limit(dftTarget(id, mode, ref[mode], tolerance));
    const history = "history/" + mode;
    if (Number.isFinite(target)) {
      checks.push(
        near(mode, target, unit, tolerance),
        near(history, target, unit, db ? 0.029 : 0.00027)
      );
    } else {
      checks.push(exact(mode, target), exact(history, target));
    }
  }
  if (fadeDb) {
    const opacity = Math.min(1, (60 - fadeDb) / 12);
    for (const key of ["fadeOpacity", "historyOpacity"]) {
      checks.push(
        opacity < 0
          ? exact(key, "hidden")
          : opacity === 1
            ? exact(key, 1)
            : near(key, opacity, "ratio", key === "historyOpacity" ? 0.039 : 0.005)
      );
    }
  }
  if (pan)
    checks.push(
      near("holdMin", -15 / 17, "ratio", 1e-5),
      near("holdMax", 15 / 17, "ratio", 1e-5),
      exact("staleHoldRejected", true),
      near("afterClear", -15 / 17, "ratio", 1e-5)
    );
  if (!quiet && !random) {
    // Compare the second SVG point, after the six-frame stride. All test gains
    // keep the XY transform below the automatic rescale threshold.
    const i = a.length - 4096 + 6;
    checks.push(near("scopeX", 130 + (122 * (b[i] - a[i])) / Math.SQRT2, "px", 0.0051));
  }
  return {
    id,
    kind: "stereo",
    pair,
    signals,
    checks,
    input: { rate, hz, chunks, pair, left, right, phase, delay, pan, random, fadeDb },
    reference:
      "Selected pair, 300 ms correlation, six-frame SVG stride and complex DFT at " + hz + " Hz",
    measure(last, first) {
      const grid = last.bandGridCentersHz ?? first.bandGridCentersHz;
      const index = indexOfBand(grid, hz);
      const row = (frame) => ({ bandCentersHz: grid, ...frame.stereoMapResultsByKey.probe });
      const lastRow = row(last);
      const vs = last.vectorscopeResultsByKey.probe;
      const values = {
        pair: [vs.pairX, vs.pairY].join(","),
        scopeCorrelation: vs.correlation,
        scopeX: Number(vs.path.split(" L ")[1]?.split(" ")[0]),
      };
      for (const key of ["pl", "pr", "c"]) values[key] = lastRow[key][index];
      const history = new StereoMapModeHistorySlab(1, modes);
      const tick = last.visualHistTick;
      history.append({
        timestampMs: tick.timestampMs,
        sampleRateHz: rate,
        bandCentersHz: grid,
        ...tick.stereoMapByKey.probe,
      });
      for (const mode of modes) {
        const range = { lowerBound: -60, upperBound: 60 };
        const decoded = history.rowAt(0).derivedForMode(mode, range);
        values["history/" + mode] = limit(decoded.values[index]);
        const derived = deriveStereoMapRow(mode, lastRow, range);
        values[mode] = limit(derived.values[index]);
        if (mode === "position") {
          values.energyDb = derived.energyDb[index];
          if (fadeDb) {
            const weak = indexOfBand(grid, hz / 2);
            values.fadeOpacity = derived.points[weak].opacity ?? "hidden";
            values.historyOpacity = decoded.points[weak].opacity ?? "hidden";
          }
        }
      }
      if (pan) {
        const hold = new StereoMapHoldAccumulator();
        hold.consumePrimitiveRow(row(first));
        hold.consumePrimitiveRow(lastRow);
        const extrema = hold.valuesFor("position");
        values.holdMin = extrema.minimum[index];
        values.holdMax = extrema.maximum[index];
        const old = hold.epoch;
        hold.clear();
        values.staleHoldRejected = !hold.consumePrimitiveRow(row(first), old);
        hold.consumePrimitiveRow(lastRow);
        values.afterClear = hold.valuesFor("position").maximum[index];
      }
      return values;
    },
  };
}

export function stereoFixtures() {
  return [
    ...[0, 45, 90, -90, 180].map((phase) =>
      stereo(phase < 0 ? "phase-minus-" + Math.abs(phase) : "phase-" + phase, { phase })
    ),
    stereo("left", { right: 0 }),
    stereo("right", { left: 0 }),
    stereo("unequal", { right: 0.25 }),
    stereo("reversed", { right: 0.25, swap: true }),
    stereo("delay", { delay: 3, rate: 44100 }),
    stereo("noise", { random: true }),
    stereo("quiet", { left: 1e-6, right: 1e-6, quiet: true }),
    ...[61, 53, 47].map((fadeDb) => stereo("fade-" + fadeDb, { fadeDb })),
    stereo("pan", { pan: true }),
  ];
}

// Nominal 7.1.4 positions in WAVE order, with LFE excluded only from the centre.
const speakers = [
  ["L", -30],
  ["R", 30],
  ["C", 0],
  ["LFE", null],
  ["Lb", -145],
  ["Rb", 145],
  ["Ls", -100],
  ["Rs", 100],
  ["Ltf", -45, 45],
  ["Rtf", 45, 45],
  ["Ltr", -135, 45],
  ["Rtr", 135, 45],
];

function spatial(name, levels, bursts = false) {
  const rate = 48000;
  const chunks = [4800, 14399, 1];
  const signals = speakers.map(([role], i) =>
    Float32Array.from({ length: 19200 }, (_, n) => {
      const active = !bursts || Math.floor(n / 1440) === i;
      return active ? (levels[role] ?? 0) * Math.sin((tau * n) / 48) : 0;
    })
  );
  const checks = [exact("layout", speakers.map(([id]) => id).join(","))];
  const centres = [
      [0, 0, 0],
      [0, 0, 0],
    ],
    totals = [0, 0];
  for (const [i, [role, azimuth, elevation = 0]] of speakers.entries()) {
    const energy = ((levels[role] ?? 0) ** 2 / 2) * (bursts ? 1440 / 19200 : 1);
    checks.push(energy ? near(role, powerDb(energy), "dBFS", 0.00001) : exact(role, null));
    if (role === "LFE") continue;
    checks.push(near("radius/" + role, energy ? 1 + powerDb(energy) / 84 : 0, "ratio", 1e-6));
    if (!energy) continue;
    const layer = elevation ? 1 : 0;
    const az = (azimuth * Math.PI) / 180,
      el = (elevation * Math.PI) / 180;
    totals[layer] += energy;
    centres[layer][0] += energy * Math.sin(az) * Math.cos(el);
    centres[layer][1] += energy * Math.sin(el);
    centres[layer][2] += energy * Math.cos(az) * Math.cos(el);
    if (!bursts) checks.push(exact("overlay/" + i, 16));
  }
  for (const [layer, centre] of centres.entries()) {
    checks.push(exact("visible/" + layer, totals[layer] > 0));
    if (totals[layer])
      centre.forEach((v, i) =>
        checks.push(near("centre/" + layer + "/" + i, v / totals[layer], "ratio", 1e-6))
      );
  }
  checks.push(
    exact("spokeCount", 11),
    exact("overlayAtLimit", true),
    exact("overlayExpired", true)
  );
  return {
    id: "spatial/" + name,
    kind: "spatial",
    input: { rate, chunks, levels, bursts },
    signals,
    checks,
    reference: "7.1.4, 400 ms physical RMS and separate bed and height energy centres",
    measure(last) {
      const labels = CHANNEL_LAYOUTS.find((layout) => layout.id === "7.1.4").roles;
      const balance = spatialBalance(labels, last.rmsDb);
      const values = { layout: labels.join(",") };
      const tick = last.visualHistTick;
      const overlay = spatialScopeBandRow([tick], tick.timestampMs, labels.length);
      values.spokeCount = balance.channels.length;
      for (const spoke of balance.channels) values["radius/" + spoke.label] = spoke.radius;
      values.overlayAtLimit =
        spatialScopeBandRow([tick], tick.timestampMs + 40, labels.length) !== null;
      values.overlayExpired =
        spatialScopeBandRow([tick], tick.timestampMs + 41, labels.length) === null;
      labels.forEach((label, i) => {
        values[label] = last.rmsDb[i];
        const bands = overlay.slice(i * 30, (i + 1) * 30);
        values["overlay/" + i] = bands.indexOf(Math.max(...bands));
      });
      balance.centres.forEach((point, layer) => {
        values["visible/" + layer] = point !== null;
        point?.forEach((v, i) => {
          values["centre/" + layer + "/" + i] = v;
        });
      });
      return values;
    },
  };
}

export function spatialFixtures() {
  return [
    spatial(
      "role-bursts",
      Object.fromEntries(speakers.map(([role], i) => [role, (i + 1) / 16])),
      true
    ),
    spatial("lfe-only", { LFE: 0.5 }),
    spatial("height-only", { Ltf: 0.5, Rtr: 0.25 }),
    spatial("mirror", { L: 0.25, R: 0.25, LFE: 0.75 }),
    spatial("left", { L: 0.5, R: 0.25 }),
    spatial("right", { L: 0.25, R: 0.5 }),
  ];
}
