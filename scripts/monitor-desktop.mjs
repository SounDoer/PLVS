import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { windowsProcessSamples } from "./webview-observability.mjs";
import { desktopMemorySummary } from "./soak-desktop.mjs";
import {
  nativeMemorySummary,
  privateWorkingSetSummary,
  renderMonitorReport,
  storageSummary,
} from "./monitor-report.mjs";

export function monitorOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      hours: { type: "string" },
      seconds: { type: "string" },
      every: { type: "string" },
      instance: { type: "string" },
    },
  });
  const seconds = Number(values.seconds ?? Number(values.hours ?? 12) * 3600);
  const every = Number(values.every ?? 10);
  if (
    (values.hours !== undefined && values.seconds !== undefined) ||
    !Number.isSafeInteger(seconds) ||
    seconds < 1 ||
    seconds > 604800 ||
    !Number.isSafeInteger(every) ||
    every < 2 ||
    every > seconds
  )
    throw new Error(
      "Choose one duration up to seven days and a sampling interval of at least two seconds."
    );
  return { seconds, every, instance: values.instance };
}

// An optimized-only checkout may have the staged CLI without a host beside it.
// The optimized host checks the requested identity before it parses a command.
export function monitorCommand(exists = existsSync) {
  for (const profile of ["debug", "release"]) {
    const dir = join("src-tauri", "target", "dev-identity", profile);
    const cli = join(dir, "plvs-cli.exe");
    if (exists(cli) && exists(join(dir, "plvs.exe"))) return [cli];
  }
  const host = join("src-tauri", "target", "release", "plvs.exe");
  if (exists(host)) return [host, "--cli", "com.soundoer.plvs.dev"];
  throw new Error("Build PLVS Dev before monitoring.");
}

function control([cli, ...prefix], args) {
  try {
    const data = JSON.parse(
      execFileSync(cli, [...prefix, ...args, "--json"], {
        windowsHide: true,
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
      })
    );
    return data.ok ? data.result : null;
  } catch {
    return null;
  }
}

async function target(instance) {
  const cli = monitorCommand();
  const list = control(cli, ["instances"])?.instances ?? [];
  const id = instance ?? (list.length === 1 ? list[0].instanceId : null);
  if (!id || !list.some((x) => x.instanceId === id) || !/^[-a-f0-9]{36}$/i.test(id))
    throw new Error("Select one running dev instance with --instance and check Agent Control.");
  const descriptor = join(
    process.env.APPDATA,
    "com.soundoer.plvs.dev",
    "multi-instance",
    "runtime",
    "instances",
    id + ".json"
  );
  const { pid, instanceId } = JSON.parse(await readFile(descriptor, "utf8"));
  if (instanceId !== id || !Number.isSafeInteger(pid) || pid < 1)
    throw new Error("Invalid Workbench registration.");
  return { pid, read: (...args) => control(cli, ["--instance", id, ...args]) };
}

// Directory entries can report stale lengths while Windows holds a delete-on-close file.
// Query each path separately without reading any payload or recording file names.
export function historyStorage(directory) {
  try {
    const files = readdirSync(directory, { withFileTypes: true }).filter(
      (entry) => entry.isFile() && entry.name.startsWith(".tmp")
    );
    const bytes = files.reduce((sum, file) => sum + statSync(join(directory, file.name)).size, 0);
    return { historyBytes: bytes, historyFiles: files.length };
  } catch {
    return { historyBytes: null, historyFiles: null };
  }
}

