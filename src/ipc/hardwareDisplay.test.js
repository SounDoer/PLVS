import { expect, it, vi } from "vitest";
import {
  cachedDisplayFirmware,
  cancelBackgroundFirmware,
  checkDisplayFirmware,
  createHardwareDisplaySender,
  firmwareInstallBusy,
  installDisplayFirmware,
  onDisplayFirmwareProgress,
  stageDisplayFirmware,
} from "./hardwareDisplay.js";
import { createHistoryDelivery } from "../hardwareDisplay/protocol/content.js";

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

it("keeps cache, check and stage separate from an explicit installation on the approved connection", async () => {
  const connection = { displayId: "fixture-seven", connectionId: 4294967295 };
  const target = { ...connection, id: "signed-package-digest" };
  const offer = { status: "available", id: target.id, ready: false };
  invoke.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(offer);
  await expect(cachedDisplayFirmware(connection)).resolves.toBeNull();
  await expect(checkDisplayFirmware({ ...connection, automatic: false })).resolves.toEqual(offer);
  await stageDisplayFirmware({ ...target, automatic: true });
  await cancelBackgroundFirmware(false);
  await cancelBackgroundFirmware(true);
  invoke.mockResolvedValueOnce(true);
  await expect(firmwareInstallBusy()).resolves.toBe(true);
  expect(invoke.mock.calls).toEqual([
    ["hardware_display_firmware_cached", connection],
    ["hardware_display_firmware_check", { ...connection, automatic: false }],
    ["hardware_display_firmware_stage", { ...target, automatic: true }],
    ["hardware_display_firmware_cancel_background", { clearCache: false }],
    ["hardware_display_firmware_cancel_background", { clearCache: true }],
    ["hardware_display_firmware_busy"],
  ]);

  invoke.mockReset().mockRejectedValueOnce(new Error("Connection changed"));
  await expect(installDisplayFirmware(target)).rejects.toThrow("Connection changed");
  expect(invoke).toHaveBeenCalledExactlyOnceWith("hardware_display_firmware_install", target);
  const failure = { stage: "cache", message: "Saved firmware unavailable" };
  invoke.mockRejectedValueOnce(failure);
  await expect(installDisplayFirmware(target)).rejects.toEqual(failure);
});

it("preserves the package and connection on native progress events and returns the listener cleanup", async () => {
  const stop = vi.fn();
  const receive = vi.fn();
  listen.mockReset().mockResolvedValueOnce(stop);
  const unlisten = await onDisplayFirmwareProgress(receive);
  expect(listen).toHaveBeenCalledExactlyOnceWith(
    "hardware-display-firmware-progress",
    expect.any(Function)
  );
  const event = listen.mock.calls[0][1];
  const payload = { connectionId: 42, id: "approved", phase: "reboot", progress: 100 };
  event({ payload, id: 98, event: "hardware-display-firmware-progress" });
  expect(receive).toHaveBeenCalledExactlyOnceWith(payload);
  unlisten();
  expect(stop).toHaveBeenCalledTimes(1);
});

it("queues replacement rows only after Rust accepts Config, leaving action replies independent", async () => {
  const sendHardwareDisplay = createHardwareDisplaySender(41, () => true);
  let accept;
  const pending = new Promise((resolve) => {
    accept = resolve;
  });
  const sent = [];
  invoke.mockImplementation(async (_, { message }) => {
    if (message.type === "config") await pending;
    sent.push(message.type);
  });
  const config = sendHardwareDisplay({ type: "config", revision: 2 });
  const rows = sendHardwareDisplay({ type: "panelRows", backfill: true });
  await sendHardwareDisplay({ type: "actionResult" });
  expect(sent).toEqual(["actionResult"]);
  accept();
  await Promise.all([config, rows]);
  expect(sent).toEqual(["actionResult", "config", "panelRows"]);
});

it("submits all three waiting histories together without another per-panel round trip", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  let release;
  invoke
    .mockReset()
    .mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    )
    .mockResolvedValue(undefined);
  const first = send({ type: "panelRows", generation: 1, panel: 2, seq: 0 });
  await Promise.resolve();
  const rows = [
    { type: "panelRows", generation: 1, panel: 2, seq: 1 },
    { type: "panelRows", generation: 1, panel: 3, seq: 4 },
    { type: "history", generation: 1, start: 10 },
  ];
  const rest = rows.map(send);
  expect(invoke).toHaveBeenCalledTimes(1);
  release();
  await Promise.all([first, ...rest]);
  expect(invoke.mock.calls.slice(1)).toEqual([
    [
      "hardware_display_send",
      {
        connectionId: 41,
        message: rows[0],
        following: rows.slice(1),
      },
    ],
  ]);
});

