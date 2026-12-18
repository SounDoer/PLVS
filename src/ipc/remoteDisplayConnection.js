/**
 * The Remote Display page's one connection to PLVS: a WebSocket at `/ws` on the page's own
 * origin, so the page needs one address and one open port.
 *
 * - Binary messages are frames, byte for byte what the desktop's Tauri Channel carries
 *   (`frameWire.js`).
 * - Text messages are JSON. `snapshot` carries the selected Workbench's persisted state, named
 *   like `window.__PLVS_INITIAL_STATE__`; `changed` carries one persisted key's new value.
 *
 * The page renders state and frames; it owns neither. Automatic reconnection and pairing come
 * later (PLVS-Notebook `projects/2026-12-16-ios-display/design.md`).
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
 * @typedef {{
 *   snapshot: Promise<Record<string, any>>,
 *   subscribeFrames: (fn: (frame: object) => void) => () => void,
 *   subscribeArrivals: (fn: (byteLength: number) => void) => () => void,
 *   send: (message: object) => void,
 *   subscribeChanges: (fn: (key: string, value: any) => void) => () => void,
 *   subscribeClose: (fn: (event: { code: number, reason: string }) => void) => () => void,
 *   isClosed: () => boolean,
 *   close: () => void,
 * }} RemoteDisplayConnection
 */

/**
 * Opens the connection. `snapshot` settles with the first `snapshot` message, or rejects when
 * the socket closes before one arrives. Frames reach only current subscribers: a page that is
 * not Live drops them. A meter reset has no meaning on a display and is ignored.
 *
 * @param {string} url
 * @param {{ WebSocketImpl?: typeof WebSocket }} [options]
 * @returns {RemoteDisplayConnection}
 */
export function openRemoteDisplayConnection(url, { WebSocketImpl = globalThis.WebSocket } = {}) {
  const socket = new WebSocketImpl(url);
  socket.binaryType = "arraybuffer";
  const frameListeners = new Set();
  const arrivalListeners = new Set();
  const changeListeners = new Set();
  const closeListeners = new Set();
  let closed = false;
  let resolveSnapshot;
  let rejectSnapshot;
  const snapshot = new Promise((resolve, reject) => {
    resolveSnapshot = resolve;
    rejectSnapshot = reject;
  });
  // A page that never awaits it (tests, a socket that fails at once) must not report an
  // unhandled rejection.
  snapshot.catch(() => {});

  function finish(event) {
    if (closed) return;
    closed = true;
    rejectSnapshot(new Error("Remote Display closed before PLVS sent its state."));
    for (const listener of closeListeners) listener(event);
  }

  socket.onmessage = (event) => {
    if (closed) return;
    if (event.data instanceof ArrayBuffer) {
      for (const listener of arrivalListeners) listener(event.data.byteLength);
      if (frameListeners.size === 0) return;
      const frame = decodeFrameWire(event.data);
      if (!frame || "meterReset" in frame) return;
      for (const listener of frameListeners) listener(frame);
      return;
    }
    if (typeof event.data !== "string") return;
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (_) {
      return;
    }
    if (message?.type === "snapshot" && message.state && typeof message.state === "object") {
      resolveSnapshot(message.state);
    } else if (message?.type === "changed" && typeof message.key === "string") {
      for (const listener of changeListeners) listener(message.key, message.value);
    }
  };
  socket.onclose = (event) => finish({ code: event.code, reason: event.reason });

  const subscribe = (listeners) => (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  return {
    snapshot,
    subscribeFrames: subscribe(frameListeners),
    /** Every binary message as it arrives, Live or not, for the page's statistics. */
    subscribeArrivals: subscribe(arrivalListeners),
    /** Sends a JSON control message; dropped when the socket is not open. */
    send(message) {
      if (closed || socket.readyState !== 1) return;
      socket.send(JSON.stringify(message));
    },
    subscribeChanges: subscribe(changeListeners),
    subscribeClose: subscribe(closeListeners),
    isClosed: () => closed,
    close() {
      if (closed) return;
      finish({ code: 1000, reason: "" });
      socket.close();
    },
  };
}

/** @type {RemoteDisplayConnection | null} */
let current = null;

/** The page's connection, set once by the Remote Display entry before the app loads. */
export function setRemoteDisplayConnection(connection) {
  current = connection;
}

/** @returns {RemoteDisplayConnection | null} */
export function getRemoteDisplayConnection() {
  return current;
}
