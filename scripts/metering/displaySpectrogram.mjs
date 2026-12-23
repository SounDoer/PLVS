import { paintSpectrogramImageData } from "../../src/hooks/useSpectrogramCanvas.js";
import { SpectrumHistorySlab } from "../../src/lib/SpectrumHistorySlab.js";
import { resolveKeyedVisualIndex } from "../../src/lib/snapshotResolve.js";
import { heatmapProjection, heatmapLevel } from "../../src/math/heatmapProjection.js";
import { computeSpectrogramHoverPoint } from "../../src/math/hoverMath.js";
import { orientationPointer } from "../../src/math/panelOrientation.js";
import { sampleWaterfallGrid } from "../../src/math/spectrogram3dGrid.js";
import { buildSurfaceMesh } from "../../src/math/spectrogram3dMesh.js";
import { sweepHz } from "./displaySignals.mjs";

const width = 24,
  height = 160,
  tilt = 3;
const sampleMs = 100;
const yAt = (hz) => Math.round((height * Math.log2(3000 / hz)) / 3);
const exact = (metric, expected) => ({ metric, expected });
const near = (metric, expected, unit, error) => ({
  metric,
  expected,
  unit,
  min: expected - error,
  max: expected + error,
});

// A 0.25 peak sine in the 4096-point mid window. History stores centi-dB.
const raw = 10 * Math.log10(((0.25 * 4095) / 8192) ** 2 / (48000 / 4096)) + 16.5;
const tilted = (hz) => Math.round(raw * 100) / 100 + tilt * Math.log2(hz / 1000);

function paint(view, projection, w = width) {
  const image = { width: w, height, data: new Uint8ClampedArray(w * height * 4) };
  const columnTimes = new Float64Array(w);
  const ramp = Array.from({ length: 256 * 3 }, (_, i) => Math.floor(i / 3));
  paintSpectrogramImageData(
    image,
    view,
    0,
    view.length - 1,
    100,
    2400,
    sampleMs,
    projection,
    ramp,
    -84,
    0,
    w,
    columnTimes
  );
  return {
    W: w,
    paintedSnaps: view,
    projection,
    columnTimes,
    alpha: (x, y) => image.data[(y * w + x) * 4 + 3],
  };
}

function cursor(painted, x, y) {
  const view = painted.paintedSnaps;
  return computeSpectrogramHoverPoint(
    x / width,
    (y + 0.5) / height,
    view,
    100,
    2500,
    sampleMs,
    [],
    375,
    3000,
    2500,
    true,
    painted,
    tilt
  );
}

function sweepCase() {
  const checks = [
    exact("timeline", Array.from({ length: 24 }, (_, i) => (i + 1) * 100).join(",")),
    exact("gap time", null),
    exact("gap alpha", 0),
    exact("gap cursor", null),
    exact("ridges", 20),
    exact("triangles", 18 * (height - 1) * 2),
    exact("gap bridged", false),
    exact("long zoom", "400,1000,gap,2200"),
  ];
  for (const [i, hz] of sweepHz.entries()) {
    const ms = (i + 1) * 400;
    const key = ms + " ms / ";
    checks.push(exact(key + "left", hz), exact(key + "right", 3000));
    if (ms === 1600) continue;
    const db = tilted(hz);
    checks.push(
      near(key + "2D", db, "dB", 0.001),
      exact(key + "pixel", Math.round(((db + 84) / 84) * 255)),
      exact(key + "cursor", db.toFixed(1) + " dB"),
      exact(key + "time", "00:00:0" + (ms / 1000).toFixed(3)),
      near(key + "vertex time", (ms - 100) / 2400, "ratio", 1e-6),
      near(key + "vertex frequency", yAt(hz) / (height - 1), "ratio", 1e-6),
      near(key + "vertex height", (db + 84) / 84, "ratio", 1e-6)
    );
  }
  return {
    id: "spectrogram/steps",
    input: { signal: "sweep", sweepHz, width, height, tilt, omitMs: [1300, 1600] },
    checks,
    reference: "File 100 ms history, 375–3000 Hz log projection, +3 dB/octave once, 400 ms gap",
    measure({ sweep }) {
      const ticks = sweep.file.flatMap((frame) => frame.visualHistBatch ?? []);
      const bands = ticks[0].spectrumByKey.left.bandCentersHz.map((fCenter) => ({ fCenter }));
      const view = new SpectrumHistorySlab(24, bands);
      const values = { timeline: ticks.map((t) => t.timestampMs).join(",") };
      for (const tick of ticks) {
        const ms = tick.timestampMs;
        if (ms % 400 === 0) {
          for (const key of ["left", "right"]) {
            const row = tick.spectrumByKey[key];
            values[ms + " ms / " + key] =
              row.bandCentersHz[row.smoothDb.indexOf(Math.max(...row.smoothDb))];
          }
        }
        if (ms < 1300 || ms > 1600)
          view.push({ bands, dbList: tick.spectrumByKey.left.smoothDb, timestampMs: ms });
      }
      const projection = heatmapProjection(bands, height, 375, 3000, tilt);
      const painted = paint(view, projection);
      values["gap time"] = Number.isNaN(painted.columnTimes[13]) ? null : painted.columnTimes[13];
      values["gap alpha"] = painted.alpha(13, yAt(1125));
      values["gap cursor"] = cursor(painted, 13, yAt(1125));
      values["long zoom"] = Array.from(paint(view, projection, 4).columnTimes, (t) =>
        Number.isNaN(t) ? "gap" : t
      ).join(",");
      const grid = sampleWaterfallGrid({
        view,
        startIdx: 0,
        endIdx: view.length - 1,
        oldestMs: 100,
        span: 2400,
        sampleMs,
        maxRidges: 24,
        frequencyPlan: projection,
        dbFloor: -84,
      });
      const mesh = buildSurfaceMesh(grid, { rowGapTFrac: 150 / 2400 });
      values.ridges = grid.count;
      values.triangles = mesh.triangleCount;
      values["gap bridged"] = false;
      for (let j = 0; j < mesh.indices.length; j += 3) {
        const times = Array.from(mesh.indices.subarray(j, j + 3), (k) => mesh.positions[k * 3]);
        if (Math.max(...times) - Math.min(...times) > 150 / 2400) values["gap bridged"] = true;
      }
      for (const [i, hz] of sweepHz.entries()) {
        const ms = (i + 1) * 400;
        if (ms === 1600) continue;
        const key = ms + " ms / ",
          y = yAt(hz),
          x = ms / 100 - 1;
        const { index } = resolveKeyedVisualIndex(view, ms, 0);
        const hover = cursor(painted, x, y);
        values[key + "2D"] = heatmapLevel(projection, view.rowAt(index), y);
        values[key + "pixel"] = painted.alpha(x, y);
        values[key + "cursor"] = hover?.dbLabel;
        values[key + "time"] = hover?.timeLabel;
        const base = (index * height + y) * 3;
        values[key + "vertex time"] = mesh.positions[base];
        values[key + "vertex frequency"] = mesh.positions[base + 1];
        values[key + "vertex height"] = mesh.positions[base + 2];
      }
      return values;
    },
  };
}