function wave(end, bytes, overrides = {}) {
  return {
    type: "panelRows",
    generation: 1,
    panel: 3,
    epoch: 2,
    rowBytes: 2,
    seqs: Array.from({ length: bytes.length / 2 }, (_, i) => end + 1 + i - bytes.length / 2),
    times: [],
    rows: bytes,
    palette: null,
    backfill: false,
    ...overrides,
  };
}

it("keeps the settled prefix and room for the next column during a burst of Waveform revisions", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  invoke.mockReset().mockReturnValueOnce(blocked).mockResolvedValue(undefined);
  const first = wave(482, [1, 2]);
  const pending = send(first);
  await Promise.resolve();
  const original = wave(484, [3, 4, 5, 6, 7, 8]);
  const history = { type: "history", generation: 1, start: 21 };
  const waiting = [send(original), send(history)];
  for (const peak of [10, 11]) waiting.push(send(wave(484, [5, 6, 7, peak])));
  expect(send.hasRowCapacity(3)).toBe(true);
  const next = wave(485, [8, 12, 13, 14]);
  waiting.push(send(next));
  release();
  await Promise.all([pending, ...waiting]);
  expect(
    invoke.mock.calls.map(([, { message, following = [] }]) => [message, ...following])
  ).toEqual([[first], [wave(485, [3, 4, 5, 6, 8, 12, 13, 14]), history]]);
  expect(original.rows).toEqual([3, 4, 5, 6, 7, 8]);
});

it.each([
  { epoch: 3 },
  { backfill: true },
  { times: [12, 13] },
  { palette: [5] },
  { seqs: [481, 484] },
  { seqs: [483, 485] },
  { rowBytes: 4, seqs: [484] },
])("keeps incompatible or historical revisions separate for %j", async (change) => {
  const send = createHardwareDisplaySender(41, () => true);
  invoke.mockReset().mockResolvedValue(undefined);
  const messages = [
    wave(484, [1, 2, 3, 4]),
    wave(484, [5, 6, 7, 8], change),
    wave(484, [9, 10, 11, 12]),
  ];
  await Promise.all(messages.map(send));
  expect(invoke.mock.calls[0][1]).toEqual({
    connectionId: 41,
    message: messages[0],
    following: messages.slice(1),
  });
});

it("bounds a pending Waveform and propagates failure to every revision without consuming extra slots", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  invoke.mockReset().mockRejectedValueOnce(Error("busy")).mockResolvedValue(undefined);
  const rows = Array.from({ length: 32 }, (_, i) => wave(i + 1, [i, 0, i + 1, 1]));
  const results = await Promise.allSettled(rows.map(send));
  expect(results.every((result) => result.status === "rejected")).toBe(true);
  expect(invoke).toHaveBeenCalledTimes(1);
  const { message, following } = invoke.mock.calls[0][1];
  expect(message.seqs).toEqual(Array.from({ length: 32 }, (_, i) => i));
  expect(message.rows).toEqual([...Array.from({ length: 31 }, (_, i) => [i, 0]).flat(), 31, 1]);
  expect(following).toEqual([rows.at(-1)]);
  expect(send.hasRowCapacity(3)).toBe(true);
  await send(wave(32, [4, 5], { epoch: 3 }));
  expect(invoke.mock.calls[1][1].message.epoch).toBe(3);
});

it("shares a pending Stats submission across history and retries it in order after rejection", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  const viewport = {
    type: "panelData",
    panel: 2,
    generation: 1,
    data: { statsViewport: [1, 0, 2, 0, 1000], statsTouch: 0 },
  };
  invoke.mockReset().mockRejectedValueOnce(Error("busy")).mockResolvedValue(undefined);
  const original = send(viewport);
  const row = send(wave(484, [1, 2]));
  const retry = send({ ...viewport });
  expect((await Promise.allSettled([original, row, retry])).map((r) => r.status)).toEqual([
    "rejected",
    "fulfilled",
    "rejected",
  ]);
  const config = { type: "state", generation: 1 };
  await Promise.all([send(viewport), send(config)]);
  expect(invoke.mock.calls.map(([, args]) => args.message)).toEqual([
    viewport,
    wave(484, [1, 2]),
    viewport,
    config,
  ]);
});