function counter(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function sampleDesktop(os, read, t, at, history) {
  const app = read("inspect");
  const win = read("window", "inspect");
  const { native, renderer } = read("dev", "performance", "inspect") ?? {};
  const processes = windowsProcessSamples(os.rows ?? []);
  let candidateMiB = null;
  for (const [index, row] of processes.entries()) {
    const resident = counter(os.rows[index].PrivateWorkingSetSize);
    row.privateWorkingSetMiB = resident === null ? null : resident / 1048576;
    if (row.kind !== "renderer") continue;
    const bytes = os.rows[index].Candidate;
    row.candidateMiB = Number.isFinite(bytes) && bytes >= 0 ? bytes / 1048576 : null;
    if (row.candidateMiB !== null) candidateMiB = Math.max(candidateMiB ?? 0, row.candidateMiB);
  }
  return {
    type: "sample",
    t,
    at,
    observerFailed: os.failed === true,
    processes,
    renderer: renderer
      ? {
          jsHeapUsedBytes: counter(renderer.jsHeap?.usedBytes),
          jsHeapTotalBytes: counter(renderer.jsHeap?.totalBytes),
          domNodeCount: counter(renderer.domNodeCount),
          animationFrames: counter(renderer.animationFrame?.count),
          latestAgeMs: Number.isFinite(renderer.animationFrame?.latestAgeMs)
            ? renderer.animationFrame.latestAgeMs
            : null,
        }
      : null,
    inputTiming: native?.inputTiming
      ? {
          startupXruns: counter(native.inputTiming.startupXruns),
          runtimeXruns: counter(native.inputTiming.runtimeXruns),
          lateDeliveries: counter(native.inputTiming.lateDeliveries),
          delayReturns: counter(native.inputTiming.delayReturns),
          captureGaps: counter(native.inputTiming.captureGaps),
          captureReturns: counter(native.inputTiming.captureReturns),
          invalidTimestamps: counter(native.inputTiming.invalidTimestamps),
          possibleInterruptions: counter(native.inputTiming.possibleInterruptions),
        }
      : null,
    nativeMemory: native?.memory
      ? {
          rustLiveBytes: counter(native.memory.rustLiveBytes),
          heapAllocatedBytes: counter(native.memory.heapAllocatedBytes),
          heapCommittedBytes: counter(native.memory.heapCommittedBytes),
          timelineBufferBytes: counter(native.memory.timelineBufferBytes),
          spectrumBufferBytes: counter(native.memory.spectrumBufferBytes),
        }
      : null,
    storage: {
      historyBytes: counter(history?.historyBytes),
      historyFiles: counter(history?.historyFiles),
      timelineWriteBytes: counter(native?.historyWrites?.timelineBytes),
      spectrumWriteBytes: counter(native?.historyWrites?.spectrumBytes),
      waveformWriteBytes: counter(native?.historyWrites?.waveformBytes),
      stereoMapWriteBytes: counter(native?.historyWrites?.stereoMapBytes),
      vectorscopeWriteBytes: counter(native?.historyWrites?.vectorscopeBytes),
      otherWriteBytes: counter(native?.historyWrites?.otherBytes),
      hostWriteBytes: counter(os.hostWriteBytes),
      volumeWriteBytes: counter(os.volumeWriteBytes),
    },
    candidateMiB,
    session:
      os.state === 4
        ? "Disconnected"
        : os.state !== 0
          ? "Unknown"
          : os.protocol === 2
            ? "RDP"
            : os.protocol === 0
              ? "Console"
              : "Other",
    window: !win ? "Unknown" : !win.visible ? "Hidden" : win.minimized ? "Minimized" : "Visible",
    capture:
      app?.transport?.source === "live"
        ? app.transport.live.state
        : (app?.transport?.source ?? "Unknown"),
    startedAt: app?.transport?.live?.startedAt ?? null,
    channels: app?.runtime?.channelTopology?.channelCount ?? null,
    retentionSec: app?.settings?.historyRetentionSec ?? null,
    ui: {
      droppedFrames: native?.droppedFrames ?? null,
      audioDroppedChunks: native?.audioDroppedChunks ?? null,
      sentFrames: native?.sentFrames ?? null,
      currentInflightFrames: counter(native?.currentInflightFrames),
      inflightLimit: counter(native?.inflightLimit),
    },
  };
}

async function record(options) {
  if (process.platform !== "win32") throw new Error("This monitor currently requires Windows.");
  const { pid, read } = await target(options.instance);
  const historyDir = join(process.env.LOCALAPPDATA, "com.soundoer.plvs.dev", "live-history");
  const directory = join("artifacts", "desktop-monitor", String(Date.now()));
  await mkdir(directory, { recursive: true });
  const stream = await open(join(directory, "samples.jsonl"), "wx");
  console.log("Recording PLVS PID", pid, "in", directory);
  const child = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "RemoteSigned",
      "-File",
      "scripts/monitor-windows.ps1",
      "-AppPid",
      String(pid),
    ],
    { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] }
  );
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  child.on("error", cancel);
  child.stdin.on("error", cancel);
  const samples = [];
  let reason = "Interrupted";
  const start = performance.now();
  try {
    while (!stop.signal.aborted) {
      const timeout = setTimeout(() => child.kill(), 15000);
      let line;
      try {
        child.stdin.write("sample\n");
        line = await lines.next();
      } finally {
        clearTimeout(timeout);
      }
      if (line.done) {
        if (stop.signal.aborted && samples.length) break;
        throw new Error("Windows observer stopped unexpectedly.");
      }
      const os = JSON.parse(line.value);
      if (os.ended) {
        reason = "App closed";
        break;
      }
      const t = (performance.now() - start) / 1000;
      const sample = sampleDesktop(
        os,
        read,
        t,
        new Date().toISOString(),
        historyStorage(historyDir)
      );
      samples.push(sample);
      await stream.write(JSON.stringify(sample) + "\n");
      if (t >= options.seconds) {
        reason = "Completed";
        break;
      }
      const elapsed = (performance.now() - start) / 1000;
      const next = Math.min(
        options.seconds,
        (Math.floor(elapsed / options.every) + 1) * options.every
      );
      await wait(Math.max(0, (next - elapsed) * 1000), undefined, { signal: stop.signal }).catch(
        (e) => {
          if (e.name !== "AbortError") throw e;
        }
      );
    }
  } finally {
    child.stdin.end();
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    await stream.close();
    if (samples.length) {
      const result = {
        reason,
        interval: options.every,
        requestedSeconds: options.seconds,
        count: samples.length,
        storage: storageSummary(samples),
        nativeMemoryMiB: nativeMemorySummary(samples),
        privateWorkingSetMiB: privateWorkingSetSummary(samples),
        ...desktopMemorySummary(samples, samples.at(-1).t),
      };
      await writeFile(join(directory, "result.json"), JSON.stringify(result, null, 2) + "\n");
      await writeFile(join(directory, "report.html"), renderMonitorReport(samples, result));
      console.log(reason, join(directory, "report.html"));
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  record(monitorOptions(process.argv.slice(2))).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
