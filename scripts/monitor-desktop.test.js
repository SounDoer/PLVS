import { expect, it } from "vitest";
import { monitorOptions, sampleDesktop } from "./monitor-desktop.mjs";
import { monitorRows, renderMonitorReport } from "./monitor-report.mjs";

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
  const s = sample(1, [renderer, { ...renderer, ProcessId: 5, Candidate: 2097152 }]);
  expect(s.processes.map((p) => p.candidateMiB)).toEqual([1, 2]);
  expect(monitorRows([s], 10)[0]).toMatchObject({ renderer: 4, commit: 8, candidate: 2 });
  expect(sample(2, [{ ...renderer, Candidate: -1 }]).candidateMiB).toBeNull();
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