it("keeps Live rows moving during a repeated Stats viewport but fences touch and layout changes", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  const viewport = {
    type: "panelData",
    panel: 2,
    generation: 1,
    data: { statsViewport: [1, 0, 2, 0, 1000], statsTouch: 0 },
  };
  const touched = { ...viewport, data: { ...viewport.data, statsTouch: 1 } };
  const row = wave(484, [1, 2]);
  const config = { type: "config", generation: 2 };
  invoke.mockReset().mockResolvedValue(undefined);
  await send(viewport);
  let reject;
  invoke.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    })
  );
  const repeated = [send(viewport), send(viewport)];
  const live = send(row);
  const changed = send(touched);
  const layout = send(config);
  await vi.waitFor(() =>
    expect(invoke.mock.calls.map(([, args]) => args.message)).toEqual([viewport, viewport, row])
  );
  reject(Error("busy"));
  expect((await Promise.allSettled(repeated)).map((r) => r.status)).toEqual([
    "rejected",
    "rejected",
  ]);
  await Promise.all([live, changed, layout]);
  expect(invoke.mock.calls.map(([, args]) => args.message)).toEqual([
    viewport,
    viewport,
    row,
    touched,
    config,
  ]);
});

it.each(["config", "state"])(
  "holds a new %s behind all in-flight Stats refreshes",
  async (type) => {
    const send = createHardwareDisplaySender(41, () => true);
    const panels = [1, 2].map((panel) => ({
      type: "panelData",
      generation: 1,
      panel,
      data: { statsViewport: [1, 0, 2, 0, 1000], statsTouch: 0 },
    }));
    invoke.mockReset().mockResolvedValue(undefined);
    await Promise.all(panels.map(send));
    let release;
    invoke.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    );
    const [slow, quick] = panels.map(send);
    const layout = send({ type, generation: 1 });
    const next = send(panels[0]);
    const row = send(wave(485, [1, 2]));
    await quick;
    expect(invoke).toHaveBeenCalledTimes(4);
    release();
    await Promise.all([slow, layout, next, row]);
    expect(invoke.mock.calls.slice(4).map(([, args]) => args.message.type)).toEqual([
      type,
      "panelData",
      "panelRows",
    ]);
  }
);

it("seals history at the batch limit, generation and State without reordering rows", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  invoke.mockReset().mockResolvedValue(undefined);
  const panel = (seq, generation) => ({ type: "panelRows", generation, panel: seq, seq });
  const rows = Array.from({ length: 9 }, (_, i) => panel(i, 1));
  const changed = panel(9, 2);
  const state = { type: "state", generation: 2 };
  const next = panel(10, 2);
  await Promise.all([...rows, changed, state, next].map(send));
  expect(
    invoke.mock.calls.map(([, { message, following = [] }]) => [message, ...following])
  ).toEqual([rows.slice(0, 8), [rows[8]], [changed], [state], [next]]);
});

it("releases every rejected panel and retries the unacknowledged Loudness prefix", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  const delivery = createHistoryDelivery();
  const history = { length: 2, valueAt: (i) => i };
  invoke.mockReset().mockRejectedValueOnce(Error("busy")).mockResolvedValue(undefined);
  const rows = [1, 2, 1, 2, 1, 2].map((panel) => send({ type: "panelRows", panel, generation: 1 }));
  const pending = delivery.send(1, history, send);
  expect([1, 2].map(send.hasRowCapacity)).toEqual([false, false]);
  const results = await Promise.allSettled(rows);
  await pending;
  expect(results.map((r) => r.status)).toEqual(Array(6).fill("rejected"));
  expect([1, 2].map(send.hasRowCapacity)).toEqual([true, true]);
  history.length = 3;
  await delivery.send(1, history, send);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke.mock.calls[0][1].following.at(-1)).toMatchObject({ type: "history", start: 0 });
  expect(invoke.mock.calls[1][1].message).toMatchObject({
    type: "history",
    start: 0,
    momentary: [0, 1, 2],
  });
});