function replayCase() {
  return {
    id: "spectrogram/replay",
    input: { signal: "sweep", capacity: 4, selectedMs: 400 },
    reference: "Freeze four frames, then roll the Live history past the painted cursor",
    checks: [
      exact("frozen", 3),
      exact("expired", true),
      exact("cursor before", "750 Hz"),
      exact("cursor after", null),
      exact("snapshot", tilted(750).toFixed(1) + " dB"),
      exact("latest", 2400),
    ],
    measure({ sweep }) {
      const bands = sweep.live[0].visualHistTick.spectrumByKey.left.bandCentersHz.map(
        (fCenter) => ({ fCenter })
      );
      const slab = new SpectrumHistorySlab(4, bands);
      const projection = heatmapProjection(bands, height, 375, 3000, tilt);
      let frozen, painted, before;
      for (const [i, frame] of sweep.live.entries()) {
        const row = frame.visualHistTick.spectrumByKey.left;
        // Live arrival time is a wall clock. Anchor this replay to PCM sample positions.
        slab.push({ bands, timestampMs: sweep.raw[i].samples / 48, dbList: row.smoothDb });
        if (i === 3) {
          frozen = slab.freeze();
          painted = paint(slab, projection);
          before = cursor(painted, 3, yAt(750));
        }
      }
      const result = {
        frozen: resolveKeyedVisualIndex(frozen, 400).index,
        expired: resolveKeyedVisualIndex(slab, 400).missing,
        "cursor before": before?.freqLabel,
        "cursor after": cursor(painted, 3, yAt(750)),
        snapshot: cursor(paint(frozen, projection), 3, yAt(750))?.dbLabel,
        latest: slab.timestampAt(3),
      };
      frozen.release();
      return result;
    },
  };
}

export function spectrogramCases() {
  return [
    sweepCase(),
    replayCase(),
    {
      id: "spectrogram/tilt",
      input: { bands: [500, 1000, 2000], db: [-45, -30, -31], tilt },
      reference: "Two tones in one row, log interpolation and a vertical pointer",
      checks: [
        exact("winner", 2000),
        exact("level", -28),
        near("interpolated", -29, "dB", 1e-7),
        exact("time", 0.75),
        exact("frequency", 0.25),
      ],
      measure() {
        const bands = this.input.bands.map((fCenter) => ({ fCenter })),
          row = { dbList: this.input.db },
          reading = {};
        const level = heatmapLevel(heatmapProjection(bands, 1, 500, 2000, tilt), row, 0, reading);
        const interpolated = heatmapLevel(heatmapProjection(bands, 4, 500, 2000, tilt), row, 1);
        const { time, value } = orientationPointer("top-to-bottom", 60, 45, {
          left: 10,
          top: 20,
          width: 200,
          height: 100,
        });
        return { winner: reading.hz, level, interpolated, time, frequency: value };
      },
    },
    {
      id: "waveform/centroid",
      input: { signal: "levels", sample: 192000 },
      reference: "750 and 1500 Hz at 4:1 power, 3000 Hz on the right",
      checks: ["Live", "File"].flatMap((path) => [
        near(path + " centroid L", 900, "Hz", 0.01),
        near(path + " centroid R", 3000, "Hz", 0.01),
        exact(path + " dominant L", 750),
        exact(path + " samples", 192000),
      ]),
      measure({ levels }) {
        const file = levels.file.flatMap((f) => f.visualHistBatch ?? []).at(-1);
        const live = levels.live.at(-1).visualHistTick;
        const values = {
          "Live samples": levels.raw.at(-1).samples,
          "File samples": file.timestampMs * 48,
        };
        for (const [path, row] of [
          ["Live", live],
          ["File", file],
        ]) {
          values[path + " centroid L"] = row.spectralCentroidHz[0];
          values[path + " centroid R"] = row.spectralCentroidHz[1];
          values[path + " dominant L"] = row.dominantFrequencyHz[0];
        }
        return values;
      },
    },
  ];
}
