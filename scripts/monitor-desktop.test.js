import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  historyStorage,
  monitorCommand,
  monitorOptions,
  sampleDesktop,
} from "./monitor-desktop.mjs";
import {
  monitorRows,
  nativeMemorySummary,
  privateWorkingSetSummary,
  renderMonitorReport,
  storageSummary,
} from "./monitor-report.mjs";

it("measures only temporary files and distinguishes an empty cache from an unavailable one", () => {
  const dir = mkdtempSync(join(tmpdir(), "plvs-monitor-"));
  try {
    expect(historyStorage(dir)).toEqual({ historyFiles: 0, historyBytes: 0 });
    writeFileSync(join(dir, ".tmpA"), "abc");
    writeFileSync(join(dir, ".tmpB"), "xy");
    writeFileSync(join(dir, "ignored"), "abc");
    expect(historyStorage(dir)).toEqual({ historyFiles: 2, historyBytes: 5 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(historyStorage(dir).historyBytes).toBeNull();
});

it("measures writes independently of file growth and excludes activity before sampling", () => {
  const capture = (t, n) =>
    sampleDesktop(
      { hostWriteBytes: n, volumeWriteBytes: n * 3 },
      () => null,
      t,
      new Date(t * 1000).toISOString(),
      { historyBytes: 1048576, historyFiles: 1 }
    );
  const samples = [capture(0, 4096), capture(10, 14336), capture(20, 24576)];
  const rows = monitorRows(samples, 10);
  expect(rows[0].hostRate).toBeNull();
  expect(rows[1]).toMatchObject({ history: 1, hostRate: 1, volumeRate: 3 });
  expect(storageSummary(samples)).toMatchObject({
    peakHistoryBytes: 1048576,
    hostWrittenBytes: 20480,
    volumeWrittenBytes: 61440,
  });
  expect(renderMonitorReport(samples, { interval: 10 })).toContain("Entire volume writes");
  expect(monitorRows([samples[0], capture(40, 20480)], 10)[1].hostRate).toBeNull();
  expect(storageSummary([samples[0], capture(11, 1)]).hostWrittenBytes).toBeNull();
  expect(capture(12, -1).storage.volumeWriteBytes).toBeNull();
});

const renderer = {
  ProcessId: 3,
  ParentProcessId: 2,
  Name: "msedgewebview2.exe",
  CommandLine: "--type=renderer --private=secret",
  PrivatePageCount: 4194304,
  WorkingSetSize: 2097152,
  KernelModeTime: 0,
  UserModeTime: 0,
  Candidate: 1048576,
};
const sample = (t, rows = [renderer], read = () => null) =>
  sampleDesktop({ state: 4, protocol: 2, rows }, read, t, new Date(t * 1000).toISOString());

it("targets only the dev identity when the optimized build has no adjacent CLI host", () => {
  const release = join("src-tauri", "target", "release", "plvs.exe");
  const debug = join("src-tauri", "target", "dev-identity", "debug");
  const cli = join(debug, "plvs-cli.exe");
  const files = new Set([cli, release]);
  const exists = (path) => files.has(path);
  expect(monitorCommand(exists)).toEqual([release, "--cli", "com.soundoer.plvs.dev"]);
  files.add(join(debug, "plvs.exe"));
  expect(monitorCommand(exists)).toEqual([cli]);
  expect(() => monitorCommand(() => false)).toThrow();
});

it("defaults to overnight observation and rejects ambiguous durations", () => {
  expect(monitorOptions([])).toMatchObject({ seconds: 43200, every: 10 });
  expect(monitorOptions(["--hours", "0.5"]).seconds).toBe(1800);
  for (const args of [
    ["--seconds", "0"],
    ["--every", "NaN"],
    ["--hours", "1", "--seconds", "30"],
  ])
    expect(() => monitorOptions(args)).toThrow();
});

it("retains disconnected sessions, audio errors and only the required diagnostics", () => {
  const read = (cmd) =>
    ({
      inspect: { transport: { source: "live", live: { state: "error", error: "secret" } } },
      window: { minimized: true, visible: true },
      dev: { native: { droppedFrames: 44, audioDroppedChunks: 0 } },
    })[cmd];
  const s = sample(1, [renderer], read);
  expect(s).toMatchObject({
    session: "Disconnected",
    window: "Minimized",
    capture: "error",
    candidateMiB: 1,
    ui: { droppedFrames: 44, audioDroppedChunks: 0 },
  });
  expect(JSON.stringify(s)).not.toContain("secret");
  expect(sample(2).ui.droppedFrames).toBeNull();
});

it("separates live Rust bytes from heap capacity and keeps missing history distinct from Clear", () => {
  const read = (timelineBufferBytes) => (cmd) =>
    cmd === "dev"
      ? {
          native: {
            memory: {
              rustLiveBytes: 4 * 1048576,
              heapAllocatedBytes: 6 * 1048576,
              heapCommittedBytes: 10 * 1048576,
              timelineBufferBytes,
              spectrumBufferBytes: 0,
              extra: "secret",
            },
          },
        }
      : null;
  const samples = [
    sample(0),
    sample(10, [], read(1048576)),
    sample(20, [], read(null)),
    sample(30, [], read(0)),
  ];
  expect(JSON.stringify(samples)).not.toContain("secret");
  expect(monitorRows(samples, 10).map((r) => r.native.timelineBuffer)).toEqual([null, 1, null, 0]);
  expect(nativeMemorySummary(samples)).toEqual({
    peak: {
      rustLive: 4,
      heapAllocated: 6,
      heapCommitted: 10,
      timelineBuffer: 1,
      spectrumBuffer: 0,
    },
    end: { rustLive: 4, heapAllocated: 6, heapCommitted: 10, timelineBuffer: 0, spectrumBuffer: 0 },
  });
  const report = renderMonitorReport(samples, { interval: 10 });
  expect(report).toContain("Rust live allocations");
  expect(report).toContain("Spectrum buffers");
  expect(renderMonitorReport([samples[0]], { interval: 10 })).not.toContain(
    "Rust live allocations"
  );
});

it("breaks CPU comparisons across missing observations and renderer replacement", () => {
  const rows = monitorRows(
    [
      sample(0),
      sample(10, [{ ...renderer, UserModeTime: 5000000 }]),
      sample(20, [{ ...renderer, ProcessId: 4 }]),
      sample(70, [{ ...renderer, ProcessId: 4 }]),
      sample(80, []),
    ],
    10
  );
  expect(rows.map((r) => r.webCpu)).toEqual([null, 5, null, null, null]);
  expect(rows[3].gap).toBe(true);
  expect(rows[4].renderer).toBeNull();
});

it("sums renderer memory and preserves each estimate when another renderer appears", () => {
  const s = sample(1, [
    { ...renderer, PrivateWorkingSetSize: 524288 },
    { ...renderer, ProcessId: 5, Candidate: 2097152, PrivateWorkingSetSize: 1048576 },
  ]);
  expect(s.processes.map((p) => p.candidateMiB)).toEqual([1, 2]);
  expect(monitorRows([s], 10)[0]).toMatchObject({ renderer: 4, commit: 8, candidate: 2 });
  expect(monitorRows([s], 10)[0].privateSet).toMatchObject({
    renderer: 1.5,
    webview: 1.5,
    total: null,
  });
  expect(sample(2, [{ ...renderer, Candidate: -1 }]).candidateMiB).toBeNull();
});

it("counts renderers once in Task Manager totals and peaks at a single observation", () => {
  const host = {
    ...renderer,
    ProcessId: 1,
    Name: "plvs.exe",
    CommandLine: "",
    PrivateWorkingSetSize: 2 * 1048576,
  };
  const browser = { ...renderer, ProcessId: 2, CommandLine: "", PrivateWorkingSetSize: 524288 };
  const first = sample(0, [host, browser, { ...renderer, PrivateWorkingSetSize: 1048576 }]);
  const second = sample(10, [
    { ...host, PrivateWorkingSetSize: 0 },
    browser,
    { ...renderer, PrivateWorkingSetSize: 2097152 },
  ]);
  const summary = privateWorkingSetSummary([first, second]);
  expect(summary.peak).toEqual({ host: 2, webview: 2.5, renderer: 2, total: 3.5 });
  expect(summary.end).toEqual({ host: 0, webview: 2.5, renderer: 2, total: 2.5 });
  const html = renderMonitorReport([first, second], { interval: 10 });
  expect(html).toContain("<td>2.0</td><td>1.5</td><td>1.0</td><td>3.5</td>");
  for (const missing of [renderer, { ...renderer, PrivateWorkingSetSize: -1 }]) {
    const partial = sample(20, [host, browser, missing]);
    expect(privateWorkingSetSummary([partial]).end).toEqual({
      host: 2,
      webview: null,
      renderer: null,
      total: null,
    });
  }
});

it("distinguishes failed observations from a confirmed missing renderer", () => {
  const failed = sampleDesktop({ failed: true }, () => null, 10, new Date(10000).toISOString());
  const rows = monitorRows([sample(0), failed, sample(20, [])], 10);
  expect(rows.map((row) => row.state.at(-1))).toEqual(["3", "Observer unavailable", "No renderer"]);
});

it("dates multi-day events and draws isolated rates without connecting gaps", () => {
  const samples = [
    sample(0),
    sample(10, [{ ...renderer, UserModeTime: 5000000 }]),
    sample(86400, []),
  ];
  const html = renderMonitorReport(samples, { interval: 10 });
  for (const row of [samples[0], samples[2]]) {
    const day = new Date(row.at).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit" });
    expect(html).toContain(day + " ");
  }
  const cpu = html.split("CPU · 100% per logical core</h2>")[1].split("</section>")[0];
  expect(cpu).toMatch(/stroke-linecap="round" d="M[0-9. ]+h0"/);
});

it("renders gaps, counters and escaped labels offline", () => {
  const s = sample(40, []);
  s.capture = "<script>";
  const html = renderMonitorReport([sample(0), s], {
    interval: 10,
    reason: "Interrupted",
    missingRendererSamples: 1,
  });
  expect(html).toContain("Disconnected");
  expect(html).toContain("· gap");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toMatch(/NaN|undefined|<script>/);
});
