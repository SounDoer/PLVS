import { describe, expect, it, vi } from "vitest";
import { FRAME_WIRE_VERSION } from "./frameWire.js";
import { openRemoteDisplayConnection, remoteDisplaySocketUrl } from "./remoteDisplayConnection.js";

/** A frame with an envelope and no sections, as `wire.rs` lays it out. */
function frame(envelope) {
  const json = new TextEncoder().encode(
    JSON.stringify({ wireVersion: FRAME_WIRE_VERSION, ...envelope })
  );
  const buffer = new ArrayBuffer(4 + json.length);
  new DataView(buffer).setUint32(0, json.length, true);
  new Uint8Array(buffer).set(json, 4);
  return buffer;
}

const text = (message) => ({ data: JSON.stringify(message) });

class FakeSocket {
  static last = null;
  constructor(url) {
    this.url = url;
    this.binaryType = "blob";
    this.close = vi.fn();
    FakeSocket.last = this;
  }
}

function open() {
  const connection = openRemoteDisplayConnection("ws://plvs.test/ws", {
    WebSocketImpl: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (FakeSocket)),
  });
  return { connection, socket: FakeSocket.last };
}

describe("remoteDisplaySocketUrl", () => {
  it("uses the page's own host and port", () => {
    expect(remoteDisplaySocketUrl({ protocol: "http:", host: "192.168.1.20:1499" })).toBe(
      "ws://192.168.1.20:1499/ws"
    );
  });

  it("follows the page to a secure socket", () => {
    expect(remoteDisplaySocketUrl({ protocol: "https:", host: "plvs.local" })).toBe(
      "wss://plvs.local/ws"
    );
  });
});

describe("openRemoteDisplayConnection", () => {
  it("asks for binary messages as ArrayBuffers", () => {
    const { socket } = open();
    expect(socket.url).toBe("ws://plvs.test/ws");
    expect(socket.binaryType).toBe("arraybuffer");
  });

  it("settles the snapshot with the first state PLVS sends", async () => {
    const { connection, socket } = open();
    socket.onmessage(text({ type: "snapshot", state: { "plvs:themes": { order: ["a"] } } }));
    socket.onmessage(text({ type: "snapshot", state: { "plvs:themes": { order: ["b"] } } }));
    await expect(connection.snapshot).resolves.toEqual({ "plvs:themes": { order: ["a"] } });
  });

  it("rejects the snapshot when the socket closes first", async () => {
    const { connection, socket } = open();
    socket.onclose({ code: 1006, reason: "" });
    await expect(connection.snapshot).rejects.toThrow(/closed before PLVS sent its state/);
  });

  it("hands each changed key to change subscribers", () => {
    const { connection, socket } = open();
    const onChange = vi.fn();
    connection.subscribeChanges(onChange);
    socket.onmessage(text({ type: "changed", key: "plvs:workspace", value: { a: 1 } }));
    socket.onmessage({ data: "not json" });
    socket.onmessage(text({ type: "unknown" }));
    expect(onChange.mock.calls).toEqual([["plvs:workspace", { a: 1 }]]);
  });

  it("decodes frames in order for current subscribers only", () => {
    const { connection, socket } = open();
    const onFrame = vi.fn();
    socket.onmessage({ data: frame({ seq: 1 }) });
    const unsubscribe = connection.subscribeFrames(onFrame);
    socket.onmessage({ data: frame({ seq: 2 }) });
    socket.onmessage({ data: frame({ seq: 3 }) });
    socket.onmessage({ data: frame({ meterReset: { epoch: 3 } }) });
    unsubscribe();
    socket.onmessage({ data: frame({ seq: 4 }) });
    expect(onFrame.mock.calls.map(([decoded]) => decoded.seq)).toEqual([2, 3]);
  });

  it("reports the close once with its code and reason", () => {
    const { connection, socket } = open();
    const onClose = vi.fn();
    connection.subscribeClose(onClose);
    socket.onclose({ code: 1006, reason: "" });
    socket.onclose({ code: 1006, reason: "" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledWith({ code: 1006, reason: "" });
    expect(connection.isClosed()).toBe(true);
  });

  it("closes the socket and delivers nothing more after the page closes it", () => {
    const { connection, socket } = open();
    const onFrame = vi.fn();
    const onChange = vi.fn();
    connection.subscribeFrames(onFrame);
    connection.subscribeChanges(onChange);
    connection.close();
    connection.close();
    expect(socket.close).toHaveBeenCalledOnce();
    socket.onmessage({ data: frame({ seq: 1 }) });
    socket.onmessage(text({ type: "changed", key: "plvs:workspace", value: {} }));
    expect(onFrame).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });
});
