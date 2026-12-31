import { interfaceScale } from "../preferences/interfaceScale.js";
/**
 * All `invoke` calls for the Rust backend. UI code must import from here, not `@tauri-apps/api` directly.
 */
import { Channel, invoke } from "@tauri-apps/api/core";

import { decodeFrameWire, frameFromChannelMessage } from "./frameWire.js";
import { desktopDelivery } from "./desktopDelivery.js";

export async function listAudioDevices() {
  return invoke("list_audio_devices");
}

export async function listCaptureApplications() {
  return invoke("list_capture_applications");
}

/** @param {string} deviceId Pass `"default"` for the system default playback device. */
export async function previewAudioDevice(deviceId) {
  return invoke("preview_audio_device", { deviceId });
}

/**
 * @returns {Promise<string | null | undefined>} Current v2 id, or nothing if unknown/unplugged.
 * @param {string} deviceId
 */
export function migrateCaptureDeviceId(deviceId) {
  return invoke("migrate_capture_device_id", { deviceId });
}

/**
 * `continueSession` resumes the statistics of the last stopped Live session (Stop then Start of
 * the same Source); otherwise the engine starts a fresh measurement.
 * @param {{ deviceId: string; rejoinId?: number; onReader?: (state: { readerId: number, historyPending?: boolean, history: {processedSequence: number, snapshot: {stamp: {generation: number}}}, format?: {sampleRate: number} | null }, replacing?: boolean) => (() => void); continuationKey?: string[]; onInterruptionTotal?: (count:number, measurementId:number)=>void; onLossTotal?: (chunks:number)=>void; endpointKey?: string; recoveryAttempt?: number; onStreamId?: (id: number) => void; shouldOpen?: () => boolean; processId?: number | null; applicationId?: string | null; mixApplicationIds?: string[]; mixOutputId?: string; mixInputs?: { id: string, channels: number[] }[]; mixRouting?: { roles: string[], routes: Record<string, any>, outputRoles?: string[], applicationChannels?: number, applicationRoles?: Record<string, string[]> }; mixInput?: { id: string, channels: number[] }; continueSession?: boolean; onSessionRestarted?: () => void; onDroppedChunks?: (count: number) => void; onFrame: (payload: Partial<import("./types.js").AudioFramePayload>) => void }} opts
 */
