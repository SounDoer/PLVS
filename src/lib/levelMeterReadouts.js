export const LEVEL_METER_MODES = ["peak", "rms", "momentary", "shortTerm"];

export const LEVEL_METER_READOUT_OPTIONS = [
  { id: "live", label: "Live" },
  { id: "samplePeakMax", label: "Sample Peak Max" },
  { id: "truePeakMax", label: "True Peak Max" },
  { id: "playbackMax", label: "Playback Max" },
];

export const LEVEL_METER_MARKER_OPTIONS = [
  { id: "off", label: "Off" },
  { id: "readout", label: "Readout" },
  { id: "truePeakMax", label: "TP Max" },
];

export const LEVEL_METER_CHOICE_FIELDS = /** @type {const} */ ([
  ["readoutByMode", "levelMeterReadoutByMode", LEVEL_METER_READOUT_OPTIONS],
  ["axisMarkerByMode", "levelMeterAxisMarkerByMode", LEVEL_METER_MARKER_OPTIONS],
]);

export function levelMeterChoiceOptions(options, mode) {
  return mode === "peak"
    ? options
    : options.filter(({ id }) => id !== "samplePeakMax" && id !== "truePeakMax");
}

export function normalizeLevelMeterChoices(value, options) {
  return Object.fromEntries(
    LEVEL_METER_MODES.filter((mode) =>
      levelMeterChoiceOptions(options, mode).some(({ id }) => id === value?.[mode])
    ).map((mode) => [mode, value[mode]])
  );
}

export function readLevelMeterChoices(controls) {
  const mode = controls.levelMeterMode;
  const peak = mode === "peak";
  const loudness = mode === "momentary" || mode === "shortTerm";
  return {
    readout:
      controls.levelMeterReadoutByMode?.[mode] ??
      (!peak && controls.levelMeterPlaybackMax ? "playbackMax" : "live"),
    axisMarker:
      controls.levelMeterAxisMarkerByMode?.[mode] ??
      (peak && controls.levelMeterTpMaxMarker
        ? "truePeakMax"
        : loudness && controls.levelMeterValueMarker
          ? "readout"
          : "off"),
  };
}

export function levelMeterLegacyInactiveReasons(controls) {
  const mode = controls.levelMeterMode;
  const peak = mode === "peak";
  const loudness = mode === "momentary" || mode === "shortTerm";
  const markerOverride = controls.levelMeterAxisMarkerByMode[mode];
  return {
    playbackMax: peak ? "peakMode" : controls.levelMeterReadoutByMode[mode] && "readoutOverride",
    floatingValue: !loudness ? "nonLoudnessMode" : markerOverride && "axisMarkerOverride",
    tpMaxMarker: !peak ? "nonPeakMode" : markerOverride && "axisMarkerOverride",
  };
}

export function levelMeterChannelReadouts(
  readout,
  channels,
  playbackMax,
  truePeakMax,
  samplePeakMax = []
) {
  return channels.map(({ valueDb }, index) => {
    if (readout === "samplePeakMax") return samplePeakMax?.[index];
    if (readout === "truePeakMax") return truePeakMax?.[index];
    if (readout === "playbackMax" && Number.isFinite(playbackMax[index])) return playbackMax[index];
    return valueDb;
  });
}

export function levelMeterAxisValue(axisMarker, readings, truePeakMax) {
  if (axisMarker === "off") return undefined;
  if (axisMarker === "truePeakMax") return truePeakMax;
  return Math.max(...readings.filter(Number.isFinite));
}
