import { expect, it, vi } from "vitest";
import { sendDeviceLink } from "./deviceLink.js";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

it("queues replacement rows only after Rust accepts Config, leaving other traffic independent", async () => {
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