export async function startAudioCapture({
  deviceId,
  rejoinId,
  onReader,
  continuationKey,
  onLossTotal,
  onInterruptionTotal,
  endpointKey,
  recoveryAttempt,
  onStreamId,
  shouldOpen,
  processId = null,
  applicationId = null,
  mixApplicationIds,
  mixInput,
  mixOutputId,
  mixInputs,
  mixRouting,
  continueSession = false,
  onDroppedChunks,
  onSessionRestarted,
  onFrame,
}) {
  const streamId = rejoinId ?? (await invoke("reserve_audio_stream"));
  if (!Number.isInteger(streamId) || streamId < 1 || streamId > 0xffffffff)
    throw new Error("Invalid native stream ID.");
  if (shouldOpen && !shouldOpen()) throw new Error("Live start cancelled.");
  onStreamId?.(streamId);
  let nextResetId = 0;
  let pendingReset = null;
  let received = 0;
  let reported = 0;
  let interruptions = 0;
  let measurement = null;
  const reconcileLoss = (boundary) => {
    if (!Number.isSafeInteger(boundary?.droppedChunks)) return false;
    if (measurement != null && boundary.measurementId < measurement) return true;
    if (measurement !== boundary.measurementId) {
      measurement = boundary.measurementId;
      reported = 0;
      interruptions = 0;
    }
    if (
      Number.isSafeInteger(boundary.possibleInterruptions) &&
      boundary.possibleInterruptions > interruptions
    ) {
      interruptions = boundary.possibleInterruptions;
      onInterruptionTotal?.(interruptions, measurement);
    }
    if (!onLossTotal) return false;
    if (boundary.droppedChunks > reported) {
      reported = boundary.droppedChunks;
      onLossTotal(reported);
    }
    return true;
  };
  let appliedVersion = 0;
  let closed = false;
  let stopping = false;

  // A command reply can overtake older messages. A newer frame may also arrive
  // first. Both carry the same committed boundary, including the old loss reports.
  const acceptBoundary = (boundary, final = false) => {
    const pending = pendingReset;
    if (
      !pending ||
      boundary?.streamId !== (final ? null : streamId) ||
      boundary.requestId !== pending.id
    )
      return false;
    pending.boundary = boundary;
    if (!final && (stopping || received < boundary.afterMessages)) return true;
    pendingReset = null;
    appliedVersion = boundary.resetVersion;
    try {
      pending.apply(final, boundary);
      pending.resolve();
    } catch (error) {
      pending.reject(error);
    }
    return true;
  };
  const deliver = (frame) => {
    if (stopping) return;
    const boundary = frame.liveBoundary;
    acceptBoundary(boundary);
    received++;
    if (boundary && boundary.resetVersion < appliedVersion) {
      // Discard stale content without withholding credit or a reset barrier.
      acceptBoundary(pendingReset?.boundary);
      return false;
    }
    const cumulative = reconcileLoss(boundary);
    if ("droppedChunks" in frame) {
      // Closing reset requests precedes the native stop and its final loss report.
      if (!cumulative) onDroppedChunks?.(frame.droppedChunks);
    } else {
      onFrame(frame);
    }
    acceptBoundary(pendingReset?.boundary);
  };
  let opened = false;
  const delivery = desktopDelivery({
    streamId,
    rejoining: rejoinId != null,
    inspect: getUiFrameDiagnostics,
    log: logFrontendError,
    onReader(state, replacing) {
      if (replacing) {
        // Reset barriers count messages on the current registration only.
        received = 0;
        if (pendingReset) pendingReset.boundary = null;
      }
      return onReader?.(state, replacing);
    },
    deliver,
    install(state) {
      const { boundary } = state;
      if (stopping || boundary.streamId !== streamId) return;
      const replacing = opened;
      if (!opened) {
        opened = true;
        if (rejoinId != null) {
          // The new registration starts at zero credit. Only the source's
          // request counter and the committed measurement survive reload.
          nextResetId = state.lastRequest;
          appliedVersion = boundary.resetVersion;
          reconcileLoss(boundary);
        } else if (continueSession && !state.resumed) onSessionRestarted?.();
      }
      acceptBoundary(boundary);
      if (replacing && boundary.resetVersion >= appliedVersion) reconcileLoss(boundary);
    },
  });
  try {
    await delivery.start();
    if (rejoinId == null && shouldOpen && !shouldOpen()) throw new Error("Live start cancelled.");
    if (rejoinId == null)
      await invoke("audio_start", {
        streamId,
        deviceId,
        ...(endpointKey && { endpointKey }),
        ...(recoveryAttempt && { recoveryAttempt }),
        processId,
        applicationId,
        ...(mixApplicationIds && { mixApplicationIds }),
        ...(mixInput && { mixInput }),
        ...(mixOutputId && { mixOutputId }),
        ...(mixInputs && { mixInputs }),
        ...(mixRouting && { mixRouting }),
        continueSession,
        ...(continuationKey && { continuationKey }),
      });
    delivery.watch();
  } catch (error) {
    delivery.close();
    throw error;
  }
  return {
    streamId,
    reconcileLoss,
    /** @param {"history" | "truePeakMax" | "samplePeakMax"} kind @param {(fromStop: boolean) => void} apply @param {object} [rules] */
    async resetMeter(kind, apply, rules) {
      if (closed) throw new Error("The Live source stopped before the reset.");
      if (pendingReset) throw new Error("A Live meter reset is already in progress.");
      const resetId = ++nextResetId;
      const command = {
        history: "clear_audio_history",
        truePeakMax: "reset_true_peak_max",
        samplePeakMax: "reset_sample_peak_max",
      }[kind];
      return new Promise((resolve, reject) => {
        pendingReset = { id: resetId, apply, resolve, reject };
        const fail = (error) => {
          if (stopping || pendingReset?.id !== resetId) return;
          pendingReset = null;
          reject(error);
        };
        void invoke(command, { streamId, requestId: resetId, ...(rules ? { rules } : {}) }).then(
          (boundary) => {
            if (!acceptBoundary(boundary)) fail(new Error("Invalid Live reset response."));
          },
          async (error) => {
            if (stopping || pendingReset?.id !== resetId) return;
            // Inspect an ambiguous result. Never repeat a destructive command.
            const current = await inspectLiveBoundary().catch(() => null);
            if (!acceptBoundary(current)) fail(error);
          }
        );
      });
    },
    // During teardown the renderer stops consuming frames. Only the joined
    // worker's final boundary can settle a reset that was still in flight.
    beginStop() {
      closed = true;
      stopping = true;
      delivery.stop();
    },
    closeMeterResets(finalBoundary = null) {
      closed = true;
      if (stopping && finalBoundary) acceptBoundary(finalBoundary, true);
      pendingReset?.reject(new Error("The Live source stopped before the reset."));
      pendingReset = null;
      delivery.close();
    },
  };
}

