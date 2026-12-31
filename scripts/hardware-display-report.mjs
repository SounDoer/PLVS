/**
 * Summarises a hardware display record (`PLVS_HARDWARE_DISPLAY_RECORD`, src-tauri/src/hardware_display/record.rs):
 * connections, damage, stalls and the display's memory over a long run.
 *
 * Usage: node scripts/hardware-display-report.mjs <record.jsonl>
 */
import { readFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

/** A line cut off by a crash, or by a run still writing, is left out. */
export function parseRecord(text) {
  return text.split("\n").flatMap((line) => {
    try {
      return line.trim() ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
}

/** Least-squares slope of `[x, y]` points, y per x; 0 for fewer than two. */
function slope(points) {
  if (points.length < 2) return 0;
  const mx = points.reduce((sum, [x]) => sum + x, 0) / points.length;
  const my = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
  const over = points.reduce((sum, [x, y]) => sum + (x - mx) * (y - my), 0);
  const under = points.reduce((sum, [x]) => sum + (x - mx) ** 2, 0);
  return under > 0 ? over / under : 0;
}

const percentile = (sorted, p) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null;

// DeviceStatus key 11. CPU spans overlap (refresh includes flush and draws).
const timings = [
  "refresh",
  "flush",
  "update",
  "updateMeter",
  "updateLoudness",
  "updateSpectrum",
  "updateSpectrogram",
  "updateWaveform",
  "updateStereoMap",
  "updateVectorscope",
  "updateSpatial",
  "drawMeter",
  "drawLoudness",
  "drawSpectrum",
  "drawSpectrogram",
  "draw3d",
  "drawWaveform",
  "drawStereoMap",
  "drawVectorscope",
  "drawSpatial",
];
const traces = ["spectrogram", "waveform", "loudness"];
const stages = ["boot", "rotate", "lvgl", "touch", "wait", "idle", "update"];

function performanceRun({ connection, samples }) {
  const sum = (index) => samples.reduce((n, { sample }) => n + sample[index], 0);
  const elapsedMs = sum(0);
  const rate = (index) => (elapsedMs ? Number(((1000 * sum(index)) / elapsedMs).toFixed(2)) : null);
  const motion = traces.map((name, i) => {
    const offset = 7 + i * 3;
    return [
      name,
      {
        advances: sum(offset),
        moves: sum(offset + 1),
        movesPerSec: rate(offset + 1),
        longestGapMs:
          samples.reduce((peak, { sample }) => Math.max(peak, sample[offset + 2]), 0) || null,
      },
    ];
  });
  let gaps = 0;
  for (let i = 1; i < samples.length; i++) {
    const previous = samples[i - 1].uptimeMs;
    const { uptimeMs, sample } = samples[i];
    if (previous != null && uptimeMs != null && (uptimeMs - previous) >>> 0 !== sample[0]) gaps++;
  }
  return {
    model: connection.model,
    firmware: connection.firmware,
    firmwareBuild: connection.firmwareBuild,
    connectedAt: connection.at,
    samples: samples.length,
    elapsedMs,
    gaps,
    redrawsPerSec: rate(1),
    updatesPerSec: rate(2),
    pixelsPerSec: rate(3),
    fullRefreshes: sum(4),
    invalidationOverflows: sum(5),
    motion: Object.fromEntries(motion),
    msPerSec: Object.fromEntries(
      timings.map((name, i) => [
        name,
        elapsedMs ? Number((sum(16 + i) / elapsedMs).toFixed(2)) : null,
      ])
    ),
    noUpdateStages: samples
      .filter(({ sample }) => !sample[2])
      .map(({ at, sample }) => ({ at, stage: stages[sample[6]] })),
  };
}

function performanceRuns(events) {
  const runs = [];
  let run;
  for (const event of events) {
    if (event.type === "connected") {
      run = null;
      if (event.firmwareBuild === "dev/performance") {
        run = { connection: event, samples: [] };
        runs.push(run);
      }
    } else if (run && event.type === "performance") {
      const { sample } = event;
      if (
        Array.isArray(sample) &&
        sample.length === 36 &&
        sample[0] > 0 &&
        sample[6] < stages.length &&
        sample.every((v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff)
      ) {
        run.samples.push(event);
      }
    }
  }
  return runs.map(performanceRun);
}

export function summarise(events) {
  const performance = performanceRuns(events);
  const statuses = [];
  let sent = 0;
  let reopened = false;
  for (const event of events) {
    // Rust starts a new byte counter when opening a port. A second
    // handshake on the same port keeps the old counter.
    if (event.type === "opened") reopened = true;
    if (event.type !== "status") continue;
    const previous = statuses.at(-1);
    if (previous) {
      sent += reopened || event.sent < previous.sent ? event.sent : event.sent - previous.sent;
    }
    reopened = false;
    statuses.push(event);
  }
  const of = (type) => events.filter((event) => event.type === type);
  const connections = of("connected").length;
  const hours = events.length ? (events.at(-1).at - events[0].at) / 3_600_000 : 0;
  // Counters restart with the display, so damage is summed over each stretch of rising uptime.
  let restarts = 0;
  let damaged = 0;
  let intact = 0;
  let longestGapMs = 0;
  for (let i = 1; i < statuses.length; i++) {
    const [before, after] = [statuses[i - 1], statuses[i]];
    longestGapMs = Math.max(longestGapMs, after.at - before.at);
    if (after.uptimeMs < before.uptimeMs) {
      restarts += 1;
      damaged += after.bad;
      intact += after.ok;
      continue;
    }
    damaged += after.bad - before.bad;
    intact += after.ok - before.ok;
  }
  const fps = statuses.map((s) => s.fps).sort((a, b) => a - b);
  // Memory settles while the first layout is built; later, only a leak keeps it falling.
  const lastBoot = statuses.findLastIndex((s, i) => i > 0 && s.uptimeMs < statuses[i - 1].uptimeMs);
  const steady = statuses.slice(Math.max(0, lastBoot)).filter((s) => s.memory);
  const settled = steady.filter((s) => s.at - steady[0].at >= 60_000);
  const memory = (index) => ({
    last: settled.at(-1)?.memory[index] ?? null,
    least: settled.at(-1)?.memory[index + 1] ?? null,
    perHour: Math.round(slope(settled.map((s) => [s.at / 3_600_000, s.memory[index]]))),
  });
  const drift = slope(statuses.slice(Math.max(0, lastBoot)).map((s) => [s.at, s.uptimeMs]));
  return {
    hours: Number(hours.toFixed(2)),
    statuses: statuses.length,
    ...(performance.length && { performance }),
    connections,
    // The recorder's "again" flag only covers handshakes within a port session.
    reconnects: Math.max(0, connections - 1),
    portLost: of("portLost").length,
    silent: of("silent").length,
    displayRestarts: restarts,
    framesIntact: intact,
    framesDamaged: damaged,
    bytesPerSec: hours > 0 ? Math.round(sent / (hours * 3600)) : 0,
    longestStatusGapMs: longestGapMs,
    stalls: of("stall").map(({ at, ms, in: place }) => ({
      at: new Date(at).toISOString(),
      ms,
      place,
    })),
    slowestRoundMs: statuses.reduce((most, s) => Math.max(most, s.roundMs ?? 0), 0),
    mostWaiting: statuses.reduce((most, s) => Math.max(most, s.waiting ?? 0), 0),
    fps: { least: fps[0] ?? null, p5: percentile(fps, 0.05), median: percentile(fps, 0.5) },
    internal: memory(0),
    psram: memory(2),
    clockDriftPpm: statuses.length > 1 ? Math.round((drift - 1) * 1e6) : null,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.argv[2];
  if (!path) {
    console.error("usage: node scripts/hardware-display-report.mjs <record.jsonl>");
    process.exit(2);
  }
  console.log(JSON.stringify(summarise(parseRecord(readFileSync(path, "utf8"))), null, 2));
}
