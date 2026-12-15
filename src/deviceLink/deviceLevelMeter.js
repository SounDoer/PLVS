/**
 * The Level Meter panel's readouts for the hardware display (device protocol, PanelData): the
 * number on each bar, and the marker on the scale (TP Max in Peak, the floating value in Momentary
 * and Short-term), as the desktop panel derives and words them. The bars themselves follow Measure.
 */
import { displayChannels, DEFAULT_DISPLAY } from "./deviceDisplay.js";
import {
  levelMeterAxisValue,
  levelMeterChannelReadouts,
  readLevelMeterChoices,
} from "../lib/levelMeterReadouts.js";
import { levelMeterMarkerStatus } from "../lib/levelMeterColors.js";
import {
  createChannelPlaybackMaxTracker,
  createPlaybackMaxTracker,
  hasPlaybackSignal,
  updateChannelPlaybackMax,
  updatePlaybackMax,
} from "../lib/levelMeterPlaybackMax.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import { fmtMetric } from "../math/formatMath.js";
import { getPeakChannels } from "../math/peakChannelMath.js";

/** `markerColor`: which of the panel's `markerColors` the marker takes. */
const MARKER_COLORS = Object.freeze({ accent: 0, neutral: 1, warning: 2, critical: 3 });

/**
 * As `loudnessMeterMarkerClass`.
 * @param {string | undefined} status
 * @param {boolean} profileActive
 */
function markerColor(status, profileActive) {
  if (!profileActive) return MARKER_COLORS.accent;
  if (status === "fail") return MARKER_COLORS.critical;
  if (status === "warn" || status === "pending") return MARKER_COLORS.warning;
  return MARKER_COLORS.neutral;
}

/** Playback Max per Level Meter panel, by workspace panel id. */
export function createLevelMeterTrackers() {
  /** @type {Map<string, { single: any, channels: any }>} */
  const byPanel = new Map();
  return {
    /** @param {string} panelId */
    get(panelId) {
      let trackers = byPanel.get(panelId);
      if (!trackers) {
        trackers = {
          single: createPlaybackMaxTracker(),
          channels: createChannelPlaybackMaxTracker(),
        };
        byPanel.set(panelId, trackers);
      }
      return trackers;
    },
    /**
     * Forgets panels that are no longer shown, as an unmounted panel forgets its own.
     * @param {string[]} panelIds
     */
    keep(panelIds) {
      const shown = new Set(panelIds);
      for (const panelId of byPanel.keys()) if (!shown.has(panelId)) byPanel.delete(panelId);
    },
  };
}

/**
 * Advances a panel's Playback Max by one displayed frame and returns what its bars read out.
 * Call for every displayed frame, sent or not, as the desktop hooks run.
 * @param {{ panelControls: any, displayAudio: any, peakLabelContext: any, livePlayback?: any, snapshotPlaybackMax?: (mode: string) => any, trackers: { single: any, channels: any } }} frame
 * @returns {number[]}
 */
export function levelMeterReadings({
  panelControls,
  displayAudio,
  peakLabelContext,
  trackers,
  snapshotPlaybackMax,
  livePlayback,
}) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const mode = controls.levelMeterMode;
  const { readout } = readLevelMeterChoices(controls);
  const showMax = readout === "playbackMax";
  const isRms = mode === "rms";
  const isPeakFamily = isRms || mode === "peak";
  const channels = getPeakChannels(displayAudio, peakLabelContext, isRms ? "rmsDb" : "peakDb");
  const nowMs = Date.now();
  const live = isPeakFamily ? undefined : displayAudio?.[mode];
  if (snapshotPlaybackMax || livePlayback) {
    const max = showMax
      ? snapshotPlaybackMax
        ? snapshotPlaybackMax(mode)
        : livePlayback.tracker?.playbackMax
      : null;
    if (!isPeakFamily) return [max ?? live];
    return levelMeterChannelReadouts(
      readout,
      channels,
      max ?? [],
      displayAudio?.truePeakMaxByChannel,
      displayAudio?.samplePeakMaxByChannel
    );
  }
  const playbackMax = updatePlaybackMax(trackers.single, {
    enabled: !isPeakFamily && showMax,
    mode,
    audible: hasPlaybackSignal(displayAudio?.peakDb),
    value: live,
    nowMs,
  });
  const channelMax = updateChannelPlaybackMax(trackers.channels, {
    enabled: isPeakFamily && showMax,
    mode,
    values: channels.map((channel) => channel.valueDb),
    nowMs,
  });
  if (!isPeakFamily) return [showMax ? playbackMax : live];
  return levelMeterChannelReadouts(
    readout,
    channels,
    channelMax,
    displayAudio?.truePeakMaxByChannel,
    displayAudio?.samplePeakMaxByChannel
  );
}

/**
 * A Level Meter panel's PanelData for the display.
 * @param {{ generation: number, panel: number, display?: import("./deviceDisplay.js").DeviceDisplay, envelope?: (number|null)[], decayAgeMs?: number[], panelControls: any, displayAudio: any, profileDocument?: any, readings: number[] }} input `readings` from `levelMeterReadings`
 */
export function buildDeviceLevelMeter({
  generation,
  panel,
  panelControls,
  envelope: checkpoint,
  decayAgeMs = [],
  displayAudio,
  profileDocument = null,
  readings: allReadings,
  display = DEFAULT_DISPLAY,
}) {
  const maxChannels = displayChannels(display, "levelMeter");
  const readings =
    allReadings.length > maxChannels ? allReadings.slice(0, maxChannels) : allReadings;
  const envelope =
    checkpoint && checkpoint.length > maxChannels * 3
      ? checkpoint.slice(0, maxChannels * 3)
      : checkpoint;
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const mode = controls.levelMeterMode;
  const { readout, axisMarker } = readLevelMeterChoices(controls);
  const loudness = mode === "momentary" || mode === "shortTerm";
  const truePeakMarker =
    axisMarker === "truePeakMax" || (axisMarker === "readout" && readout === "truePeakMax");
  const value = levelMeterAxisValue(axisMarker, readings, displayAudio?.tpMax);
  const usesProfile = truePeakMarker || loudness;
  const status = usesProfile
    ? levelMeterMarkerStatus(profileDocument, truePeakMarker ? "truePeak" : mode, value)
    : undefined;
  const marker = Number.isFinite(value) && fmtMetric(value) !== "-";
  const across = ["left-to-right", "right-to-left"].includes(controls.levelMeterOrientation);
  const replaced =
    loudness && marker && (!across || controls.levelMeterAxisMarkerByMode[mode] === "readout");

  return {
    type: "panelData",
    generation,
    panel,
    data: {
      ...(mode === "peak" && envelope ? { peakEnvelope: envelope } : {}),
      ...(mode === "peak" && envelope?.length && decayAgeMs.some((age) => age > 0)
        ? { decayAgeMs: decayAgeMs.slice(0, envelope.length / 3) }
        : {}),
      readouts: readings.map((reading) => (replaced ? "" : fmtMetric(reading))),
      ...(marker
        ? {
            markerValue: value,
            markerText: fmtMetric(value),
            markerColor: markerColor(status, Boolean(profileDocument)),
          }
        : {}),
    },
    curves: {},
  };
}