export function liveAttachment() {
  return invoke("live_attachment");
}

export function inspectLiveBoundary() {
  return invoke("inspect_live_boundary");
}

/** @param {number} streamId */
export function stopAudioCapture(streamId, continuable = true) {
  return invoke("audio_stop", { streamId, ...(!continuable && { continuable }) });
}

/**
 * Read-only native-to-WebView frame bridge counters for performance diagnostics.
 * @returns {Promise<import("./types.js").UiFrameDiagnostics>}
 */
export function getUiFrameDiagnostics() {
  return invoke("get_ui_frame_diagnostics");
}

/** @returns {Promise<"running" | "stopped">} */
export function getEngineState() {
  return invoke("get_engine_state");
}

export function currentWindowBounds() {
  return invoke("current_window_bounds");
}

export function resolveWindowBounds(bounds) {
  return invoke("resolve_window_bounds", { bounds });
}

export function applyWindowBounds(bounds) {
  return invoke("apply_window_bounds", { bounds });
}

/**
 * Places the main window on a monitor for Agent Control; offsets and size are CSS px.
 * @param {{ monitor: string, x: number, y: number, width: number, height: number }} target
 */
export function moveMainWindow({ monitor, x, y, width, height }) {
  return invoke("move_main_window", { monitor, x, y, width, height });
}

export function rememberMainWindowPosition() {
  return invoke("remember_main_window_position");
}

/** Opens one additional workbench as a second launch does. */
export function openAdditionalWorkbench() {
  return invoke("runtime_open_workbench");
}

/** The live workbenches of this app identity, as the Tray lists them. */
export function listRuntimeInstances() {
  return invoke("runtime_list_instances");
}

/** @param {"maximize" | "unmaximize" | "minimize"} state */
export function setMainWindowState(state) {
  return invoke("set_main_window_state", { state });
}

/**
 * Moves the system pointer to a point in CSS pixels inside the main WebView. It never presses.
 * @param {{ x: number, y: number, durationMs: number, webviewScale: number, windowLabel?: string }} request
 */
export function movePointer({ x, y, durationMs, webviewScale, windowLabel = "main" }) {
  return invoke("move_pointer", { x, y, durationMs, webviewScale, windowLabel });
}

/** Enter dock mode on the given edge. Reserve/monitor overrides make preset apply atomic. */
/**
 * Enter dock mode on the given edge. Reserve/monitor overrides make preset apply atomic.
 * @param {boolean} reserveSpace
 * @param {number} height
 * @param {boolean} [aboveFullScreen]
 */
export function enterDock(edge, reserveSpace, monitor, height, origin = "ui", aboveFullScreen) {
  return invoke("enter_dock", { edge, reserveSpace, monitor, height, origin, aboveFullScreen });
}

/**
 * Exit dock mode. `decorations` / `alwaysOnTop` restore the user's normal-form
 * window attributes (dock overrides them at runtime without persisting).
 */
