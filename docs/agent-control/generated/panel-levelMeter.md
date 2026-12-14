<!-- Generated from the Agent Control schema builders by src/agentControl/publicSurfaceDocs.test.js.
     Do not edit by hand; run `npm run docs:agent-control` after changing the public surface. -->

# Level Meter — Public Controls

Module id `levelMeter`. Rendered against panel-control defaults and the assumed stereo
topology PLVS reports before a device is known; channel choices widen with the real topology.

## Defaults

```json
{
  "mode": "peak",
  "maxHold": "off",
  "release": "medium",
  "orientation": "bottom-to-top",
  "playbackMax": false,
  "floatingValue": false,
  "tpMaxMarker": false,
  "readoutByMode": {},
  "axisMarkerByMode": {},
  "barColors": "gradient",
  "peakThresholdsDbfs": {
    "warning": -6,
    "critical": -1
  },
  "rmsThresholdsDbfs": {
    "warning": -18,
    "critical": -9
  },
  "levelRangeDbfs": {
    "min": -60,
    "max": 3
  },
  "loudnessRangeLufs": {
    "min": -64,
    "max": 0
  }
}
```

## Fields

| Field | Type | Unit | Default | Allowed | In the default state |
| --- | --- | --- | --- | --- | --- |
| `orientation` | string | - | `"bottom-to-top"` | "left-to-right", "right-to-left", "top-to-bottom", "bottom-to-top" | active |
| `mode` | string | - | `"peak"` | "peak", "rms", "momentary", "shortTerm" | active |
| `release` | string | - | `"medium"` | "slow", "medium", "fast" | active |
| `maxHold` | string | - | `"off"` | "off", "decay", "hold" | active |
| `playbackMax` | boolean | - | `false` | - | inactive (peakMode) |
| `floatingValue` | boolean | - | `false` | - | inactive (nonLoudnessMode) |
| `tpMaxMarker` | boolean | - | `false` | - | active |
| `readoutByMode` | object | - | - | - | active |
| `readoutByMode.peak` | string | - | - | "live", "samplePeakMax", "truePeakMax", "playbackMax" | - |
| `readoutByMode.rms` | string | - | - | "live", "playbackMax" | - |
| `readoutByMode.momentary` | string | - | - | "live", "playbackMax" | - |
| `readoutByMode.shortTerm` | string | - | - | "live", "playbackMax" | - |
| `axisMarkerByMode` | object | - | - | - | active |
| `axisMarkerByMode.peak` | string | - | - | "off", "readout", "truePeakMax" | - |
| `axisMarkerByMode.rms` | string | - | - | "off", "readout" | - |
| `axisMarkerByMode.momentary` | string | - | - | "off", "readout" | - |
| `axisMarkerByMode.shortTerm` | string | - | - | "off", "readout" | - |
| `barColors` | string | - | `"gradient"` | "gradient", "levelZones" | active |
| `peakThresholdsDbfs` | object | dBFS | - | requires warning, critical; warning <= critical | inactive (gradientBarColors) |
| `peakThresholdsDbfs.warning` | integer | - | - | -60 to 3 | - |
| `peakThresholdsDbfs.critical` | integer | - | - | -60 to 3 | - |
| `rmsThresholdsDbfs` | object | dBFS | - | requires warning, critical; warning <= critical | inactive (nonRmsMode) |
| `rmsThresholdsDbfs.warning` | integer | - | - | -60 to 3 | - |
| `rmsThresholdsDbfs.critical` | integer | - | - | -60 to 3 | - |
| `levelRangeDbfs` | object | dBFS | - | requires min, max; min < max; span >= 12 | active |
| `levelRangeDbfs.min` | number | - | - | -60 to 3 | - |
| `levelRangeDbfs.max` | number | - | - | -60 to 3 | - |
| `loudnessRangeLufs` | object | LUFS | - | requires min, max; min < max; span >= 12 | inactive (levelMode) |
| `loudnessRangeLufs.min` | number | - | - | -64 to 0 | - |
| `loudnessRangeLufs.max` | number | - | - | -64 to 0 | - |

The last column is this field's availability while every control sits at its default. A field
reported inactive still accepts a patch; the result carries a `currentlyInactive` warning.