it("keeps palette updates in order when consecutive Configs overlap", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  let accept;
  const pending = new Promise((resolve) => {
    accept = resolve;
  });
  const sent = [];
  invoke.mockImplementation(async (_, { message }) => {
    if (message.revision === 1) await pending;
    sent.push(message.revision ?? message.palette);
  });
  const done = Promise.all([
    send({ type: "config", revision: 1 }),
    send({ type: "panelRows", palette: "old" }),
    send({ type: "config", revision: 2 }),
    send({ type: "panelRows", palette: "new" }),
  ]);
  await Promise.resolve();
  expect(sent).toEqual([]);
  accept();
  await done;
  expect(sent).toEqual([1, "old", 2, "new"]);
});

it("recovers on the next row after both Config attempts reject", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  invoke
    .mockReset()
    .mockRejectedValueOnce(Error("busy"))
    .mockRejectedValueOnce(Error("busy"))
    .mockResolvedValue(undefined);
  const config = send({ type: "config" });
  const rows = send({ type: "panelRows" });
  await expect(config).rejects.toThrow("busy");
  await rows;
  expect(invoke.mock.calls.map(([, { message }]) => message.type)).toEqual([
    "config",
    "config",
    "config",
    "panelRows",
  ]);
});

it("abandons pending rows when their connection ends", async () => {
  let active = true;
  const send = createHardwareDisplaySender(41, () => active);
  invoke.mockReset().mockImplementation(async () => {
    active = false;
  });
  await Promise.all([send({ type: "config" }), send({ type: "panelRows" })]);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("keeps Snapshot cursors and Stats behind Config and before the replacement backfill", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  const sent = [];
  invoke.mockReset().mockImplementation(async (_, { message }) => {
    if (message.type === "config") await Promise.resolve();
    sent.push(message.type);
  });
  await Promise.all([
    send({ type: "config", revision: 7 }),
    send({ type: "state", selectionPositions: [7, 0.5] }),
    send({ type: "panelData", data: { statsViewport: [7, 0, 2, 0, 1] } }),
    send({ type: "panelRows", backfill: true }),
  ]);
  expect(sent).toEqual(["config", "state", "panelData", "panelRows"]);
});

it.each(["config", "state"])(
  "replays a failed %s before sending dependent history",
  async (type) => {
    const send = createHardwareDisplaySender(41, () => true);
    invoke
      .mockReset()
      .mockRejectedValueOnce(Error("busy"))
      .mockRejectedValueOnce(Error("busy"))
      .mockResolvedValue(undefined);
    const layout = send({ type });
    const history = send({ type: "history", start: 0 });
    await expect(layout).rejects.toThrow("busy");
    await history;
    expect(invoke.mock.calls.map(([, { message }]) => message.type)).toEqual([
      type,
      type,
      type,
      "history",
    ]);
  }
);

it.each(["config", "state"])(
  "recovers a still display after repeated %s failures",
  async (type) => {
    const send = createHardwareDisplaySender(41, () => true);
    invoke
      .mockReset()
      .mockRejectedValueOnce(Error("busy"))
      .mockRejectedValueOnce(Error("busy"))
      .mockResolvedValue(undefined);
    await expect(send({ type })).rejects.toThrow("busy");
    await send({ type: "actionResult" });
    await Promise.all([send({ type: "measure" }), send({ type: "panelData" })]);
    expect(invoke.mock.calls.map(([, { message }]) => message.type)).toEqual([
      type,
      type,
      "actionResult",
      type,
      "measure",
      "panelData",
    ]);
  }
);

it("delivers the polar reset after a failed State before incremental samples", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  invoke
    .mockReset()
    .mockRejectedValueOnce(Error("busy"))
    .mockRejectedValueOnce(Error("busy"))
    .mockResolvedValue(undefined);
  const state = send({ type: "state" });
  const reset = send({ type: "panelData", polarEpoch: 3, data: { reset: true } });
  const next = send({ type: "panelData", polarEpoch: 3, data: { reset: false } });
  await expect(state).rejects.toThrow("busy");
  await Promise.all([reset, next]);
  expect(invoke.mock.calls.map(([, { message }]) => message.data?.reset ?? message.type)).toEqual([
    "state",
    "state",
    "state",
    true,
    false,
  ]);
});