export function exitDock({ decorations, alwaysOnTop, bounds, origin = "ui" }) {
  return invoke("exit_dock", { decorations, alwaysOnTop, bounds: bounds ?? null, origin });
}

/** Read native Dock state plus whether the boot restore has settled. */
export function getDockState() {
  return invoke("get_dock_state");
}

/** Windows-only: register or remove the dock strip as a Win32 AppBar. */
export function setDockReserveSpace({ enabled, edge, origin = "ui" }) {
  return invoke("set_dock_reserve_space", { enabled, edge, origin });
}

/** Keep the dock strip above full-screen windows, or step aside like the taskbar. */
export function setDockAboveFullScreen({ enabled, origin = "ui" }) {
  return invoke("set_dock_above_full_screen", { enabled, origin });
}

/** Resize the dock strip in logical pixels. Preview updates are not persisted. */
export function setDockHeight({ height, persist = true, cancelled = false, origin = "ui" }) {
  return invoke("set_dock_height", { height, persist, cancelled, origin });
}

/** Temporarily hide/show the complete Dock form without changing dockState.enabled. */
/**
 * Temporarily hide/show the complete Dock form without changing dockState.enabled.
 * @param {boolean} suspended
 */
export function setDockSuspended(suspended, origin = "lifecycle") {
  return invoke("set_dock_suspended", { suspended, origin });
}

/** Prepare the toolbar; create its panel host only when a panel is requested. Idempotent. */
export function prepareDockAccessories({ editor = false } = {}) {
  return invoke("prepare_dock_accessories", { editor });
}

/** Retire hidden toolbar/panel hosts only while the native main window is outside Dock. */
export function destroyDockAccessories() {
  return invoke("destroy_dock_accessories");
}

/**
 * Position and show/hide the two Dock accessory windows atomically.
 *
 * Every size here is a CSS pixel, so Rust needs `devicePixelRatio` to convert:
 * a monitor's scale factor misses the Windows text-scaling factor that WebView2
 * folds into the ratio, which sizes the accessory windows short of their content.
 */
export function setDockAccessories({
  headerHeight = interfaceScale("default").heightL,
  edge,
  headerVisible,
  editorVisible = false,
  editorWidth = 400,
  editorHeight = 480,
  editorAnchorX = null,
  webviewScale = globalThis.devicePixelRatio ?? null,
}) {
  return invoke("set_dock_accessories", {
    headerHeight,
    edge,
    headerVisible,
    editorVisible,
    editorWidth,
    editorHeight,
    editorAnchorX,
    webviewScale,
  });
}

export function exportProfileCommand() {
  return invoke("export_profile");
}

export function importProfileCommand(profile, expectedLibrary) {
  return invoke("import_profile", { profile, expectedLibrary });
}

export function resetProfileCommand() {
  return invoke("reset_profile");
}

/**
 * @param {string} path
 */
export function readProfileFile(path) {
  return invoke("read_profile_file", { path });
}

/**
 * @param {string} path
 * @param {string} contents
 */
export function writeProfileFile(path, contents) {
  return invoke("write_profile_file", { path, contents });
}

/**
 * @param {string} path
 */
export function writeTextFile(path, contents) {
  return invoke("write_text_file", { path, contents });
}

export function agentControlFrontendReadyCommand() {
  return invoke("agent_control_frontend_ready");
}

export function agentControlFrontendNotReadyCommand() {
  return invoke("agent_control_frontend_not_ready");
}

export function agentControlRespondCommand(response) {
  return invoke("agent_control_respond", { response });
}

export function agentControlStatusCommand() {
  return invoke("agent_control_status");
}

export function setAgentControlEnabledCommand(enabled) {
  return invoke("set_agent_control_enabled", { enabled });
}

export function getVisualCaptureCapabilities() {
  return invoke("visual_capture_capabilities");
}

/**
 * Capture one settled PLVS WebView region into the app-owned artifact staging directory.
 */
export function captureVisualScreenshot(request) {
  return invoke("visual_capture_screenshot", { request });
}

/**
 * Reveal the main PLVS window without taking keyboard focus: restore it from minimized and, unless
 * `raise` is false, order it above other windows so its WebView renders again.
 */
