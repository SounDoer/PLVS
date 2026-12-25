import { afterEach, expect, it, vi } from "vitest";
import { openWebDisplayConnection, webDisplaySocketUrl } from "./webDisplayConnection.js";

afterEach(() => vi.useRealTimers());
it("uses the serving origin", () => {
  expect(webDisplaySocketUrl({ protocol: "https:", host: "host:123" })).toBe("wss://host:123/ws");
  expect(webDisplaySocketUrl({ protocol: "http:", host: "[::1]:8799" })).toBe("ws://[::1]:8799/ws");
});
it("rejoins only the same Workbench, ignores late events and cancels retries", () => {
  vi.useFakeTimers();
  const sockets = [];
  class Socket {
    onmessage;
    constructor() {
      sockets.push(this);
    }
    close = vi.fn();
    hello(session) {
      this.onmessage({ data: JSON.stringify({ type: "hello", session }) });
    }
  }
  const show = vi.fn();
  const connection = openWebDisplayConnection("ws://host/ws", {
    WebSocketImpl: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (Socket)),
    show,
  });
  sockets[0].hello("first");
  sockets[0].onclose();
  vi.advanceTimersByTime(500);
  sockets[0].hello("wrong");
  sockets[1].hello("first");
  expect(sockets[1].close).not.toHaveBeenCalled();
  show.mockClear();
  connection.suspend();
  expect(sockets[1].close).toHaveBeenCalledWith(4003);
  expect(show).toHaveBeenLastCalledWith(null, "Reconnecting to PLVS…");
  vi.advanceTimersByTime(10000);
  expect(sockets).toHaveLength(2);
  connection.resume();
  sockets[2].hello("another");
  expect(show).toHaveBeenLastCalledWith(null, expect.stringContaining("no longer sharing"));
  expect(sockets[2].close).toHaveBeenCalled();
  sockets[2].onclose();
  vi.runAllTimers();
  expect(sockets).toHaveLength(3);
  connection.close();
});

it("presents the invitation as a protocol header, never in a request URL", () => {
  const construct = vi.fn();
  class Socket {
    constructor(...args) {
      construct(...args);
    }
    close() {}
  }
  const token = "a".repeat(32);
  const client = openWebDisplayConnection("ws://host/ws", {
    WebSocketImpl: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (Socket)),
    show: vi.fn(),
    invitation: token,
  });
  expect(construct).toHaveBeenCalledWith("ws://host/ws", ["plvs-view", token]);
  client.close();
});

it("distinguishes a silent socket from a malformed update without sending error text", () => {
  vi.useFakeTimers();
  const sockets = [];
  class Socket {
    constructor() {
      sockets.push(this);
    }
    close = vi.fn();
  }
  const connection = openWebDisplayConnection("ws://host/ws", {
    WebSocketImpl: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (Socket)),
    show: vi.fn(),
  });
  vi.advanceTimersByTime(12000);
  expect(sockets[0].close).toHaveBeenCalledWith(4001);
  sockets[0].onclose();
  vi.advanceTimersByTime(500);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    sockets[1].onmessage({ data: "bad payload" });
    expect(sockets[1].close).toHaveBeenCalledWith(4002);
  } finally {
    log.mockRestore();
    connection.close();
  }
});
