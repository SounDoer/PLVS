import { HistoryColumns } from "./HistoryColumns.js";
import { AudioSnapHistorySlab } from "./AudioSnapHistorySlab.js";

// Numerical panels and Playback Max share the same decoded measurement page.
// Equal timestamps remain separate observations in capture order.
const PAGE_MS = 20000;
export class MeterDetails {
  constructor(read, buildAudio) {
    this.columns = new HistoryColumns(
      async (token, [start]) => {
        const frames = await read(token, start, start + PAGE_MS - 1);
        const audio = new AudioSnapHistorySlab(Math.max(1, frames.length));
        const page = new Map();
        for (const frame of frames) {
          const t = frame.timestampMs;
          if (!page.has(t)) page.set(t, { playback: [], audio: [] });
          const group = page.get(t);
          const values = (levels) => levels.map((x) => Math.fround(x ?? -Infinity));
          const peakDb = values(frame.peakDb);
          if (peakDb.length)
            group.playback.push({
              peakDb,
              rmsDb: values(frame.rmsDb),
              momentary: Math.fround(frame.lufsMomentary ?? -Infinity),
              shortTerm: Math.fround(frame.lufsShortTerm ?? -Infinity),
            });
          if (frame.loudnessHistTick) {
            audio.push(buildAudio(frame.loudnessHistTick, peakDb), t);
            group.audio.push(audio.rowAt(audio.length - 1));
          }
        }
        return [[page]];
      },
      true,
      1,
      6
    );
  }

  sample(view, index, family) {
    const time = view.timestampAt(index);
    const rows = this.columns.get(Math.floor(time / PAGE_MS) * PAGE_MS)?.[0].get(time)?.[family];
    if (!rows) return;
    let ordinal = 0;
    while (index > 0 && view.timestampAt(--index) === time) ordinal++;
    return rows[ordinal];
  }

  release() {
    this.columns.release();
  }
}