export function revealVisualWindow({ raise = true } = {}) {
  return invoke("visual_reveal_window", { raise });
}

/** Log in the active recording's events when the captured view stops or resumes drawing. */
export function updateVisualRecordingRenderState(request) {
  return invoke("visual_recording_update_render_state", { request });
}

/**
 * Start a native video-only recording from settled semantic geometry.
 */
export function startVisualRecording(request) {
  return invoke("visual_recording_start", { request });
}

/** Read the latest process-local native recording state. */
/**
 * Read the latest process-local native recording state.
 * @param {string} recordingId
 */
export function inspectVisualRecording(recordingId) {
  return invoke("visual_recording_inspect", { request: { recordingId } });
}

/**
 * Forward a private ResizeObserver update to the active native session.
 */
export function updateVisualRecordingGeometry(request) {
  return invoke("visual_recording_update_geometry", { request });
}

/**
 * Forward the current Live/File lifecycle state to measured-source silence accounting.
 */
export function updateVisualRecordingAudioState(request) {
  return invoke("visual_recording_update_audio_state", { request });
}

/** Request idempotent native stop and bounded finalization. */
/**
 * Request idempotent native stop and bounded finalization.
 * @param {string} recordingId
 */
export function stopVisualRecording(recordingId) {
  return invoke("visual_recording_stop", { request: { recordingId } });
}

/** @param {import("./types.js").AnalysisRequests} requests */
export function setAnalysisRequests(requests) {
  return invoke("set_analysis_requests", { requests });
}

/** @param {string[] | null} roles */
export function setChannelRoles(roles) {
  return invoke("set_channel_roles", { roles });
}

/**
 * @param {number} enabled
 */
export function setDialogueGating(enabled) {
  return invoke("set_dialogue_gating", { enabled: !!enabled });
}

/** @param {"silero" | "firered"} engine */
export function setDialogueVadEngine(engine) {
  return invoke("set_dialogue_vad_engine", { engine });
}

/**
 * @param {string} path Local media path to inspect before analysis.
 * @param {{ signal?: AbortSignal }} [options]
 */
export function startFileProbe(path, { signal } = {}) {
  signal?.throwIfAborted();
  const reserved = invoke("file_analysis_reserve_probe");
  const result = reserved.then((probeId) => invoke("file_analysis_probe", { path, probeId }));
  let cancellation = null;
  const cancel = () => {
    cancellation ??= reserved
      .then((probeId) => invoke("file_analysis_cancel_probe", { probeId }))
      .then(() => result.catch(() => {}))
      .catch((error) => {
        cancellation = null;
        throw error;
      });
    return cancellation;
  };
  if (!signal) return { result, cancel };

  const abort = () => void cancel().catch(() => {});
  signal.addEventListener("abort", abort, { once: true });
  return {
    result: result
      .finally(() => signal.removeEventListener("abort", abort))
      .then((probe) => {
        signal.throwIfAborted();
        return probe;
      }),
    cancel,
  };
}

/** @param {{ path: string; probe: object; runId: string; settings: {requests?: import("./types.js").AnalysisRequests, dialogue: { enabled: boolean, engine?: string | null }} & Record<string, unknown>; onFrame: (payload: Partial<import("./types.js").AudioFramePayload>) => void }} opts */
export async function startFileAnalysis({ path, probe, runId, settings, onFrame }) {
  const onAudio = new Channel();
  onAudio.onmessage = (msg) => {
    const frame = frameFromChannelMessage(msg);
    if (frame) onFrame(frame);
  };
  await invoke("file_analysis_start", { path, probe, runId, settings, onFrame: onAudio });
  return onAudio;
}

/** @param {string} runId */
export function stopFileAnalysis(runId) {
  return invoke("file_analysis_stop", { runId });
}

export function recordFrontendCrash(input) {
  return invoke("record_frontend_crash", { input });
}

/**
 * @param {string} message
 */
export function logFrontendError(message) {
  return invoke("log_frontend_error", { message });
}

export function readPendingCrashReport() {
  return invoke("read_pending_crash_report");
}

