import { spawnSync } from "node:child_process";
import { mkdir, open, readdir, writeFile } from "node:fs/promises";
import { hostname, release } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

import {
  configureScenario,
  launchDesktopPerfRig,
  parseRigArgs,
  startLiveCapture,
  stopDesktopPerfRig,
} from "./desktop-perf-rig.mjs";
import { DEFAULT_SOAK_SECONDS, RigError, SIGNAL, withCaptureRig } from "./capture-rig.mjs";
import {
  INSTALL_RUNTIME_PROBE,
  readProcessTree,
  readWebViewSample,
  summarizeDesktopSoak,
  slopePerMinute,
} from "./webview-observability.mjs";
import {
  DEFAULT_HISTORY_RETENTION_SEC,
  HISTORY_RETENTION_OPTIONS_SEC,
} from "../src/settings/defaults.js";

export const MAX_SAMPLE_GAP_SECONDS = 10;
const CHECKPOINTS = [600, 1800, 3600, 5400, 7200, 14400];
export const DESKTOP_SOAK_INTERVAL_SECONDS = 2;
export function desktopContract(seconds, retention) {
  return seconds === 14400 && retention === 14400 ? 1 : 2;
}
export const MAX_VISIBLE_FRAME_GAP_MS = 5_000;

const DEFAULT_PANELS = [
  "levelMeter",
  "loudness",
  "spatial-scope",
  "spectrogram",
  "spectrum",
  "stats",
  "stereo-map",
  "vectorscope",
  "waveform",
];

export function desktopSurfaceFailure(sample) {
  if (sample.runtime?.documentHidden === true) return "the renderer document became hidden";
  const latestAgeMs = sample.runtime?.latestRafAgeMs;
  if (Number.isFinite(latestAgeMs) && latestAgeMs > MAX_VISIBLE_FRAME_GAP_MS) {
    return `renderer animation frames became stale (${Math.round(latestAgeMs)} ms)`;
  }
  const maxGapMs = sample.runtime?.rafGapMaxMs;
  if (Number.isFinite(maxGapMs) && maxGapMs > MAX_VISIBLE_FRAME_GAP_MS) {
    return `renderer animation frames paused (${Math.round(maxGapMs)} ms maximum gap)`;
  }
  return null;
}

export function stereoCaptureFailure(reading, generation) {
  if (reading.source?.state !== "running" || reading.sample?.freshness !== "fresh") {
    return "Live capture is not providing fresh measurements";
  }
  if (generation != null && reading.source.sessionGeneration !== generation) {
    return "the Live capture session restarted";
  }
  if (!Number.isSafeInteger(reading.source.sessionGeneration))
    return "missing Live capture session generation";
  const channels = reading.levels?.channels ?? [];
  if (reading.topology?.channelCount !== 2 || channels.length !== 2) {
    return "the capture source is not stereo";
  }
  const expected = [SIGNAL.peakLDb, SIGNAL.peakRDb];
  if (
    !channels.every(
      ({ peakDbfs }, index) =>
        Number.isFinite(peakDbfs) && Math.abs(peakDbfs - expected[index]) <= 1
    )
  ) {
    return "both stereo channels must carry the expected rig signal";
  }
  return null;
}

export async function configureStereoSoak(
  session,
  directory,
  historyRetentionSec = DEFAULT_HISTORY_RETENTION_SEC
) {
  const mutate = (args) =>
    session.control([...args, "--expected-revision", String(session.inspect().revision), "--json"]);
  mutate(["workspace", "reset"]);
  mutate(["window", "resize", "--width", "1000", "--height", "600"]);
  mutate(["window", "show"]);
  const patch = join(directory, "settings.json");
  await writeFile(patch, JSON.stringify({ historyRetentionSec }));
  mutate(["settings", "update", patch, "--allow-measurement-restart"]);
  const panels = [];
  const collect = (node) => {
    if (node.type === "panel") panels.push(node.panelId);
    else for (const child of node.children ?? []) collect(child);
  };
  collect(session.inspect().workspace.layout);
  const settings = session.control(["settings", "inspect", "--json"]);
  const retention = (settings.settings ?? settings).historyRetentionSec;
  const axis = session.control(["axis", "inspect", "--json"]);
  const waveform = axis.panels.find(({ id }) => id === "waveform")?.axes.time.range;
  if (
    panels.sort().join() !== DEFAULT_PANELS.join() ||
    retention !== historyRetentionSec ||
    waveform?.windowSec !== 60 ||
    waveform.offsetSec !== 0
  ) {
    throw new RigError(
      `expected nine default panels, a 60s Waveform and ${historyRetentionSec}s history`
    );
  }
  return { panelIds: panels, historyRetentionSec: retention, visibleSeconds: waveform.windowSec };
}

