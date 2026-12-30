/**
 * Experimental hardware display link (`src-tauri/src/hardware_display`). Rust owns the port, framing
 * and handshake; the frontend decides what the display shows. Started and stopped from the
 * Hardware Display setting (`src/hardwareDisplay/hardwareDisplay.js`).
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { isTauri } from "./env.js";

/**
 * The link's display and its latest connection event (`status`, shaped as `onHardwareDisplayEvent`'s),
 * null while stopped.
 * @returns {Promise<{ running: boolean, displayId: string | null, status: any, screenOn?: boolean | null }>}
 */
export async function getHardwareDisplayInfo() {
  if (!isTauri()) return { running: false, displayId: null, status: null };
  return invoke("hardware_display_info");
}

export function captureDisplayScreenshot(connectionId) {
  return invoke("visual_capture_display", { connectionId });
}

/**
 * The possible displays plugged in, listed without opening their ports: `id` is the USB serial
 * number (null when the board reports none). The USB descriptor supplies the model when known.
 * @returns {Promise<{ id: string | null, port: string, model?: string }[]>}
 */
export async function listHardwareDisplays() {
  if (!isTauri()) return [];
  return invoke("hardware_display_displays");
}

/**
 * Changes the display's backlight and waits for confirmation from this exact connection.
 * @param {{ displayId: string, connectionId: number, on: boolean }} request
 */
export function setDeviceScreenOn(request) {
  return invoke("hardware_display_set_screen_on", request);
}

export function checkDisplayFirmware(request) {
  return invoke("hardware_display_firmware_check", request);
}

export function cachedDisplayFirmware(request) {
  return invoke("hardware_display_firmware_cached", request);
}

export function stageDisplayFirmware(request) {
  return invoke("hardware_display_firmware_stage", request);
}

export function installDisplayFirmware(request) {
  return invoke("hardware_display_firmware_install", request);
}

export function cancelBackgroundFirmware(clearCache) {
  return invoke("hardware_display_firmware_cancel_background", { clearCache });
}

export function firmwareInstallBusy() {
  return invoke("hardware_display_firmware_busy");
}

export function onDisplayFirmwareProgress(handler) {
  return listen("hardware-display-firmware-progress", ({ payload }) => handler(payload));
}

/**
 * Starts the link for this USB serial number. Only an explicit switch action can request a trial.
 * @param {string | null} displayId
 * @param {string | null} [trialId]
 */
export function startHardwareDisplay(displayId, trialId = null) {
  return invoke("hardware_display_start", { displayId, trialId });
}

export function adoptHardwareDisplayTrial(trialId, connectionId) {
  return invoke("hardware_display_adopt_trial", { trialId, connectionId });
}

export function stopHardwareDisplay() {
  return invoke("hardware_display_stop");
}

// Waveform revises its open column and sometimes the preceding colour rows.
// Reuse the last unsent message for this panel only if the new rows
// cover its entire overlapping tail. Keep the settled prefix intact.
// Spectrogram has timestamps, and backfill travels in reverse.
function reviseWaveform(messages, next) {
  if (next.backfill || next.palette || next.times?.length !== 0 || !next.seqs.length) return false;
  const index = messages.findLastIndex((m) => m.type === "panelRows" && m.panel === next.panel);
  const previous = messages[index];
  if (
    !previous ||
    previous.backfill ||
    previous.palette ||
    previous.times?.length !== 0 ||
    previous.epoch !== next.epoch ||
    previous.rowBytes !== next.rowBytes
  )
    return false;
  // Bound the combined work to the protocol's 32-row limit even if
  // the preceding IPC call is stalled indefinitely.
  const offset = previous.seqs.lastIndexOf(next.seqs[0]);
  if (offset < 0 || offset + next.seqs.length > 32) return false;
  for (let i = offset; i < previous.seqs.length; i++) {
    if (previous.seqs[i] !== next.seqs[i - offset]) return false;
  }
  messages[index] =
    offset === 0
      ? next
      : {
          ...next,
          seqs: previous.seqs.slice(0, offset).concat(next.seqs),
          rows: previous.rows.slice(0, offset * previous.rowBytes).concat(next.rows),
        };
  return true;
}

/**
 * Rust acknowledges hardware_display_send after enqueueing the command. Preserve
 * Config and row order across IPC, including palette changes in a retained
 * stream. Other messages keep their independent pacing.
 * @param {number} connectionId
 * @param {() => boolean} active
 */