/**
 * @param {string} id
 */
export function discardCrashReport(id) {
  return invoke("discard_crash_report", { id });
}

/**
 * @param {boolean} enabled
 */
export function setCrashPromptEnabled(enabled) {
  return invoke("set_crash_prompt_enabled", { enabled });
}

export function readFeedbackDiagnostics(frontend = null) {
  return invoke("read_feedback_diagnostics", { frontend });
}

export function setHistoryRetention(windowMs) {
  return invoke("set_history_retention", { windowMs });
}

/** @returns {Promise<{pages:any[],bandCentersHz?:number[]}>} */
export async function readSpectrumPage(
  token,
  { time = null, viewport = null, firstByKey = null, keys = [] } = {},
  readerId = undefined
) {
  const reply = await invoke("spectrum_page", {
    readerId,
    token,
    time,
    viewport,
    firstByKey,
    keys,
  });
  /** @type {{pages:any[],bandCentersHz?:number[]}} */
  const result = decodeFrameWire(reply);
  return result;
}

// A Snapshot token pins one immutable cut. Live reads have no such identity.
// Keep only unsettled requests in this WebView, never a second history cache.
const pendingColumns = new Set();

async function fetchColumns(token, key, times, readerId, additionalReaderIds = undefined) {
  const reply = await invoke("spectrum_columns", {
    readerId,
    token,
    key,
    times,
    additionalReaderIds,
  });
  /** @type {{values:(Int16Array|null)[]}} */
  const result = decodeFrameWire(reply);
  return result.values;
}

export async function readSpectrumColumns(token, key, times, readerId = undefined) {
  if (!Number.isSafeInteger(token)) return fetchColumns(token, key, times, readerId);
  let request;
  for (const pending of pendingColumns) {
    if (pending.token !== token || pending.key !== key || pending.times.length !== times.length)
      continue;
    // Once sent, only readers covered by the native permission check may join.
    if (pending.sent && !pending.readers.has(readerId)) continue;
    if (times.every((t, i) => t === pending.times[i])) {
      request = pending;
      break;
    }
  }
  if (!request) {
    const batch = { token, key, times, readers: new Set(), sent: false, result: null };
    pendingColumns.add(batch);
    // Collect this turn's callers without waiting for another paint or a timer.
    batch.result = Promise.resolve()
      .then(() => {
        batch.sent = true;
        const [first, ...others] = [...batch.readers].filter((id) => id != null);
        return fetchColumns(token, key, times, first, others.length ? others : undefined);
      })
      .finally(() => pendingColumns.delete(batch));
    request = batch;
  }
  request.readers.add(readerId);
  try {
    return await request.result;
  } catch (error) {
    // A detached or busy participant cannot veto another reader's page.
    if (request.readers.size === 1) throw error;
    return fetchColumns(token, key, times, readerId);
  }
}

// Pages belong to one frozen selection. A clock value can occur more than
// once, so only the writer sequence can be used as a continuation.
export async function* readLiveHistoryRange(token, start, end, signal, readerId = undefined) {
  let after = 0;
  let previous = start;
  let cut;
  while (!signal.aborted) {
    const raw = await invoke("live_history_range", { readerId, token, start, end, after });
    if (signal.aborted) return;
    /** @type {{sequence:number,frames:{sequence:number,bytes:Uint8Array}[],more:boolean}} */
    const page = decodeFrameWire(raw);
    cut ??= page.sequence;
    if (
      !Number.isSafeInteger(cut) ||
      cut < 0 ||
      page.sequence !== cut ||
      typeof page.more !== "boolean" ||
      (page.more && !page.frames.length)
    )
      throw new Error("Invalid history continuation");
    const rows = decodeHistoryRows(page.frames, after, cut, previous, end);
    if (rows.length) {
      after = rows.at(-1).sequence;
      previous = rows.at(-1).frame.timestampMs;
    }
    yield { cut, rows };
    if (!page.more) break;
  }
}

