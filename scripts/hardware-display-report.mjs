/**
 * Summarises a hardware display record (`PLVS_HARDWARE_DISPLAY_RECORD`, src-tauri/src/hardware_display/record.rs):
 * connections, damage, stalls and the display's memory over a long run.
 *
 * Usage: node scripts/hardware-display-report.mjs <record.jsonl>
 */
import { readFileSync } from "node:fs";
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

export function summarise(events) {
  const statuses = events.filter((event) => event.type === "status");
  const of = (type) => events.filter((event) => event.type === type);
  const hours = events.length ? (events.at(-1).at - events[0].at) / 3_600_000 : 0;
  // Counters restart with the display, so damage is summed over each stretch of rising uptime.
  let restarts = 0;
  let damaged = 0;
  let intact = 0;
  let sent = 0;
  let longestGapMs = 0;
  for (let i = 1; i < statuses.length; i++) {
    const [before, after] = [statuses[i - 1], statuses[i]];
    longestGapMs = Math.max(longestGapMs, after.at - before.at);
    // A new connection of PLVS's counts what it sent from 0.
    sent += after.sent >= before.sent ? after.sent - before.sent : after.sent;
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
    connections: of("connected").length,
    reconnects: of("connected").filter((event) => event.again).length,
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
