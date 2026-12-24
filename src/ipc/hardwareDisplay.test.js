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

it("isolates an unacknowledged history generation from its replacement", async () => {
  const delivery = createHistoryDelivery();
  const history = { length: 2, valueAt: (i) => i };
  let release;
  const old = delivery.send(
    1,
    history,
    () =>
      new Promise((resolve) => {
        release = resolve;
      })
  );
  const sent = vi.fn().mockResolvedValue(undefined);
  await delivery.send(2, history, sent);
  release();
  await old;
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
      invoke.mock.calls.map(([, { message }]) => message.seq ?? message.panel ?? message.type)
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
    invoke.mockReset().mockImplementation(async (_, { message }) => {
      if (message.type === "history")
        await new Promise((resolve) => {
          release = resolve;
        });
      else accepted.push(message.seq);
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
