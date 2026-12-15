import { expect, it, vi } from "vitest";
import { createDeviceLinkSender } from "./deviceLink.js";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

it("queues replacement rows only after Rust accepts Config, leaving other traffic independent", async () => {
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
  await sendDeviceLink({ type: "measure" });
  expect(sent).toEqual(["measure"]);
  accept();
  await Promise.all([config, rows]);
  expect(sent).toEqual(["measure", "config", "panelRows"]);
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