function screenshot(session, directory, name, log) {
  try {
    session.control([
      "visual",
      "screenshot",
      "--target",
      "main",
      "--out",
      join(directory, name),
      "--json",
    ]);
  } catch (error) {
    log(`Screenshot ${name} unavailable: ${error.message}`);
  }
}

function workingSet(sample, kind) {
  const rows = sample.processes.filter((row) => row.kind === kind);
  if (
    !rows.length ||
    !rows.every((row) => Number.isFinite(row.workingSetMb) && row.workingSetMb > 0)
  )
    return null;
  return rows.reduce((sum, row) => sum + row.workingSetMb, 0);
}

export function desktopStorageSample(sample) {
  const bytes = sample.ui?.historyFileBytes;
  return {
    t: sample.t,
    rendererRssMiB: workingSet(sample, "renderer"),
    hostRssMiB: workingSet(sample, "host"),
    historyMiB: Number.isSafeInteger(bytes) && bytes >= 0 ? bytes / 1048576 : null,
  };
}

export const DESKTOP_STORAGE_FIELDS = {
  rendererRssMiB: "Renderer RSS",
  hostRssMiB: "Host RSS",
  historyMiB: "History File",
};

export function desktopStorageStats(samples, seconds) {
  const result = {};
  const hourTwo = samples.filter(({ t }) => t >= 3600 && t <= 7200);
  for (const field of Object.keys(DESKTOP_STORAGE_FIELDS)) {
    const rows = samples.filter((sample) => Number.isFinite(sample[field]));
    const points = {};
    const checkpoints = new Set([...CHECKPOINTS, seconds]);
    for (const second of checkpoints) {
      if (second > seconds) continue;
      const sample = samples.find(({ t }) => t >= second);
      points[second] =
        sample && sample.t - second <= MAX_SAMPLE_GAP_SECONDS ? (sample[field] ?? null) : null;
    }
    const valid = hourTwo.filter((row) => Number.isFinite(row[field]));
    result[field] = {
      checkpoints: points,
      peak: rows.length ? Math.max(...rows.map((row) => row[field])) : null,
      missing: samples.length - rows.length,
      hourTwoMiBPerMin:
        valid.length >= 2 &&
        valid[0].t <= 3600 + MAX_SAMPLE_GAP_SECONDS &&
        valid.at(-1).t >= 7200 - MAX_SAMPLE_GAP_SECONDS &&
        valid.every((row, index) => !index || row.t - valid[index - 1].t <= MAX_SAMPLE_GAP_SECONDS)
          ? slopePerMinute(valid, (row) => row[field])
          : null,
    };
  }
  return result;
}

export function desktopMemorySummary(samples, seconds) {
  const describe = (sample) =>
    sample
      ? {
          elapsedSeconds: sample.t,
          rendererRssMiB: workingSet(sample, "renderer"),
          hostRssMiB: workingSet(sample, "host"),
        }
      : null;
  const renderer = samples.filter((sample) => workingSet(sample, "renderer") !== null);
  const peak = renderer.reduce(
    (best, sample) =>
      !best || workingSet(sample, "renderer") > workingSet(best, "renderer") ? sample : best,
    null
  );
  const after = (second) => describe(samples.find(({ t }) => t >= second));
  return {
    afterOneHour: after(3600),
    afterFourHours: after(14400),
    end: after(seconds),
    peak: describe(peak),
    missingRendererSamples: samples.length - renderer.length,
    maxSamplingGapSeconds: samples.reduce(
      (max, sample, index) => (index ? Math.max(max, sample.t - samples[index - 1].t) : max),
      0
    ),
  };
}

