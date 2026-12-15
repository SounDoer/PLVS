import { expect, it, vi } from "vitest";
import { createDeviceLinkSender } from "./deviceLink.js";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

it("queues replacement rows only after Rust accepts Config, leaving action replies independent", async () => {
  const sendDeviceLink = createDeviceLinkSender(() => true);
  let accept;
  const pending = new Promise((resolve) => {
    accept = resolve;
  });
  const sent = [];
  invoke.mockImplementation(async (_, { message }) => {
    if (message.type === "config") await pending;
    sent.push(message.type);
  });
  const config = sendDeviceLink({ type: "config", revision: 2 });
  const rows = sendDeviceLink({ type: "panelRows", backfill: true });
  await sendDeviceLink({ type: "actionResult" });
  expect(sent).toEqual(["actionResult"]);
  accept();
  await Promise.all([config, rows]);
  expect(sent).toEqual(["actionResult", "config", "panelRows"]);
});

it("keeps palette updates in order when consecutive Configs overlap", async () => {
  const send = createDeviceLinkSender(() => true);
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
  const send = createDeviceLinkSender(() => true);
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
  const send = createDeviceLinkSender(() => active);
  invoke.mockReset().mockImplementation(async () => {
    active = false;
  });
  await Promise.all([send({ type: "config" }), send({ type: "panelRows" })]);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("keeps Snapshot cursors and Stats behind Config and before the replacement backfill", async () => {
  const send = createDeviceLinkSender(() => true);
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
    const send = createDeviceLinkSender(() => true);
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
    const send = createDeviceLinkSender(() => true);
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
  const send = createDeviceLinkSender(() => true);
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
