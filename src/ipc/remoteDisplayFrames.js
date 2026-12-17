/**
 * Frame source of the Remote Display page. The desktop forwards the same binary messages its
 * Tauri Channel carries (`frameWire.js`) over a WebSocket at `/ws` on the page's own origin, so
 * the page needs one address and one open port.
 *
 * Milestone 1 connects when Live starts on the page; automatic reconnection and following the
 * desktop transport come later (PLVS-Notebook `projects/2026-12-16-ios-display/design.md`).
 */
import { decodeFrameWire } from "./frameWire.js";

export const REMOTE_DISPLAY_SOCKET_PATH = "/ws";

/**
 * @param {{ protocol: string, host: string }} location
 * @returns {string}
 */
export function remoteDisplaySocketUrl(location) {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}${REMOTE_DISPLAY_SOCKET_PATH}`;
}

/**
 * Opens the frame socket. Frames are decoded and handed on in arrival order; a meter reset
 * message has no meaning on a display and is ignored.
 *
 * @param {string} url
 * @param {{
 *   onFrame: (frame: object) => void,
 *   onClose?: (event: { code: number, reason: string }) => void,
 *   WebSocketImpl?: typeof WebSocket,
 * }} handlers
 * @returns {() => void} closes the socket; no handler runs afterwards
 */
export function connectRemoteDisplayFrames(
  url,
  { onFrame, onClose, WebSocketImpl = globalThis.WebSocket }
) {
  const socket = new WebSocketImpl(url);
  socket.binaryType = "arraybuffer";
  let closed = false;
  socket.onmessage = (event) => {
    if (closed || !(event.data instanceof ArrayBuffer)) return;
    const frame = decodeFrameWire(event.data);
    if (frame && !("meterReset" in frame)) onFrame(frame);
  };
  socket.onclose = (event) => {
    if (closed) return;
    closed = true;
    onClose?.({ code: event.code, reason: event.reason });
  };
  return () => {
    if (closed) return;
    closed = true;
    socket.close();
  };
}