it("retains the connection identity through IPC and retries a failed history prefix before its suffix", async () => {
  const deliver = createHistoryDelivery();
  const sender = createHardwareDisplaySender(41, () => true);
  const history = { length: 2, valueAt: (i) => i };
  let reject;
  const blocked = new Promise((_, fail) => {
    reject = fail;
  });
  invoke.mockReset().mockReturnValueOnce(blocked).mockResolvedValue(undefined);
  const prefix = deliver.send(1, history, sender);
  history.length = 4;
  await deliver.send(1, history, sender);
  reject(Error("busy"));
  await prefix;
  await deliver.send(1, history, sender);
  await deliver.send(1, history, sender);
  expect(
    invoke.mock.calls.map(([, { connectionId, message }]) => [
      connectionId,
      message.start,
      message.momentary,
    ])
  ).toEqual([
    [41, 0, [0, 1]],
    [41, 0, [0, 1, 2, 3]],
  ]);
});

function retainedRows(length, first = 0) {
  return {
    length,
    retainedStartSequence: first,
    timestampAt: (i) => (first + i + 1) * 100,
    valueAt: (i, key) => (key === "m" ? first + i : -21),
  };
}

it("resumes a long reconnect at the last accepted row across rollover and retry", async () => {
  const history = retainedRows(144000);
  const delivery = createHistoryDelivery();
  const accepted = [];
  let rejected;
  await delivery.send(1, history, async (message) => {
    if (accepted.length) {
      rejected = message.start;
      throw Error("busy");
    }
    accepted.push(message);
  });
  expect(rejected).toBe(accepted[0].momentary.length);
  const rolled = retainedRows(history.length, 7);
  await delivery.send(1, rolled, async (message) => accepted.push(message));
  let next = 0;
  for (const message of accepted) {
    const size = message.momentary.length;
    expect(size).toBeLessThanOrEqual(4800);
    expect(message.start).toBe(next);
    expect(message.momentary[0]).toBe(next);
    next += size;
    expect(message.times.at(-1)).toBe(next * 100);
    expect(message.momentary.at(-1)).toBe(next - 1);
  }
  expect(next).toBe(144007);
});

it("stops reading the old screen's history when the connection closes during backfill", async () => {
  let active = true;
  const delivery = createHistoryDelivery(() => active);
  const history = retainedRows(12000);
  const sent = [];
  await delivery.send(1, history, async (message) => {
    sent.push(message);
    active = false;
  });
  expect(sent).toHaveLength(1);
  expect(sent[0].times.length).toBeLessThan(history.length);
});

it("continues a stalled backfill from the latest frozen view without leaking a newer Live tail", async () => {
  const live = retainedRows(12000);
  const frozen = retainedRows(6000);
  const delivery = createHistoryDelivery();
  const rows = [];
  const send = async (message) => {
    rows.push(...message.momentary);
    if (message.start === 0) await delivery.send(1, frozen, send);
  };
  await delivery.send(1, live, send);
  expect(rows.length).toBe(frozen.length);
  expect(rows.at(-1)).toBe(5999);
  await delivery.send(1, live, send);
  expect(rows.length).toBe(live.length);
  expect(rows.at(-1)).toBe(11999);
});

it("isolates an unacknowledged history generation from its replacement", async () => {
  const delivery = createHistoryDelivery();
  const history = { length: 2, valueAt: (i) => i };
  const oldMessages = [];
  let release;
  const old = delivery.send(
    1,
    retainedRows(12000),
    (message) =>
      new Promise((resolve) => {
        oldMessages.push(message);
        release = resolve;
      })
  );
  const sent = vi.fn().mockResolvedValue(undefined);
  await delivery.send(2, history, sent);
  release();
  await old;
  expect(oldMessages).toHaveLength(1);
  expect(oldMessages[0].times.length).toBeLessThan(12000);
  history.length++;
  await delivery.send(2, history, sent);
  expect(sent.mock.calls.map(([m]) => [m.generation, m.start])).toEqual([
    [2, 0],
    [2, 2],
  ]);
});

it("drains the newest history requested during an acknowledgement even if capture stalls", async () => {
  const delivery = createHistoryDelivery();
  let release;
  const sent = vi
    .fn()
    .mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    )
    .mockResolvedValue(undefined);
  const history = { length: 2, valueAt: (i) => i };
  const first = delivery.send(1, history, sent);
  await delivery.send(1, { ...history, length: 3 }, sent);
  await delivery.send(1, { ...history, length: 5 }, sent);
  release();
  await first;
  expect(sent.mock.calls.map(([m]) => [m.start, m.momentary])).toEqual([
    [0, [0, 1]],
    [2, [2, 3, 4]],
  ]);
});

