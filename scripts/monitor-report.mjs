const fmt = (n) => (Number.isFinite(n) ? n.toFixed(1) : "—");

function escapeText(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

const mib = (bytes) => (Number.isFinite(bytes) ? bytes / 1048576 : null);

function written(start, end, key) {
  const a = start?.storage?.[key];
  const b = end.storage?.[key];
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
}

function historyTotal(timeline, spectrum) {
  return Number.isFinite(timeline) && Number.isFinite(spectrum) ? timeline + spectrum : null;
}

const historyCategories = [
  ["waveform", "Waveform"],
  ["spectrum", "Spectrum"],
  ["stereoMap", "Stereo Map"],
  ["vectorscope", "Vectorscope"],
  ["other", "Other measurements and overhead"],
];

export function storageSummary(samples) {
  const last = samples.at(-1);
  const timelineWrittenBytes = written(samples[0], last, "timelineWriteBytes");
  const spectrumWrittenBytes = written(samples[0], last, "spectrumWriteBytes");
  const historyWrittenBytes = historyTotal(timelineWrittenBytes, spectrumWrittenBytes);
  const seconds = last.t - samples[0].t;
  let peakHistoryBytes = null;
  for (const s of samples) {
    const size = s.storage?.historyBytes;
    if (Number.isFinite(size)) peakHistoryBytes = Math.max(peakHistoryBytes ?? 0, size);
  }
  return {
    peakHistoryBytes,
    endHistoryBytes: last.storage?.historyBytes ?? null,
    timelineWrittenBytes,
    spectrumWrittenBytes,
    waveformWrittenBytes: written(samples[0], last, "waveformWriteBytes"),
    stereoMapWrittenBytes: written(samples[0], last, "stereoMapWriteBytes"),
    vectorscopeWrittenBytes: written(samples[0], last, "vectorscopeWriteBytes"),
    otherWrittenBytes: written(samples[0], last, "otherWriteBytes"),
    historyWrittenBytes,
    historyBytesPerHour:
      seconds > 0 && historyWrittenBytes !== null ? (historyWrittenBytes * 3600) / seconds : null,
    hostWrittenBytes: written(samples[0], last, "hostWriteBytes"),
    volumeWrittenBytes: written(samples[0], last, "volumeWriteBytes"),
  };
}

function privateWorkingSet(processes) {
  const sum = (group) =>
    group.length && group.every((p) => Number.isFinite(p.privateWorkingSetMiB))
      ? group.reduce((total, p) => total + p.privateWorkingSetMiB, 0)
      : null;
  const host = sum(processes.filter((p) => p.kind === "host"));
  const webview = sum(processes.filter((p) => p.kind !== "host"));
  const renderer = sum(processes.filter((p) => p.kind === "renderer"));
  return {
    host,
    webview,
    renderer,
    total: host === null || webview === null ? null : host + webview,
  };
}

export function privateWorkingSetSummary(samples) {
  const peak = { host: null, webview: null, renderer: null, total: null };
  let end = null;
  for (const s of samples) {
    end = privateWorkingSet(s.processes);
    for (const key of Object.keys(peak)) {
      if (end[key] !== null) peak[key] = Math.max(peak[key] ?? 0, end[key]);
    }
  }
  return { peak, end };
}

const heapMetrics = {
  rustLive: "Rust live allocations",
  heapAllocated: "Default heap allocated",
  heapCommitted: "Default heap committed",
};
const bufferMetrics = {
  timelineBuffer: "Timeline buffers",
  spectrumBuffer: "Spectrum buffers",
};
const nativeMetrics = { ...heapMetrics, ...bufferMetrics };

function nativeMemory(sample) {
  return Object.fromEntries(
    Object.keys(nativeMetrics).map((key) => [key, mib(sample.nativeMemory?.[key + "Bytes"])])
  );
}

export function nativeMemorySummary(samples) {
  const peak = nativeMemory({});
  let end = null;
  for (const sample of samples) {
    end = nativeMemory(sample);
    for (const key of Object.keys(peak)) {
      if (end[key] !== null) peak[key] = Math.max(peak[key] ?? 0, end[key]);
    }
  }
  return { peak, end };
}

export function monitorRows(samples, every) {
  return samples.map((s, i) => {
    const prev = samples[i - 1];
    const gap = prev && s.t - prev.t > every * 1.6;
    const writeRate = (key) => {
      const bytes = written(prev, s, key);
      return bytes === null || gap || s.t <= prev.t ? null : bytes / 1024 / (s.t - prev.t);
    };
    const timelineRate = writeRate("timelineWriteBytes");
    const spectrumRate = writeRate("spectrumWriteBytes");
    const selected = (kind) => s.processes.filter((p) => p.kind === kind);
    const sum = (kind, key) => {
      const group = selected(kind);
      return group.length && group.every((p) => Number.isFinite(p[key]))
        ? group.reduce((a, p) => a + p[key], 0)
        : null;
    };
    const cpu = (kind) => {
      const group = selected(kind);
      const prior = prev?.processes.filter((p) => p.kind === kind);
      if (gap || !prior || !group.length || prior.length !== group.length || s.t <= prev.t)
        return null;
      let delta = 0;
      for (const p of group) {
        const before = prior.find((old) => old.pid === p.pid)?.cpuMs;
        if (!Number.isFinite(before) || !Number.isFinite(p.cpuMs) || p.cpuMs < before) return null;
        delta += p.cpuMs - before;
      }
      return delta / 10 / (s.t - prev.t);
    };
    const state = [
      s.session,
      s.window,
      s.capture,
      s.observerFailed
        ? "Observer unavailable"
        : selected("renderer")
            .map((p) => p.pid)
            .sort()
            .join("+") || "No renderer",
    ];
    return {
      s,
      gap,
      state,
      privateSet: privateWorkingSet(s.processes),
      native: { ...nativeMemory(s), hostCommit: sum("host", "privateMb") },
      host: sum("host", "workingSetMb"),
      renderer: sum("renderer", "workingSetMb"),
      commit: sum("renderer", "privateMb"),
      candidate: s.candidateMiB,
      appCpu: cpu("host"),
      webCpu: cpu("renderer"),
      history: mib(s.storage?.historyBytes),
      historyWritten: mib(
        historyTotal(
          written(samples[0], s, "timelineWriteBytes"),
          written(samples[0], s, "spectrumWriteBytes")
        )
      ),
      timelineRate,
      spectrumRate,
      waveformRate: writeRate("waveformWriteBytes"),
      stereoMapRate: writeRate("stereoMapWriteBytes"),
      vectorscopeRate: writeRate("vectorscopeWriteBytes"),
      otherRate: writeRate("otherWriteBytes"),
      historyRate: historyTotal(timelineRate, spectrumRate),
      hostWritten: mib(written(samples[0], s, "hostWriteBytes")),
      volumeWritten: mib(written(samples[0], s, "volumeWriteBytes")),
      hostRate: writeRate("hostWriteBytes"),
      volumeRate: writeRate("volumeWriteBytes"),
    };
  });
}

export function renderMonitorReport(samples, result) {
  const rows = monitorRows(samples, result.interval);
  const last = rows.at(-1);
  const storage = storageSummary(samples);
  const startMs = Date.parse(rows[0].s.at) - rows[0].s.t * 1000;
  const showDay = new Date(startMs).toDateString() !== new Date(last.s.at).toDateString();
  const clock = ({ at }) => {
    const date = new Date(at);
    const day = showDay
      ? date.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit" }) + " "
      : "";
    return day + date.toLocaleTimeString("en-GB", { hour12: false });
  };
  const timing = rows.filter(
    (r, i) =>
      r.s.inputTiming &&
      (!i || JSON.stringify(r.s.inputTiming) !== JSON.stringify(rows[i - 1].s.inputTiming))
  );
  const events = rows.filter(
    (r, i) =>
      !i ||
      r.gap ||
      r.state.join() !== rows[i - 1].state.join() ||
      r.s.startedAt !== rows[i - 1].s.startedAt ||
      r.s.ui.droppedFrames !== rows[i - 1].s.ui.droppedFrames ||
      r.s.ui.audioDroppedChunks !== rows[i - 1].s.ui.audioDroppedChunks
  );
  const x = (r) => 60 + (920 * r.s.t) / Math.max(last.s.t, 1);
  const colors = ["#13756c", "#b84b24", "#4356ae", "#9261a3", "#766017"];
  function chart(title, series, data = (r) => r) {
    let max = 1;
    for (const r of rows) for (const [key] of series) max = Math.max(max, data(r)[key] ?? 0);
    const y = (v) => 180 - (155 * v) / max;
    const paths = series.map(([key], i) => {
      let path = "",
        down = false;
      for (const r of rows) {
        if (!Number.isFinite(data(r)[key])) {
          down = false;
          continue;
        }
        // A zero-length segment with a round cap keeps an isolated observation visible.
        const point = x(r).toFixed(1) + " " + y(data(r)[key]).toFixed(1);
        path += down && !r.gap ? "L" + point : "M" + point + "h0";
        down = true;
      }
      return (
        '<path fill="none" stroke="' +
        colors[i] +
        '" stroke-width="2" stroke-linecap="round" d="' +
        path +
        '"/>'
      );
    });
    return `<section><h2>${title}</h2>${series.map(([, name], i) => `<b style="color:${colors[i]}">● ${name}</b>`).join("")}
 <svg viewBox="0 0 1000 211" role="img" aria-label="${title}">
 ${[0, 0.5, 1].map((f) => `<text x="52" y="${y(f * max) + 5}" text-anchor="end">${fmt(f * max)}</text><path stroke="#dfe5e9" d="M60 ${y(f * max)}H980"/>`).join("")}
 ${events.map((r) => `<path stroke="#98a2b5" stroke-dasharray="3 4" d="M${x(r)} 20V180"/>`).join("")}
 ${paths.join("")}
 ${[0, 0.25, 0.5, 0.75, 1].map((f) => `<text x="${60 + 920 * f}" y="204" text-anchor="${f === 1 ? "end" : "middle"}">${clock({ at: startMs + last.s.t * f * 1000 })}</text>`).join("")}
 </svg></section>`;
  }
  const points = [
    ...new Set(
      [rows[0], ...[1, 4, 8, 12].map((h) => rows.find((r) => r.s.t >= h * 3600)), last].filter(
        Boolean
      )
    ),
  ];
  const table = (heads, values) =>
    `<table><tr>${heads.map((h) => "<th>" + h + "</th>").join("")}</tr>${values.map((row) => "<tr>" + row.map((v) => "<td>" + escapeText(v ?? "—") + "</td>").join("") + "</tr>").join("")}</table>`;
  const elapsed = last.s.t - rows[0].s.t;
  const breakdown = samples.some((s) => Number.isFinite(s.storage?.waveformWriteBytes))
    ? `<section><h2>History writes by category</h2>${table(
        ["Category", "Written (MiB)", "Average (MiB/h)", "Share (%)"],
        historyCategories.map(([key, label]) => {
          const bytes = storage[key + "WrittenBytes"];
          const amount = mib(bytes);
          return [
            label,
            fmt(amount),
            fmt(amount !== null && elapsed > 0 ? (amount * 3600) / elapsed : null),
            fmt(
              bytes !== null && storage.historyWrittenBytes > 0
                ? (bytes * 100) / storage.historyWrittenBytes
                : null
            ),
          ];
        })
      )}<small>Timeline includes Waveform, Stereo Map, Vectorscope and Other. Other includes spatial bands, readings, timestamps, descriptors and alignment bytes.</small></section>
    ${chart(
      "History writes by category · KiB/s",
      historyCategories.map(([key, label]) => [key + "Rate", label])
    )}`
    : "";
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>PLVS Desktop Monitor</title>
 <style>body{font:15px/1.5 system-ui;color:#203348;background:#f2f5f8;margin:3% auto;padding:0 3%;max-width:1100px;font-variant-numeric:tabular-nums}
 section{background:white;border-radius:14px;padding:20px;margin:18px 0;overflow:auto}h1,h2{margin:0 0 8px;letter-spacing:-.03em}h2{font-size:19px}b{margin-right:24px}svg{display:block;width:100%;min-width:600px;fill:#526278;font-size:13px}table{width:100%;border-collapse:collapse}td,th{padding:7px;text-align:left;border-bottom:1px solid #e6ebef;white-space:nowrap}small{color:#536780}</style>
 <h1>PLVS Desktop Monitor</h1>${escapeText(result.reason)} · ${new Date(rows[0].s.at).toLocaleString("en-GB")} · ${rows.length} samples · ${Math.round(last.s.t)} seconds
 <p>Peak renderer working set <strong>${fmt(result.peak?.rendererRssMiB)} MiB</strong> · Latest <strong>${fmt(last.renderer)} MiB</strong> · Missing renderer samples ${result.missingRendererSamples}</p>
 ${chart(
   "Private working set · MiB",
   [
     ["host", "PLVS host"],
     ["webview", "WebView2 group"],
     ["renderer", "Renderer within WebView2"],
     ["total", "Host + WebView2"],
   ],
   (r) => r.privateSet
 )}
 <section><h2>Private working set checkpoints · MiB</h2>
 <small>Compare with Memory in Windows Task Manager. WebView2 includes its renderers. The total counts each process once.</small>
 ${table(
   ["Local time", "PLVS host", "WebView2 group", "Of which renderer", "Total"],
   points.map((r) => [
     clock(r.s),
     ...["host", "webview", "renderer", "total"].map((key) => fmt(r.privateSet[key])),
   ])
 )}</section>
 ${chart("Memory · MiB", [
   ["renderer", "Renderer RAM"],
   ["commit", "Renderer private commit"],
   ["host", "Host RAM"],
   ["candidate", "Possible Oilpan commit"],
 ])}
 ${
   rows.some((r) => r.s.nativeMemory)
     ? `
 ${chart(
   "Host allocations · MiB",
   [["hostCommit", "Host private commit"], ...Object.entries(heapMetrics)],
   (r) => r.native
 )}
 <small>These measurements overlap. Rust counts requested bytes still live. The Windows default heap includes native libraries and can retain unused pages. Host private commit also covers memory outside that heap.</small>
 ${chart("Live history buffers · MiB", Object.entries(bufferMetrics), (r) => r.native)}
 <small>Selected buffer capacities in the current history index, included in Rust allocations. A busy or unavailable index leaves a gap.</small>
 `
     : ""
 }
 ${chart("CPU · 100% per logical core", [
   ["webCpu", "Renderer"],
   ["appCpu", "Host"],
 ])}
 <small>RAM is the working set. Commit can stay high when pages leave RAM. The possible Oilpan region is an estimate within renderer commit. Do not add these lines together. Dashed lines mark events below. Missing values appear as gaps.</small>
 <section><h2>Storage during recording</h2>
 <p>Peak history size <strong>${fmt(mib(storage.peakHistoryBytes))} MiB</strong> · Host writes <strong>${fmt(last.hostWritten)} MiB</strong> · Entire volume writes <strong>${fmt(last.volumeWritten)} MiB</strong></p>
 <small>History size includes all dev sessions in the cache. Host I/O includes pipes and other files. Volume writes include every app on the drive.</small></section>
 ${
   samples.some((s) => Number.isFinite(s.storage?.timelineWriteBytes))
     ? `<section><h2>Live history writes</h2>
 <p>Total <strong>${fmt(last.historyWritten)} MiB</strong> · Timeline <strong>${fmt(mib(storage.timelineWrittenBytes))} MiB</strong> · Spectrum <strong>${fmt(mib(storage.spectrumWrittenBytes))} MiB</strong> · Average <strong>${fmt(mib(storage.historyBytesPerHour))} MiB/h</strong></p>
 <small>Successful file writes by this app instance include reused blocks. Windows caching and SSD behavior affect physical writes. These figures cannot measure SSD wear.</small></section>
 ${chart("Live history writes · KiB/s", [
   ["historyRate", "Total"],
   ["timelineRate", "Timeline"],
   ["spectrumRate", "Spectrum"],
 ])}`
     : ""
 }
 ${breakdown}
 ${chart("Live history · MiB", [["history", "Temporary file size"]])}
 ${chart("PLVS host writes · KiB/s", [["hostRate", "All write I/O"]])}
 ${chart("Cache volume writes · KiB/s", [["volumeRate", "All applications"]])}
 <section><h2>Checkpoints · MiB</h2>${table(
   [
     "Local time",
     "Hours",
     "Renderer RAM",
     "Renderer private commit",
     "Host RAM",
     "Possible Oilpan",
     "History size",
     "History writes",
     "Host writes",
     "Volume writes",
   ],
   points.map((r) => [
     clock(r.s),
     (r.s.t / 3600).toFixed(3),
     ...[
       r.renderer,
       r.commit,
       r.host,
       r.candidate,
       r.history,
       r.historyWritten,
       r.hostWritten,
       r.volumeWritten,
     ].map(fmt),
   ])
 )}</section>
 ${
   timing.length
     ? `<section><h2>Windows capture timing</h2>${table(
         [
           "Local time",
           "Startup xruns",
           "Runtime xruns",
           "Late deliveries",
           "Delay returns",
           "Capture gaps",
           "Capture returns",
           "Invalid timestamps",
           "Possible interruptions",
         ],
         timing.map(({ s }) => [
           clock(s),
           s.inputTiming.startupXruns,
           s.inputTiming.runtimeXruns,
           s.inputTiming.lateDeliveries,
           s.inputTiming.delayReturns,
           s.inputTiming.captureGaps,
           s.inputTiming.captureReturns,
           s.inputTiming.invalidTimestamps,
           s.inputTiming.possibleInterruptions,
         ])
       )}<small>Process totals at observation time. Categories can overlap. A late delivery or a driver flag alone cannot establish missing audio.</small></section>`
     : ""
 }
 <section><h2>Changes and cumulative counters</h2>${table(
   ["Local time", "Session", "Window", "Source state", "Renderer PID", "UI drops", "Audio drops"],
   events.map((r) => [
     clock(r.s) + (r.gap ? " · gap" : ""),
     ...r.state,
     r.s.ui.droppedFrames,
     r.s.ui.audioDroppedChunks,
   ])
 )}
 <small>First row is the baseline. Counts may include drops before recording. Times reflect first observation.</small></section></html>`;
}
