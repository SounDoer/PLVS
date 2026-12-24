import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { desktopSignal } from "./desktop-signal.mjs";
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
  expect(storageSummary(samples).historyWrittenBytes).toBeNull();
});

it("measures successful history writes across reuse and Clear without guessing missing values", () => {
  const capture = (t, timelineBytes, spectrumBytes, historyBytes = 9000) =>
    sampleDesktop(
      {},
      () => ({ native: { historyWrites: { timelineBytes, spectrumBytes, extra: "secret" } } }),
      t,
      new Date(t * 1000).toISOString(),
      { historyBytes }
    );
  const start = capture(0, 1024, 4096);
  const end = capture(10, 11264, 24576);
  const samples = [start, end, capture(20, 11264, 24576, 0)];
  expect(JSON.stringify(samples)).not.toContain("secret");
  expect(storageSummary(samples)).toMatchObject({
    endHistoryBytes: 0,
    timelineWrittenBytes: 10240,
    spectrumWrittenBytes: 20480,
    historyWrittenBytes: 30720,
    historyBytesPerHour: 5529600,
  });
  const rows = monitorRows(samples, 10);
  expect(rows[1]).toMatchObject({ timelineRate: 1, spectrumRate: 2, historyRate: 3 });
  expect(rows[2].historyRate).toBe(0);
  expect(monitorRows([start, end], 2)[1].historyRate).toBeNull();
  expect(storageSummary([start, capture(10, 0, 9000)]).historyWrittenBytes).toBeNull();
  expect(storageSummary([start, capture(10, 2048, null)]).historyWrittenBytes).toBeNull();
  expect(storageSummary([start]).historyBytesPerHour).toBeNull();
  expect(renderMonitorReport(samples, { interval: 10 })).toContain("Live history writes · KiB/s");
  expect(renderMonitorReport(samples, { interval: 10 })).not.toContain(
    "History writes by category"
  );
});

it("reconciles five history categories without adding the timeline subtotal twice", () => {
  const capture = (t, factor) =>
    sampleDesktop(
      {},
      () => ({
        native: {
          historyWrites: {
            waveformBytes: factor * 1048576,
            spectrumBytes: factor * 2097152,
            stereoMapBytes: factor * 4194304,
            vectorscopeBytes: factor * 1048576,
            otherBytes: factor * 2097152,
            timelineBytes: factor * 8388608,
          },
        },
      }),
      t,
      new Date(t * 1000).toISOString()
    );
  const samples = [capture(2, 1), capture(3602, 2)];
  const summary = storageSummary(samples);
  expect(summary.historyWrittenBytes).toBe(10 * 1048576);
  expect(
    summary.waveformWrittenBytes +
      summary.spectrumWrittenBytes +
      summary.stereoMapWrittenBytes +
      summary.vectorscopeWrittenBytes +
      summary.otherWrittenBytes
  ).toBe(summary.historyWrittenBytes);
  const row = monitorRows(samples, 3600)[1];
  expect(row.stereoMapRate).toBeCloseTo(4096 / 3600);
  expect(
    row.waveformRate + row.spectrumRate + row.stereoMapRate + row.vectorscopeRate + row.otherRate
  ).toBeCloseTo(row.historyRate);
  const result = { interval: 3600, reason: "Completed", missingRendererSamples: 0 };
  const html = renderMonitorReport(samples, result);
  expect(html).toContain("<td>Stereo Map</td><td>4.0</td><td>4.0</td><td>40.0</td>");
  expect(html).not.toContain("undefined");
  const idle = renderMonitorReport([samples[0], capture(3602, 1)], result);
  expect(idle).toContain("<td>Waveform</td><td>0.0</td><td>0.0</td><td>—</td>");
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

it("keeps renderer progress and heap estimates separate from process memory", () => {
  const row = sample(10, [], () => ({
    renderer: {
      jsHeap: { usedBytes: 123, totalBytes: 456 },
      domNodeCount: 44,
      animationFrame: { count: 17, latestAgeMs: 2.5 },
    },
  }));
  expect(row.renderer).toEqual({
    jsHeapUsedBytes: 123,
    jsHeapTotalBytes: 456,
    domNodeCount: 44,
    animationFrames: 17,
    latestAgeMs: 2.5,
  });
  expect(sample(10, [], () => ({ renderer: {} })).renderer.jsHeapUsedBytes).toBeNull();
});

it("keeps device timing separate from confirmed audio drops and omits raw device details", () => {
  const current = sample(10, [], () => ({
    native: {
      audioDroppedChunks: 0,
      inputTiming: {
        startupXruns: 1,
        runtimeXruns: 2,
        lateDeliveries: 3,
        delayReturns: 2,
        captureGaps: 4,
        captureReturns: 3,
        invalidTimestamps: -1,
        possibleInterruptions: 1,
        device: "secret",
      },
    },
  }));
  expect(current.inputTiming).toMatchObject({
    possibleInterruptions: 1,
    invalidTimestamps: null,
    delayReturns: 2,
    captureReturns: 3,
  });
  expect(current.ui.audioDroppedChunks).toBe(0);
  expect(JSON.stringify(current)).not.toContain("secret");
  expect(renderMonitorReport([sample(0), current], { interval: 10 })).toContain(
    "Windows capture timing"
  );
});

it("retains disconnected sessions, audio errors and only the required diagnostics", () => {
  const read = (cmd) =>
    ({
      inspect: { transport: { source: "live", live: { state: "error", error: "secret" } } },
      window: { minimized: true, visible: true },
      dev: {
        native: {
          droppedFrames: 44,
          audioDroppedChunks: 0,
          currentInflightFrames: 120,
          inflightLimit: 120,
        },
      },
    })[cmd];
  const s = sample(1, [renderer], read);
  expect(s).toMatchObject({
    session: "Disconnected",
    window: "Minimized",
    capture: "error",
    candidateMiB: 1,
    ui: {
      droppedFrames: 44,
      audioDroppedChunks: 0,
      currentInflightFrames: 120,
      inflightLimit: 120,
    },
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

it("never treats frozen desktop samples or failed reads as a stopped player", () => {
  const sample = {
    state: "running",
    gen: 1,
    seq: 576440,
    channels: 2,
    fresh: "fresh",
    peaks: [-17, -19],
    integrated: -16,
  };
  const observe = desktopSignal(sample);
  expect(observe(sample, 0).status).toBe("desktop-stalled");
  expect(observe({ ...sample, fresh: "stale" }, 61000).resume).toBe(false);
  expect(observe(sample, 180000).end).toBe("desktop-stalled");
  expect(observe(null, 200000).resume).toBe(false);
  expect(observe(null, 380000).end).toBe("unavailable");
  expect(observe({ ...sample, seq: 576441 }, 390000).status).toBe("healthy");
});

it("only attempts player recovery once per uninterrupted minute of advancing quiet readings", () => {
  const sample = {
    state: "running",
    gen: 1,
    seq: 0,
    channels: 2,
    fresh: "fresh",
    peaks: [null, null],
    integrated: -16,
  };
  const observe = desktopSignal(sample);
  const quiet = (ms) => observe({ ...sample, seq: ms + 1 }, ms);
  expect(quiet(0).resume).toBe(false);
  expect(quiet(59999).resume).toBe(false);
  expect(observe(null, 60000).resume).toBe(false);
  expect(quiet(61000).resume).toBe(false);
  expect(quiet(121000).resume).toBe(true);
  expect(quiet(130000).resume).toBe(false);
  expect(quiet(241000).end).toBe("signal-lost");
});
