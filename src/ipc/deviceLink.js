/**
 * Experimental hardware display link (`src-tauri/src/device_link`). Rust owns the port, framing
 * and handshake; the frontend decides what the display shows. Started and stopped from the
 * Hardware Display setting (`src/deviceLink/hardwareDisplay.js`).
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { isTauri } from "./env.js";

/**
 * The link's display and its latest connection event (`status`, shaped as `onDeviceLinkEvent`'s),
 * null while stopped.
 * @returns {Promise<{ running: boolean, displayId: string | null, status: any, screenOn?: boolean | null }>}
 */
export async function getDeviceLinkInfo() {
  if (!isTauri()) return { running: false, displayId: null, status: null };
  return invoke("device_link_info");
}

/**
 * The possible displays plugged in, listed without opening their ports: `id` is the USB serial
 * number (null when the board reports none). The USB descriptor supplies the model when known.
 * @returns {Promise<{ id: string | null, port: string, model?: string }[]>}
 */
export async function listDeviceLinkDisplays() {
  if (!isTauri()) return [];
  return invoke("device_link_displays");
}

/**
 * Changes the display's backlight and waits for confirmation from this exact connection.
 * @param {{ displayId: string, connectionId: number, on: boolean }} request
 */
export function setDeviceScreenOn(request) {
  return invoke("device_link_set_screen_on", request);
}

export function checkDisplayFirmware(request) {
  return invoke("device_firmware_check", request);
}

export function installOnlineDisplayFirmware(request) {
  return invoke("device_firmware_install_online", request);
}

export function onDisplayFirmwareProgress(handler) {
  return listen("device-firmware-progress", ({ payload }) => handler(payload));
}

/** Clears the saved choice if this Workbench has exited and will not be restored. */
export function clearRetiredDisplayWorkbench(workspaceId) {
  return invoke("runtime_clear_retired_display_workbench", { workspaceId });
}

/**
 * Starts the link for this USB serial number. Only an explicit switch action can request a trial.
 * @param {string | null} displayId
 * @param {string | null} [trialId]
 */
export function startDeviceLink(displayId, trialId = null) {
  return invoke("device_link_start", { displayId, trialId });
}

export function adoptDeviceLinkTrial(trialId, connectionId) {
  return invoke("device_link_adopt_trial", { trialId, connectionId });
}

export function stopDeviceLink() {
  return invoke("device_link_stop");
}

/**
 * Rust acknowledges device_link_send after enqueueing the command. Preserve
 * Config and row order across IPC, including palette changes in a retained
 * stream. Other messages keep their independent pacing.
 * @param {number} connectionId
 * @param {() => boolean} active
 */