async function run(options, log) {
  options.signal?.throwIfAborted();
  const directory = dirname(options.out);
  const sampleFile = basename(options.out);
  if (!sampleFile.endsWith(".jsonl")) throw new Error("--out must name a JSONL file");
  await mkdir(directory, { recursive: true });
  if ((await readdir(directory)).length !== 0) {
    throw new Error("Choose an empty --out directory for each desktop soak.");
  }
  try {
    await writeFile(join(directory, ".desktop-soak"), "", { flag: "wx" });
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error("Choose a new --out directory for each desktop soak.");
    throw error;
  }
  const output = await open(options.out, "wx");
  const record = (row) => output.write(`${JSON.stringify(row)}\n`);
  let rig;
  try {
    rig = await launchDesktopPerfRig(options);
    const layout = options.stereoSoak
      ? await configureStereoSoak(rig.session, directory, options.historyRetentionSec)
      : await configureScenario(rig.session, options.scenario);
    const device = await startLiveCapture(rig.session, options.device);
    if (options.stereoSoak) {
      const resolved = rig.session.inspect().device.selection.resolved;
      if (resolved?.channelCount !== 2 || resolved.sampleRateHz !== SIGNAL.sampleRateHz) {
        throw new RigError(`Expected stereo at ${SIGNAL.sampleRateHz} Hz from the rig`);
      }
    }
    if (rig.session.send) await rig.session.send("Performance.enable");
    if (rig.session.evaluate) await rig.session.evaluate(INSTALL_RUNTIME_PROBE);
    const commit = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim();
    const surface =
      process.platform === "linux"
        ? (process.env.PLVS_DESKTOP_SOAK_SURFACE ??
          (rig.session.control(["capabilities", "--json"]).features.window.minimize === true
            ? "x11-compatible"
            : "wayland"))
        : "native";
    const meta = {
      type: "meta",
      contract: desktopContract(options.seconds, layout?.historyRetentionSec),
      commit,
      startedAt: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      osRelease: release(),
      surface,
      runner: process.env.RUNNER_NAME ?? hostname(),
      rigRevision: process.env.CAPTURE_RIG_REVISION ?? "1",
      runId: process.env.GITHUB_RUN_ID ?? null,
      runAttempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
      scenario: options.scenario,
      seconds: options.seconds,
      every: options.every,
      device,
      layout: layout ?? null,
      appPid: rig.app.pid,
      sampleFile,
    };
    await record(meta);
    log(`Desktop soak: ${options.scenario}, ${options.seconds}s, sample every ${options.every}s`);
    log(`Writing ${options.out}`);

    const started = performance.now();
    const samples = [];
    let generation;
    let nextSignalCheck = 0;
    let signalChecks = 0;
    // Preserve the original screenshot workload for comparison with contract 1.
    const checkpoints = meta.contract === 1 ? [3600] : CHECKPOINTS;
    const screenshots = [0, ...checkpoints].filter((second) => second < options.seconds);
    screenshots.push(options.seconds);
    while (true) {
      options.signal?.throwIfAborted();
      const t = (performance.now() - started) / 1000;
      if (
        rig.app.launchError ||
        rig.player.launchError ||
        rig.app.exitCode !== null ||
        rig.player.exitCode !== null ||
        rig.app.signalCode !== null ||
        rig.player.signalCode !== null
      ) {
        throw new RigError("the Workbench or fixture player exited during the soak");
      }
      const [web, processes] = await Promise.all([
        readWebViewSample(rig.session),
        readProcessTree(rig.app.pid, rig.session.platform ?? process.platform, {
          macRendererPid: rig.macRendererPid,
        }),
      ]);
      if (options.stereoSoak) {
        const window = rig.session.control(["window", "inspect", "--json"]);
        web.runtime.documentHidden = window.visible !== true || window.minimized === true;
      }
      const sample = { type: "sample", t, at: new Date().toISOString(), ...web, processes };
      samples.push(sample);
      await record(sample);
      if (
        options.stereoSoak &&
        ![sample.ui.droppedFrames, sample.ui.audioDroppedChunks].every(
          (value) => Number.isSafeInteger(value) && value >= 0
        )
      ) {
        throw new RigError("desktop diagnostics did not report drop counters");
      }
      const surfaceFailure = desktopSurfaceFailure(sample);
      if (surfaceFailure) {
        throw new RigError(
          `${surfaceFailure}; keep the PLVS test window visible and in the foreground`
        );
      }
      if (options.stereoSoak && (t >= nextSignalCheck || t >= options.seconds)) {
        const reading = rig.session.control(["measurement", "inspect", "--json"]);
        const failure = stereoCaptureFailure(reading, generation);
        if (failure) throw new RigError(failure);
        generation = reading.source.sessionGeneration;
        signalChecks += 1;
        nextSignalCheck = t + 60;
        await record({ type: "signal", t, generation, channels: reading.levels.channels });
      }
      if (options.stereoSoak && t >= screenshots[0]) {
        screenshot(rig.session, directory, `workbench-${screenshots.shift()}s.png`, log);
      }
      if (t >= options.seconds) break;
      const elapsed = (performance.now() - started) / 1000;
      const next = Math.min(
        options.seconds,
        (Math.floor(elapsed / options.every) + 1) * options.every
      );
      await wait(Math.max(0, started + next * 1000 - performance.now()), undefined, {
        signal: options.signal,
      });
    }

    const summary = {
      ...summarizeDesktopSoak(samples),
      signalChecks,
      memory: desktopMemorySummary(samples, options.seconds),
      storage: desktopStorageStats(samples.map(desktopStorageSample), options.seconds),
    };
    await record({ type: "summary", ...summary });
    log(JSON.stringify(summary, null, 2));
    if (summary.uiDroppedFrames > 0 || summary.audioDroppedChunks > 0) {
      throw new Error(
        `soak observed ${summary.uiDroppedFrames} UI frame drops and ${summary.audioDroppedChunks} audio chunk drops`
      );
    }
    if (options.stereoSoak && !summary.memory.peak) {
      throw new RigError("could not attribute any renderer RSS samples to the Workbench");
    }
    const completedRig = rig;
    rig = null;
    await stopDesktopPerfRig(completedRig);
    await writeFile(
      join(directory, "result.json"),
      JSON.stringify({ meta, summary }, null, 2) + "\n"
    );
    return summary;
  } catch (error) {
    await record({ type: "failure", at: new Date().toISOString(), reason: error.message });
    throw error;
  } finally {
    try {
      if (rig) await stopDesktopPerfRig(rig);
    } finally {
      await output.close();
    }
  }
}