it.each([{ type: "panelRows" }, { type: "panelData", polarEpoch: 2 }])(
  "bounds $type backlog and allows the replacement through",
  async (frame) => {
    const send = createHardwareDisplaySender(41, () => true);
    let release;
    invoke
      .mockReset()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        })
      )
      .mockResolvedValue(undefined);
    const layout = send({ type: "config" });
    const pending = Promise.allSettled(
      Array.from({ length: 100 }, (_, seq) => send({ ...frame, panel: 1, seq }))
    );
    const other = send({ ...frame, panel: 2 });
    release();
    await layout;
    const results = await pending;
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(96);
    await other;
    await send({ ...frame, panel: 1, seq: 100 });
    expect(
      invoke.mock.calls
        .flatMap(([, { message, following = [] }]) => [message, ...following])
        .map((message) => message.seq ?? message.panel ?? message.type)
    ).toEqual(["config", 0, 1, 2, 3, 2, 100]);
  }
);

it("does not send a late action result through a retired connection", async () => {
  let active = true;
  const send = createHardwareDisplaySender(41, () => active);
  invoke.mockReset();
  active = false;
  await send({ type: "actionResult", request: 12 });
  expect(invoke).not.toHaveBeenCalled();
});

it.each([{ type: "panelRows" }, { type: "panelData", polarEpoch: 5 }])(
  "makes progress on $type behind successive slow History acknowledgements",
  async (frame) => {
    const send = createHardwareDisplaySender(41, () => true);
    const accepted = [];
    let release;
    invoke.mockReset().mockImplementation(async (_, { message, following = [] }) => {
      if (message.type === "history")
        await new Promise((resolve) => {
          release = resolve;
        });
      else accepted.push(...[message, ...following].map((m) => m.seq));
    });
    for (let cycle = 0; cycle < 8; cycle++) {
      const history = send({ type: "history" });
      await Promise.resolve();
      const pending = [];
      for (let tick = 0; tick < 8; tick++) {
        if (!send.hasRowCapacity(1)) continue;
        for (const part of [0, 1])
          pending.push(send({ ...frame, panel: 1, seq: cycle * 100 + tick * 2 + part }));
      }
      expect(pending).toHaveLength(4);
      expect(send.hasRowCapacity(1)).toBe(false);
      release();
      await Promise.all([history, ...pending]);
      expect(accepted.slice(-4)).toEqual([0, 1, 2, 3].map((i) => cycle * 100 + i));
      expect(send.hasRowCapacity(1)).toBe(true);
    }
  }
);

it("bounds live traffic behind History without merging scenes, holds or different slots", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  let release;
  invoke
    .mockReset()
    .mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    )
    .mockResolvedValue(undefined);
  const work = [send({ type: "history" }), send({ type: "config" }), send({ type: "state" })];
  const scene = { type: "panelData", panel: 1, curves: { ring: [] } };
  const hold = { type: "panelData", panel: 2, curves: { holdA: [] } };
  work.push(send(scene), send(hold));
  const frames = (n) => [
    { type: "measure", n },
    ...[1, 2].map((panel) => ({ type: "panelData", panel, n })),
  ];
  for (let n = 0; n < 1000; n++) for (const frame of frames(n)) work.push(send(frame));
  release();
  await Promise.all(work);
  expect(invoke.mock.calls.map(([, args]) => args.message)).toEqual([
    { type: "history" },
    { type: "config" },
    { type: "state" },
    scene,
    hold,
    ...frames(999),
  ]);
});

it("collapses a scrub behind History without losing the image or crossing a row", async () => {
  const send = createHardwareDisplaySender(41, () => true);
  let release;
  invoke
    .mockReset()
    .mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    )
    .mockResolvedValue(undefined);
  const work = [send({ type: "history" })];
  for (let n = 0; n < 100; n++) {
    const header = { nameImageId: 1, ...(n === 0 && { nameImage: [123] }) };
    work.push(
      send({ type: "state", generation: 1, header, n }),
      send({ type: "measure", n }),
      send({ type: "panelData", panel: 2, data: { statsViewport: [1, n] }, n })
    );
  }
  work.push(
    send({ type: "panelRows", panel: 1 }),
    send({ type: "state", generation: 1, n: 100 }),
    send({ type: "state", generation: 2, n: 101 })
  );
  release();
  await Promise.all(work);
  const sent = invoke.mock.calls.map(([, args]) => args.message);
  expect(sent.map((m) => m.n ?? m.type)).toEqual(["history", 99, 99, 99, "panelRows", 100, 101]);
  expect(sent[1].header.nameImage).toEqual([123]);
});
