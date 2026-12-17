import { describe, expect, it, vi } from "vitest";
import { FRAME_WIRE_VERSION } from "./frameWire.js";
import { connectRemoteDisplayFrames, remoteDisplaySocketUrl } from "./remoteDisplayFrames.js";

/** A message with an envelope and no sections, as `wire.rs` lays it out. */
function message(envelope) {
  const json = new TextEncoder().encode(
    JSON.stringify({ wireVersion: FRAME_WIRE_VERSION, ...envelope })
  );
  const buffer = new ArrayBuffer(4 + json.length);
  new DataView(buffer).setUint32(0, json.length, true);
  new Uint8Array(buffer).set(json, 4);
  return buffer;
}

class FakeSocket {
  static last = null;
  constructor(url) {
    this.url = url;
    this.binaryType = "blob";
    this.close = vi.fn();
    FakeSocket.last = this;
  }
}

function open(handlers = {}) {
  const onFrame = vi.fn();
  const onClose = vi.fn();
  const close = connectRemoteDisplayFrames("ws://plvs.test/ws", {
    onFrame,
    onClose,
    WebSocketImpl: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (FakeSocket)),
    ...handlers,
  });
  return { socket: FakeSocket.last, onFrame, onClose, close };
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

describe("connectRemoteDisplayFrames", () => {
  it("asks for binary messages as ArrayBuffers", () => {
    const { socket } = open();
    expect(socket.url).toBe("ws://plvs.test/ws");
    expect(socket.binaryType).toBe("arraybuffer");
  });

  it("decodes each binary message and hands the frame on in order", () => {
    const { socket, onFrame } = open();
    socket.onmessage({ data: message({ seq: 1 }) });
    socket.onmessage({ data: message({ seq: 2 }) });
    expect(onFrame.mock.calls.map(([frame]) => frame.seq)).toEqual([1, 2]);
  });

  it("ignores text messages and meter resets", () => {
    const { socket, onFrame } = open();
    socket.onmessage({ data: "hello" });
    socket.onmessage({ data: message({ meterReset: { epoch: 3 } }) });
    expect(onFrame).not.toHaveBeenCalled();
  });

  it("reports the close once with its code and reason", () => {
    const { socket, onClose } = open();
    socket.onclose({ code: 1006, reason: "" });
    socket.onclose({ code: 1006, reason: "" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledWith({ code: 1006, reason: "" });
  });

  it("closes the socket and stays quiet after the caller closes it", () => {
    const { socket, onFrame, onClose, close } = open();
    close();
    close();
    expect(socket.close).toHaveBeenCalledOnce();
    socket.onmessage({ data: message({ seq: 1 }) });
    socket.onclose({ code: 1000, reason: "" });
    expect(onFrame).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