export async function runDesktopSoak(options, log = console.log) {
  return withCaptureRig(
    () => run({ ...options, stereoSoak: options.scenario === "default", keepLease: true }, log),
    { wait: options.wait, signal: options.signal }
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const options = parseRigArgs(process.argv.slice(2), {
    seconds: DEFAULT_SOAK_SECONDS,
    historyRetentionSec: DEFAULT_HISTORY_RETENTION_SEC,
    every: DESKTOP_SOAK_INTERVAL_SECONDS,
    out: join(process.cwd(), "artifacts", "desktop-soak", String(Date.now()), "samples.jsonl"),
  });
  if (options.help) {
    console.log(
      `Usage: npm run soak:desktop -- [--scenario default|heavy] [--seconds ${DEFAULT_SOAK_SECONDS}] [--history-seconds ${HISTORY_RETENTION_OPTIONS_SEC.join("|")}] [--every 2] [--wait] [--out file.jsonl]`
    );
  } else {
    const cancellation = new AbortController();
    const stop = () => cancellation.abort(new RigError("desktop soak interrupted"));
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    runDesktopSoak({ ...options, signal: cancellation.signal })
      .catch((error) => {
        console.error(error.message);
        process.exitCode = error instanceof RigError ? 2 : 1;
      })
      .finally(() => {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
      });
  }
}
