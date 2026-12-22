import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { followLiveHistory, readLiveHistoryRange } from "./commands.js";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    id = 17;
  },
}));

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

function page(ids, more = false, sequence = 9, generation = 1) {
  const sections = ids.map(() =>
    encode(
      { timestampMs: 10, visualHistTick: { spatialBands: { $bin: 0, dtype: "u8", len: 1 } } },
      [Uint8Array.of(47)]
    )
  );
  return encode(
    {
      generation,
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
  it.each([
    ["an empty page with more data", page([], true)],
    ["a repeated frame", page([3])],
    ["a changed sequence", page([4], false, 10)],
  ])("rejects a continuation with %s", async (_reason, next) => {
    vi.mocked(invoke)
      .mockResolvedValueOnce(page([3], true))
      .mockResolvedValueOnce(next);
    const reader = readLiveHistoryRange(1, 0, 11, new AbortController().signal);
    await reader.next();
    await expect(reader.next()).rejects.toThrow(/history/);
  });
  it("discards a reply after release", async () => {
    const controller = new AbortController();
    vi.mocked(invoke).mockResolvedValueOnce(page([1]));
    const next = readLiveHistoryRange(1, 0, 10, controller.signal).next();
    controller.abort();
    expect((await next).done).toBe(true);
  });
});

it("registers before catch-up, follows by sequence and releases on abort", async () => {
  const received = [];
  const control = new AbortController();
  let updates;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const args = /** @type {Record<string,any>} */ (input);
    if (command === "follow_history") {
      updates = args.updates;
      return;
    }
    if (command === "unfollow_history") return;
    if (args.generation == null) {
      expect(args.wakeup).toBeNull();
      updates.onmessage(4);
      return page([1, 2], false, 2);
    }
    if (args.generation === 1 && args.after === 2) {
      expect(args.wakeup).toBe(17);
      return page([3, 4], false, 4);
    }
    return page([1], false, 1, 2);
  });
  await followLiveHistory({
    signal: control.signal,
    onPage: ({ reset, rows }) => {
      received.push([reset, ...rows.map((r) => r.sequence)]);
      if (received.length === 2) updates.onmessage(1);
      if (received.length === 3) control.abort();
    },
  });
  expect(received).toEqual([
    [true, 1, 2],
    [false, 3, 4],
    [true, 1],
  ]);
  expect(invoke).toHaveBeenLastCalledWith("unfollow_history", { id: 17 });
});

it("reports a trailing gap after Stop even if there is no next recorded row", async () => {
  const control = new AbortController();
  let updates;
  const seen = [];
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const args = /** @type {Record<string,any>} */ (input);
    if (command === "follow_history") {
      updates = args.updates;
      return;
    }
    if (command === "unfollow_history") return;
    if (!args.after) return page([1, 2], false, 2);
    return encode({ generation: 1, sequence: 2, processedSequence: 5, more: false, frames: [] });
  });
  await followLiveHistory({
    signal: control.signal,
    onPage: ({ rows, processedSequence, trailingSkipped }) => {
      seen.push([rows.length, processedSequence, trailingSkipped]);
      if (seen.length === 1) updates.onmessage(5);
      else control.abort();
    },
  });
  expect(seen).toEqual([
    [2, 2, 0],
    [0, 5, 3],
  ]);
});
