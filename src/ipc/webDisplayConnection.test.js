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
  expect(show).toHaveBeenLastCalledWith(null, "connecting");
  vi.advanceTimersByTime(10000);
  expect(sockets).toHaveLength(2);
  connection.resume();
  sockets[2].hello("another");
  expect(show).toHaveBeenLastCalledWith(null, "ended");
  expect(sockets[2].close).toHaveBeenCalled();
  sockets[2].onclose();
  vi.runAllTimers();
  expect(sockets).toHaveLength(3);
  connection.close();
});

it("waits when full, cancels a duplicate retry and retires a stopped invitation", () => {
  vi.useFakeTimers();
  const sockets = [];
  class Socket {
    constructor() {
      sockets.push(this);
    }
    close = vi.fn();
  }
  const show = vi.fn();
  const client = openWebDisplayConnection("ws://host/ws", {
    WebSocketImpl: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (Socket)),
    show,
  });
  sockets[0].onclose({ code: 4005 });
  expect(show).toHaveBeenLastCalledWith(null, "full");
  vi.advanceTimersByTime(500);
  sockets[1].onclose({ code: 4005 });
  client.retry();
  vi.advanceTimersByTime(1000);
  expect(sockets).toHaveLength(3);
  sockets[2].onclose({ code: 1006 });
  vi.advanceTimersByTime(500);
  expect(sockets).toHaveLength(4);
  expect(show).toHaveBeenLastCalledWith(null, "unavailable");
  client.retry();
  expect(sockets[3].close).toHaveBeenCalledTimes(1);
  sockets[3].onclose({ code: 4004 });
  expect(show).toHaveBeenLastCalledWith(null, "connecting");
  client.retry();
  expect(sockets).toHaveLength(5);
  sockets[4].onclose({ code: 4004 });
  expect(show).toHaveBeenLastCalledWith(null, "ended");
  client.retry();
  vi.runAllTimers();
  expect(sockets).toHaveLength(5);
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

it("reports only on an opted-in socket and never carries reports into a rejoin", () => {
  vi.useFakeTimers();
  const sockets = [];
  class Socket {
    constructor() {
      sockets.push(this);
    }
    readyState = 1;
    bufferedAmount = 0;
    send = vi.fn();
    close = vi.fn();
  }
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("requestAnimationFrame", (fn) => setTimeout(() => fn(performance.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  const token = "c".repeat(32);
  const client = openWebDisplayConnection("ws://host/ws", {
    WebSocketImpl: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (Socket)),
    invitation: token,
    show: vi.fn(),
  });
  const hello = (socket, pageStats) =>
    socket.onmessage({ data: JSON.stringify({ type: "hello", session: "abc", pageStats }) });
  try {
    hello(sockets[0], undefined);
    vi.advanceTimersByTime(5000);
    expect(sockets[0].send).not.toHaveBeenCalled();
    sockets[0].onclose();
    vi.advanceTimersByTime(500);
    hello(sockets[1], true);
    vi.advanceTimersByTime(5000);
    expect(sockets[1].send).toHaveBeenCalledTimes(1);
    const report = sockets[1].send.mock.calls[0][0];
    expect(report).not.toContain(token);
    expect(JSON.parse(report)).toMatchObject({
      type: "stats",
      windowMs: 5000,
      frames: 0,
      updates: 0,
    });
    sockets[1].bufferedAmount = 1;
    vi.advanceTimersByTime(5000);
    expect(sockets[1].send).toHaveBeenCalledTimes(1);
    client.suspend();
    client.resume();
    hello(sockets[2], false);
    vi.advanceTimersByTime(5000);
    expect(sockets[2].send).not.toHaveBeenCalled();
    expect(sockets[1].send).toHaveBeenCalledTimes(1);
  } finally {
    client.close();
    vi.unstubAllGlobals();
  }
});
