import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { readLiveHistoryRange } from "./commands.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function encode(data, sections = []) {
  const json = new TextEncoder().encode(JSON.stringify({ wireVersion: 2, ...data }));
  const offset = Math.ceil((4 + json.length) / 8) * 8;
  const buf = new ArrayBuffer(offset + sections.reduce((n, v) => n + v.byteLength, 0));
  new DataView(buf).setUint32(0, json.length, true);
  new Uint8Array(buf, 4).set(json);
  let pos = offset;
  for (const bytes of sections) {
    new Uint8Array(buf, pos).set(new Uint8Array(bytes));
    pos += bytes.byteLength;
  }
  return buf;
}

function page(ids, more = false, sequence = 9) {
  const sections = ids.map(() =>
    encode(
      { timestampMs: 10, visualHistTick: { spatialBands: { $bin: 0, dtype: "u8", len: 1 } } },
      [Uint8Array.of(47)]
    )
  );
  return encode(
    {
      sequence,
      more,
      frames: ids.map((id, i) => ({
        sequence: id,
        bytes: { $bin: i, dtype: "u8", len: sections[i].byteLength },
      })),
    },
    sections
  );
}

describe("Live history range", () => {
  it("keeps equal timestamps and exposes skipped observations across pages", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce(page([2, 3], true))
      .mockResolvedValueOnce(page([6]));
    const rows = [];
    for await (const { rows: part } of readLiveHistoryRange(
      8,
      10,
      10,
      new AbortController().signal
    ))
      rows.push(...part);
    expect(
      rows.map((r) => [r.sequence, r.skipped, r.frame.visualHistTick.spatialBands[0]])
    ).toEqual([
      [2, 0, 47],
      [3, 0, 47],
      [6, 2, 47],
    ]);
    expect(invoke).toHaveBeenLastCalledWith("live_history_range", {
      token: 8,
      start: 10,
      end: 10,
      after: 3,
    });
  });
  it.each([page([], true), page([3]), page([4], false, 10)])(
    "rejects a stale or non-advancing continuation",
    async (next) => {
      vi.mocked(invoke)
        .mockResolvedValueOnce(page([3], true))
        .mockResolvedValueOnce(next);
      const reader = readLiveHistoryRange(1, 0, 11, new AbortController().signal);
      await reader.next();
      await expect(reader.next()).rejects.toThrow(/history/);
    }
  );
  it("discards a reply after release", async () => {
    const controller = new AbortController();
    vi.mocked(invoke).mockResolvedValueOnce(page([1]));
    const next = readLiveHistoryRange(1, 0, 10, controller.signal).next();
    controller.abort();
    expect((await next).done).toBe(true);
  });
});
