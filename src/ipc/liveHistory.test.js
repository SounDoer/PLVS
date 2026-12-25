import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { HistoryColumns } from "../lib/HistoryColumns.js";
import { followLiveHistory, readLiveHistoryRange, readSpectrumColumns } from "./commands.js";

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

describe("Snapshot Spectrum columns", () => {
  it("reads identical frozen columns once, then keeps independent copies when a view leaves", async () => {
    const call = vi.mocked(invoke).mockClear();
    const samples = Int16Array.of(-1600, -2712);
    call.mockResolvedValueOnce(
      encode(
        {
          values: [{ $bin: 0, dtype: "i16", len: 2 }, null],
        },
        [samples.buffer]
      )
    );
    const views = [undefined, 12, 41].map((id) => {
      const view = new HistoryColumns(
        (token, times) => readSpectrumColumns(token, "pair", times, id),
        true
      );
      view.attach(7);
      return view;
    });
    await Promise.all(
      views.map(
        (view) =>
          new Promise((resolve) => {
            view.subscribe(() => resolve(true));
            view.get(80);
            view.get(40);
          })
      )
    );
    expect(call).toHaveBeenCalledExactlyOnceWith("spectrum_columns", {
      token: 7,
      key: "pair",
      times: [40, 80],
      readerId: 12,
      additionalReaderIds: [41],
    });
    expect(views[0].get(40)).toEqual(samples);
    expect(views[0].get(40).buffer).not.toBe(views[1].get(40).buffer);
    views[0].release();
    expect(views[1].get(40)).toEqual(samples);
    expect(views[2].get(80)).toBeNull();
    for (const view of views.slice(1)) view.release();
  });

  it("only joins reads already authorized for this reader and forgets settled requests", async () => {
    const call = vi.mocked(invoke).mockClear();
    let resolvePage;
    const pending = new Promise((resolve) => {
      resolvePage = resolve;
    });
    call
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(encode({ values: [23] }))
      .mockResolvedValueOnce(encode({ values: [23] }));
    const get = (id) => readSpectrumColumns(4, "a", [80], id);
    const first = get(15);
    await Promise.resolve();
    const joined = get(15);
    expect(await get(16)).toEqual([23]);
    resolvePage(encode({ values: [17] }));
    expect(await Promise.all([first, joined])).toEqual([[17], [17]]);
    expect(await get(15)).toEqual([23]);
    expect(call).toHaveBeenCalledTimes(3);
  });

  it("does not pool Live, different cuts, analysis keys or partial time overlaps", async () => {
    const call = vi.mocked(invoke).mockClear();
    for (let i = 0; i < 6; i++) call.mockResolvedValueOnce(encode({ values: [i] }));
    const read = (token, key, times) => readSpectrumColumns(token, key, times, 8);
    const pages = await Promise.all([
      read(null, "a", [1]),
      read(null, "a", [1]),
      read(7, "a", [1, 2]),
      read(7, "a", [1, 3]),
      read(8, "a", [1, 2]),
      read(7, "b", [1, 2]),
    ]);
    expect(pages).toEqual([[0], [1], [2], [3], [4], [5]]);
  });

  it("retries separately after a shared refusal and does not retain the failed page", async () => {
    const call = vi.mocked(invoke).mockClear();
    call
      .mockRejectedValueOnce("Display detached")
      .mockResolvedValueOnce(encode({ values: [42] }))
      .mockRejectedValueOnce("Display detached")
      .mockResolvedValueOnce(encode({ values: [43] }));
    const get = (id = undefined) => readSpectrumColumns(5, "a", [40], id);
    expect(await Promise.allSettled([get(), get(16)])).toEqual([
      { status: "fulfilled", value: [42] },
      { status: "rejected", reason: "Display detached" },
    ]);
    expect(call.mock.calls.map(([, args]) => args)).toMatchObject([
      { readerId: 16 },
      { readerId: undefined },
      { readerId: 16 },
    ]);
    expect(await get()).toEqual([43]);
  });
});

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