export function createHardwareDisplaySender(connectionId, active) {
  let tail = Promise.resolve();
  // One open group at the end of this connection's ordered queue. Seal it
  // when dispatch begins, even while waiting for a failed layout to recover.
  let pendingRows;
  const maxBatch = 8;
  let pendingConfig;
  let pendingState;
  let stateReady;
  let waiting = new Map();
  const updates = new Map();
  const viewports = new Map();
  // One live/backfill pair and one replacement per slot. Rust's lag timer
  // starts only after invocation, so also bound work waiting for IPC here.
  const rows = new Map();
  const maxPendingRows = 4;
  const enqueue = (message, following = null) =>
    invoke("hardware_display_send", {
      connectionId,
      message,
      ...(following?.length && { following }),
    });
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
    const viewport = message.data?.statsViewport;
    if (layout || viewport) {
      const previous = viewports.get(message.panel);
      // A periodic copy of an accepted viewport repairs dropped PanelData.
      // It can run alongside history, but must finish before a changed
      // viewport, touch echo or layout can overtake it.
      if (
        viewport &&
        previous &&
        !retry &&
        !stateReady &&
        previous.message.generation === message.generation &&
        previous.message.data.statsTouch === message.data.statsTouch &&
        previous.message.data.statsViewport.length === viewport.length &&
        viewport.every((value, i) => previous.message.data.statsViewport[i] === value)
      ) {
        // The original may itself still be queued. Share its result so
        // another timer tick cannot keep adding identical ordered work.
        if (!previous.accepted) return previous.sent;
        previous.refresh ??= enqueue(message).finally(() => {
          previous.refresh = undefined;
        });
        return previous.refresh;
      }
      const barriers = layout ? [...viewports.values()] : [previous];
      for (const entry of barriers) {
        if (entry?.refresh) tail = Promise.allSettled([tail, entry.refresh]).then(() => {});
      }
      if (layout) viewports.clear();
    }
    const ordered =
      layout ||
      (retry && message.type !== "actionResult") ||
      message.polarEpoch != null ||
      message.type === "panelRows" ||
      message.type === "history" ||
      viewport;
    if (!ordered) {
      if (!stateReady || message.type === "actionResult") return enqueue(message);
      // Keep only the latest frame per slot while the layout waits behind History.
      // Spatial scenes and Stereo Map holds update separate receiver caches.
      const part = message.curves?.ring ? "scene" : message.curves?.holdA ? "hold" : "frame";
      const key = `${message.type}:${message.panel}:${part}`;
      const pending = waiting.get(key);
      if (pending) {
        pending.message = message;
        return Promise.resolve();
      }
      const latest = { message };
      waiting.set(key, latest);
      return stateReady.then(() => (active() ? enqueue(latest.message) : undefined));
    }
    const row = message.type === "panelRows" || message.type === "history";
    const batch = row && pendingRows?.generation === message.generation ? pendingRows : null;
    if (batch && message.type === "panelRows" && reviseWaveform(batch.messages, message))
      return batch.sent;
    let slot;
    if (message.type === "panelRows" || message.polarEpoch != null) {
      slot = rows.get(message.panel);
      if (!slot) {
        slot = { panel: message.panel, count: 0 };
        rows.set(message.panel, slot);
      }
      if (slot.count >= maxPendingRows) {
        // Never cancel an accepted prefix. A slow History acknowledgement
        // could otherwise starve every replacement before it gets sent.
        return Promise.reject(new Error("Display row backlog exceeded"));
      }
      slot.count++;
    }
    // Reuse the same acknowledgement for adjacent rows. Never wait to
    // fill a batch. While one invoke is in flight, subsequent publications
    // can join the next one without extending the chain of round trips.
    if (batch && batch.messages.length < maxBatch) {
      batch.messages.push(message);
      if (slot) batch.slots.push(slot);
      return batch.sent;
    }
    pendingRows = undefined;
    // A scrub can issue a State and Stats viewport on every tick. Replace
    // unsent updates in place, never across a Config, row or History boundary.
    const updateKey =
      message.type === "state" ? "state" : viewport ? `stats:${message.panel}` : null;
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
    const update = { message, accepted: false, sent: undefined };
    if (updateKey) updates.set(updateKey, update);
    const slots = slot ? [slot] : [];
    const messages = row ? [message] : null;
    const sent = tail.then(async () => {
      if (pendingRows?.sent === sent) pendingRows = undefined;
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
      if (!layout && active()) {
        if (messages) await enqueue(messages[0], messages.slice(1));
        else await enqueue(message);
        if (viewport) update.accepted = true;
      }
    });
    if (viewport) {
      update.sent = sent;
      viewports.set(message.panel, update);
    }
    tail = sent.catch(() => {
      if (viewport && viewports.get(message.panel) === update) viewports.delete(message.panel);
    });
    if (row) pendingRows = { generation: message.generation, sent, slots, messages };
    if (row || slot) {
      void tail.then(() => {
        for (const held of slots) if (--held.count === 0) rows.delete(held.panel);
      });
    }
    if (layout || retry) {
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
 * `notFound`, `chooseDisplay`, `inUse`, `openFailed` or `listFailed`. A stable sole alternative adds
 * `replacement: { missing, candidate }` (USB serials) to `notFound`. `incompatible` carries `update`,
 * `"device"` or `"host"`.
 * @param {(event: any) => void} handler
 */
export function onHardwareDisplayEvent(handler) {
  return listen("hardware-display-event", (event) => handler(event.payload));
}