export function createDeviceLinkSender(connectionId, active) {
  let tail = Promise.resolve();
  let historyTail = tail;
  let pendingConfig;
  let pendingState;
  let stateReady;
  let waiting = new Map();
  const frames = new Map();
  const updates = new Map();
  // One live/backfill pair and one replacement per slot. Rust's lag timer
  // starts only after invocation, so also bound work waiting for IPC here.
  const rows = new Map();
  const maxPendingRows = 4;
  const enqueue = (message) => invoke("device_link_send", { connectionId, message });
  // Let a second frame overlap the first round trip. Beyond that, keep
  // the freshest replacement instead of queuing obsolete frames in IPC.
  const sendFrame = async (key, message) => {
    let stream = frames.get(key);
    if (!stream) {
      stream = { count: 0, pending: null };
      frames.set(key, stream);
    }
    if (stream.count >= 2) {
      stream.pending = message;
      return;
    }
    stream.count++;
    try {
      await enqueue(message);
    } finally {
      stream.count--;
      if (stream.pending && frames.get(key) === stream && active()) {
        const next = stream.pending;
        stream.pending = null;
        // The replacement's caller already returned. Keep acknowledgements
        // independent even if this slot stays saturated for the whole session.
        void sendFrame(key, next).catch(() => {});
      }
    }
  };
  const enqueueLayout = async (message) => {
    try {
      await enqueue(message);
    } catch (error) {
      if (!active()) throw error;
      await enqueue(message);
    }
  };
  const send = (message) => {
    if (!active()) return Promise.resolve();
    const layout = message.type === "config" || message.type === "state";
    // A still display may only send Measure and PanelData after both IPC attempts
    // failed. Let the first refresh drain the pending layout before sending content.
    const retry = !stateReady && (pendingConfig || pendingState);
    const ordered =
      layout ||
      (retry && message.type !== "actionResult") ||
      message.polarEpoch != null ||
      message.type === "panelRows" ||
      message.type === "history" ||
      message.data?.statsViewport;
    if (!ordered) {
      if (message.type === "actionResult") return enqueue(message);
      // Keep only the latest frame per slot while the layout waits behind History.
      // Spatial scenes and Stereo Map holds update separate receiver caches.
      const part = message.curves?.ring ? "scene" : message.curves?.holdA ? "hold" : "frame";
      const key = `${message.type}:${message.panel}:${part}`;
      if (!stateReady) {
        return message.type === "measure" || message.type === "panelData"
          ? sendFrame(key, message)
          : enqueue(message);
      }
      const pending = waiting.get(key);
      if (pending) {
        pending.message = message;
        return Promise.resolve();
      }
      const latest = { message };
      waiting.set(key, latest);
      return stateReady.then(() => (active() ? enqueue(latest.message) : undefined));
    }
    let slot;
    if (message.type === "panelRows" || message.polarEpoch != null) {
      slot = rows.get(message.panel);
      if (!slot) {
        slot = { count: 0 };
        rows.set(message.panel, slot);
      }
      if (slot.count >= maxPendingRows) {
        // Never cancel an accepted prefix. A slow History acknowledgement
        // could otherwise starve every replacement before it gets sent.
        return Promise.reject(new Error("Display row backlog exceeded"));
      }
      slot.count++;
    }
    // A scrub can issue a State and Stats viewport on every tick. Replace
    // unsent updates in place, never across a Config, row or History boundary.
    const updateKey =
      message.type === "state"
        ? "state"
        : message.data?.statsViewport
          ? `stats:${message.panel}`
          : null;
    const previous = updates.get(updateKey);
    if (previous && previous.message.generation === message.generation) {
      const header = previous.message.header;
      if (header?.nameImage && header.nameImageId === message.header?.nameImageId) {
        message = { ...message, header: { ...message.header, nameImage: header.nameImage } };
      }
      previous.message = message;
      return Promise.resolve();
    }
    if (!updateKey || message.type === "state") updates.clear();
    const update = { message };
    if (updateKey) updates.set(updateKey, update);
    // Loudness has its own sequence and receiver. Waiting behind every
    // spectrogram, waveform and polar acknowledgement makes it jump in
    // batches. Join both queues at layout, recovery and viewport boundaries.
    const independentHistory = message.type === "history" && !stateReady && !retry;
    const barrier = !independentHistory && (!slot || retry);
    const ready =
      barrier && historyTail !== tail
        ? Promise.all([tail, historyTail])
        : independentHistory
          ? historyTail
          : tail;
    const sent = ready.then(async () => {
      if (updates.get(updateKey) === update) updates.delete(updateKey);
      message = update.message;
      if (!active()) return;
      if (message.type === "config") pendingConfig = message;
      if (message.type === "state") pendingState = message;
      // A rejected layout remains pending. Retry before advancing dependent
      // history, unless a more recent Config or State supersedes it.
      if (pendingConfig) {
        await enqueueLayout(pendingConfig);
        pendingConfig = undefined;
      }
      if (pendingState && active()) {
        await enqueueLayout(pendingState);
        pendingState = undefined;
      }
      if (!layout && active()) await enqueue(message);
    });
    const settled = sent.catch(() => {});
    if (!independentHistory) tail = settled;
    if (independentHistory || barrier) historyTail = settled;
    if (slot) {
      void tail.then(() => {
        if (--slot.count === 0) rows.delete(message.panel);
      });
    }
    if (layout || retry) {
      frames.clear();
      stateReady = sent;
      waiting = new Map();
      void tail.then(() => {
        if (stateReady === sent) {
          stateReady = undefined;
          waiting.clear();
        }
      });
    }
    return sent;
  };
  // Each producer emits at most two messages. Leave its cursor untouched
  // until both halves fit. Config still establishes the new row boundary.
  send.hasRowCapacity = (panel) => (rows.get(panel)?.count ?? 0) <= maxPendingRows - 2;
  return send;
}

/**
 * Link events: `{ state: "searching" | "opened" | "connected" | "incompatible" |
 * "disconnected" | "deviceStatus" | "statsScroll" | "action", ... }`. `searching` carries a `code`: `noDisplay`,
 * `notFound`, `several`, `inUse`, `openFailed` or `listFailed`; `incompatible` carries `update`,
 * `"device"` or `"host"`.
 * @param {(event: any) => void} handler
 */
export function onDeviceLinkEvent(handler) {
  return listen("device-link", (event) => handler(event.payload));
}