export function decodeHistoryRows(frames, after, cut, previous, end) {
  const rows = [];
  for (const { sequence, bytes } of frames) {
    if (
      !Number.isSafeInteger(sequence) ||
      sequence <= after ||
      sequence > cut ||
      !(bytes instanceof Uint8Array)
    )
      throw new Error("Invalid history sequence");
    // Nested wire sections are aligned relative to their own envelope.
    const frame = decodeFrameWire(bytes.slice().buffer);
    const time = frame.timestampMs;
    if (!Number.isSafeInteger(time) || time < previous || time > end)
      throw new Error("Invalid history time");
    rows.push({ sequence, skipped: after ? sequence - after - 1 : 0, frame });
    previous = time;
    after = sequence;
  }

  return rows;
}

// Each window owns its position. Subscribe before reading existing rows so
// asynchronous page reads can never miss the transition to live capture.
export async function followLiveHistory({ signal, onPage, start = 0, readerId = undefined }) {
  if (signal.aborted) return;
  const updates = new Channel();
  let dirty = true;
  let wake;
  let generation = null;
  let processed = 0;
  let after = 0;
  let previous = start;
  const notify = () => {
    dirty = true;
    wake?.();
  };
  let notified = false;
  updates.onmessage = () => {
    notified = true;
    notify();
  };
  signal.addEventListener("abort", notify);
  try {
    await invoke("follow_history", { updates, readerId });
    while (!signal.aborted) {
      if (!dirty)
        await new Promise((resolve) => {
          wake = resolve;
        });
      if (signal.aborted) break;
      wake = null;
      dirty = false;
      const end = Number.MAX_SAFE_INTEGER;
      const wakeup = notified ? updates.id : null;
      notified = false;
      const raw = await invoke("live_history_range", {
        readerId,
        wakeup,
        token: null,
        generation,
        after,
        start,
        end,
      });
      if (signal.aborted) break;
      /** @type {{generation:number,sequence:number,processedSequence?:number,bounds?:{firstSequence:number,startMs:number,endMs:number},frames:{sequence:number,bytes:Uint8Array}[],more:boolean}} */
      const page = decodeFrameWire(raw);
      if (
        !Number.isSafeInteger(page.generation) ||
        !Number.isSafeInteger(page.sequence) ||
        (page.more && !page.frames.length)
      )
        throw new Error("Invalid session history");
      const reset = generation !== page.generation;
      if (reset) {
        generation = page.generation;
        after = 0;
        previous = start;
      }
      const rows = decodeHistoryRows(page.frames, after, page.sequence, previous, end);
      if (rows.length) {
        after = rows.at(-1).sequence;
        previous = rows.at(-1).frame.timestampMs;
      }
      const published = page.processedSequence ?? page.sequence;
      if (
        !Number.isSafeInteger(published) ||
        published < page.sequence ||
        (!reset && published < processed)
      )
        throw new Error("Invalid history progress");
      if (reset || rows.length || published !== processed) {
        await onPage({
          generation,
          reset,
          rows,
          bounds: page.bounds,
          processedSequence: published,
          trailingSkipped: page.more ? 0 : published - page.sequence,
        });
      }
      processed = published;
      dirty ||= page.more;
    }
  } finally {
    signal.removeEventListener("abort", notify);
    await invoke("unfollow_history", { id: updates.id, readerId });
  }
}

export async function readWaveformColumns(token, channels, times, readerId = undefined) {
  const raw = await invoke("waveform_columns", { readerId, token, channels, times });
  /** @type {{values:(Float32Array|null)[]}} */
  const result = decodeFrameWire(raw);
  return result.values;
}

export async function readMeterRange(token, start, end, readerId = undefined) {
  const result = [];
  let after = 0;
  for (;;) {
    const page = await invoke("live_history_range", {
      readerId,
      token,
      start,
      end,
      after,
      meters: true,
    });
    result.push(...page.frames);
    if (!page.more) return result;
    if (!(page.after > after)) throw new Error("Missing meter continuation");
    after = page.after;
  }
}

export function markDeferredLiveClear() {
  return invoke("defer_live_clear");
}

export function clearStoppedHistory() {
  return invoke("clear_stopped_history");
}
