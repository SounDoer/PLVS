import { invoke } from "@tauri-apps/api/core";
import { decodeHistoryRows } from "./commands.js";
import { decodeFrameWire } from "./frameWire.js";
import { decodeCentiDb, validStereoMapHistoryRow } from "../lib/packedHistoryCodecs.js";

export async function readHistoryGap(request) {
  return decodeHistoryGap(decodeFrameWire(await invoke("live_history_gap", request)), request);
}

// These records already use measurement time. Preserve the native sequence join
// when several analysis ticks have the same timestamp.
export function decodeHistoryGap(page, { generation, after, before }) {
  const { through, bandCentersHz: grid } = page;
  if (page.generation !== generation || !Number.isSafeInteger(through) || through >= before)
    throw new Error("Invalid history gap response");
  if (through <= after) return { through: after, rows: [] };
  const rows = decodeHistoryRows(page.frames, after, through, 0, Number.MAX_SAFE_INTEGER);
  const ticks = new Map();
  for (const { sequence, frame } of rows) {
    const tick = frame.visualHistTick;
    if (!tick) continue;
    if (page.historyProjected) frame.historyProjected = true;
    for (const row of Object.values(tick.stereoMapByKey ?? {})) {
      if (row.packedV1 !== undefined && !validStereoMapHistoryRow(row, grid?.length))
        throw new Error("Invalid recovered Stereo Map row");
      row.bandCentersHz = grid;
    }
    tick.spectrumByKey = Object.create(null);
    ticks.set(sequence, tick);
  }
  for (const { sequence, key, values } of page.spectra) {
    const tick = ticks.get(sequence);
    if (!tick) continue;
    if (
      !(values instanceof Int16Array) ||
      !grid.length ||
      (values.length !== grid.length && values.length !== 2 * grid.length)
    )
      throw new Error("Invalid recovered Spectrum row");
    tick.spectrumByKey[key] = {
      bandCentersHz: grid,
      smoothDb: Float32Array.from(values.subarray(0, grid.length), decodeCentiDb),
      smoothDbB: Float32Array.from(values.subarray(grid.length), decodeCentiDb),
    };
  }
  return { through, rows };
}
