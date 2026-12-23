import { deriveAnalysisRequests, livePanelSubscriptions } from "../analysis/analysisRequests.js";
import { createLivePanelPeaks } from "../lib/livePanelPeaks.js";

// File slabs already summarize all recorded modes. Share a single lookup per
// slab revision, including across panels with different axes or Stereo Map modes.
function summaries(project) {
  const cache = new WeakMap();
  return (rows) => {
    if (!rows?.length) return null;
    const cached = cache.get(rows);
    if (cached && cached.version === rows.version) return cached.result;
    const result = project(rows, rows.length - 1);
    cache.set(rows, { version: rows.version, result });
    return result;
  };
}

// Markers and Polar Level depend on the order of observations. Feed the same
// trackers as File analysis, with a growing prefix so an earlier fan cannot
// see future pairs. This cursor owns no copy of the recorded rows.
function replay(configs, getRows) {
  const { kind, key } = configs[0];
  const peaks = createLivePanelPeaks();
  let source, centers, start;
  const prefix = {
    length: 0,
    timestampAt: (i) => source.timestampAt(i),
    rowAt: (i) => source.rowAt(i),
  };
  function advance(yieldNow) {
    const rows = getRows(key);
    if (
      source !== rows ||
      start !== rows?.retainedStartSequence ||
      prefix.length > (rows?.length ?? 0)
    ) {
      start = rows?.retainedStartSequence;
      source = rows;
      centers = null;
      prefix.length = 0;
      peaks.reconcile([]);
      peaks.reconcile(configs);
    }
    while (prefix.length < (rows?.length ?? 0)) {
      const index = prefix.length++;
      const time = rows.timestampAt(index);
      if (kind === "polar") peaks.ingestPolar(key, prefix, time);
      else {
        const row = rows.rowAt(index);
        centers ??= row.bands.map((b) => b.fCenter);
        peaks.ingest(
          { spectrumResultsByKey: { [key]: { bandCentersHz: centers, smoothDb: row.dbList } } },
          time
        );
      }
      if (prefix.length % 16 === 0 && yieldNow()) return false;
    }
    return true;
  }
  return {
    advance,
    pending() {
      const rows = getRows(key);
      return (
        rows !== source ||
        start !== rows?.retainedStartSequence ||
        prefix.length !== (rows?.length ?? 0)
      );
    },
    read(panelId) {
      if (!source || source !== getRows(key) || !prefix.length || prefix.length !== source.length)
        return null;
      return peaks.read(panelId, key);
    },
  };
}

// An independent File view shares the file's analysis, never Desktop's
// panel namespace. Keys come from effective File channels, not Live input.
export function createFileViewInstruments(intake, workspace, channelCount) {
  const requests = deriveAnalysisRequests(workspace, { channelCount });
  const { peaks } = livePanelSubscriptions(workspace, requests, "file");
  const byPanel = new Map(peaks.map((config) => [config.panelId, config]));
  const groups = new Map();
  for (const config of peaks) {
    if (config.kind === "stereo") continue;
    if (!groups.has(config.key)) groups.set(config.key, []);
    groups.get(config.key).push(config);
  }
  const cursors = new Map();
  for (const [key, configs] of groups) {
    const getRows =
      configs[0].kind === "polar"
        ? (k) => intake.getVisualVectorscopeHistByKey(k)
        : (k) => intake.getSpectrogramSnapsForKey(k);
    cursors.set(key, replay(configs, getRows));
  }
  const stereo = summaries((rows, index) => rows.holdAt(index)?.values);
  const spectrum = summaries((rows, index) => {
    const hold = rows.maxHoldAt(index);
    return { primary: hold?.dbList, secondary: hold?.dbListB };
  });
  return {
    pending() {
      for (const cursor of cursors.values()) if (cursor.pending()) return true;
      return false;
    },
    advance(yieldNow = () => false) {
      for (const cursor of cursors.values()) if (!cursor.advance(yieldNow)) return false;
      return true;
    },
    peakRuntime: intake.peakRuntime,
    liveSpectrumHolds: {
      read(_panelId, key, mode) {
        if (mode !== "hold") return null;
        return (
          spectrum(intake.getSpectrogramSnapsForKey(key)) ?? { primary: null, secondary: null }
        );
      },
    },
    livePanelPeaks: {
      playbackMax: intake.livePanelPeaks.playbackMax,
      correlation: (key) => intake.fileCorrelations?.get(key),
      read(panelId, key) {
        const config = byPanel.get(panelId);
        if (config?.key !== key) return null;
        if (config.kind === "stereo") {
          const values = stereo(intake.getVisualStereoMapHistByKey(key))?.[config.mode];
          return { config, peaks: values ? { values } : null };
        }
        // While catching up, suppress sender-local tracking of the latest row.
        return cursors.get(key).read(panelId) ?? { config };
      },
    },
  };
}
