# Panel Control

Panel Control reads and changes one live panel's public controls. Revision, dry run, the success
result and shared error codes follow the common contract in [`../user/cli.md`](../user/cli.md); this page
covers what is specific to panels. Fields, types, units, defaults and bounds for each module are
generated from the schema in `generated/panel-<module>.md`.

## Describe and inspect

`panel.describe` returns one live panel's complete public controls and its dynamic schema,
including constraints that depend on the current channel topology or Loudness Profile state. Schema
fields carry machine-readable constraints plus public `title`, `description`, and `unit` metadata.
They do not expose UI details such as widget type, CSS ordering, ARIA labels, React callbacks, or
commit-on-release behavior.

The schema is a deliberately small PLVS format inspired by JSON Schema, not a claim of full JSON
Schema compatibility. It describes:

- scalar and object types, defaults, numeric bounds, enum choices, titles, descriptions, and units;
- dynamic choices derived from current Loudness Profile and channel-topology state;
- current `effective` state and a stable `inactiveReason` for stored-but-dormant controls;
- `patchMode: "replace"` for atomic objects and arrays, or `patchMode: "merge"` for nested partial
  patches such as `threeD` in Spectrogram and Spatial Scope, or `metrics` in Stats;
- relational constraints such as ordered ranges, minimum spans, or a required included value; an
  `ordered` constraint is strict (`lower < upper`) unless it carries `inclusive: true`, in which
  case equality is allowed.

Dynamic choices list only currently valid values. Before a device topology is known, PLVS exposes
an assumed stereo L/R topology, and channel schemas report `channelTopology.status` as `assumed` or
`detected`.

`app.inspect` returns panels as an array in `panelOrder`. Each entry contains `id`, `moduleId`,
`title`, `pinned`, complete public `controls`, effective read-only `axes`, and module-specific
`analysis` — the same panel shape a successful update returns, without the schema.

## Update and reset

`panel.rename` takes an existing `panelId` and a nonblank `title`. `panel.resetTitle` removes
the override. Both require the expected revision, call the Workspace rename action and wait
for persistence on change. The result includes `changed`, `panelId`, `revision` and the trimmed
`customTitle` or null. Inspect again for the resolved display name.

The input to `panel update` is a direct public-control patch, with no `controls` wrapper. The API
exposes a small module-specific control object, not the application's internal flat
`panelControlsById` record. Unknown fields, invalid types, invalid enum values, and out-of-range
values are errors; nothing is silently clamped, repaired, or substituted. Nested values such as
ranges are replaced atomically unless the module section below says the object supports merging.

An effective change marks the active Preset dirty. The success `state` contains `panel` (the
complete resulting panel) and `preset` (`activeId`, which may be null, and `dirty`). A no-op also
does not rebuild an analysis request.

`panel reset` matches the Reset button in the panel settings header: it restores the panel's public
controls, its axis-link flags, and its dormant local ranges. It never changes shared Workspace axis
values, removes the panel, changes the active Loudness Profile, or clears measured history and
maxima. Transient chart actions — clearing Max Hold, TP Max, or all measurements — are not Panel
Control at all.

## Paced changes

Updates accept `--steps` and `--duration-ms` to apply a change as evenly spaced steps for a
recording; see [Axis Control](axes.md#paced-changes) for the rules, which are shared.

## Slow Trace

`panel hold-slow --panel-id --duration-ms <100..10000>` presses and holds Slow Trace on a Spectrum, or
on a Vectorscope in Lissajous mode, for the given time, then releases it, through the same handlers
as pressing and holding the chart. It is `controlUnavailable` in a Snapshot or another mode, leaves
the revision unchanged, and keeps the command queue busy while it holds.

## Pin

`panel pin --panel-id` and `panel unpin --panel-id` press the panel header's Pin button. Pin locks
the size the panel is rendered at when the command runs, so it takes no size: set the size with
`workspace apply` first, then pin. Only the rendered tab of a Workspace slot can be pinned, as only
it shows the button; another tab, or a panel in Dock, is `controlUnavailable`. A panel already in
the requested state returns `changed: false` without touching the layout. A real change advances
the revision once, is persisted before the command returns, and reports
`{ revision, changed, panelId, pinned }`. `app.inspect` reports each panel's `pinned` state.

## Errors and warnings

Panel-specific error codes are `panelNotFound` and `invalidControls`. The issues inside
`invalidControls` are `unknownControl`, `invalidType`, `invalidEnum`, `outOfRange`, and
`controlUnavailable`.

A stored control may be temporarily ineffective because of another control. Updating it is still
valid, so an agent can preconfigure a later mode. If a field the patch touches remains ineffective
in the final state, the result carries a `currentlyInactive` warning. Warnings are computed from the
final state and only for touched fields: changing a dormant field in the same patch that activates
it does not warn.

That differs from an option that is currently unavailable. Submitting such a value fails with
`controlUnavailable` rather than succeeding with a warning.

## Axes and analysis

Panels report effective axis state as `{ "linked": true, "source": "workspace", "writable": false }`,
where `source` is `workspace` or `panel`. Axes are read-only here and writable through
[`axes.md`](axes.md).

Where a module requests analysis, the panel reports it as `active`, `waitingForChannels`, or
`notRequested`/`inactive`. A Spectrum, Spectrogram, Vectorscope, or Stereo Map panel whose
`channel` or `channelPair` names channels the current source lacks keeps that value in `controls`
and reports the selection it analyses meanwhile as `effectiveChannel` or `effectiveChannelPair`:

```json
{ "status": "waitingForChannels", "effectiveChannel": { "type": "pair", "x": 0, "y": 1 } }
```

The saved selection returns on its own once a source has those channels. Request families have no count cap: identical request keys share one
request, every distinct valid key is sent to the backend, and Dock requests are deduplicated with
matching Workspace requests or appended, never evicting one. There is therefore no `overCap`,
request priority, or allocation warning. A dry run computes the expected request and status without
creating it or allocating history.

Two modules drive a shared global analysis instead of a keyed request. They report the panel's own
demand separately from the application-wide effect:

```json
{ "requestedByPanel": true, "runtime": "active" }
```

`requestedByPanel: false` with `runtime: "active"` is valid — another panel is the requester.
Starting or stopping the shared runtime by editing a panel produces no warning, and a dry run
previews both values without starting or stopping anything.

## Orientation

Level Meter orientation describes increasing level; Loudness, Waveform, and Spectrogram orientation
describes live history motion, with new data entering from the opposite edge. It is stored per panel and does not change analysis
requests, time/value ranges, or the selected timestamp. Spectrogram stores its Heatmap direction
while Lines or Surface is active; the field is then ineffective and does not alter the 3D camera.
Dock exposes the same semantics. Supported values and defaults are generated from the schema.

## Modules

### Level Meter

Spectrum, Stereo Map, Polar Level and Level Meter use `maxHold` with `off`, `decay` or `hold`. Use string modes even for former boolean switches. Spectrum uses `peakMarkers` for frequency annotations independently of Max Hold. See the [CLI migration notes](../user/cli.md).

- `release` and `maxHold` are effective only in Peak mode. Slow, Medium and Fast release at
  12, 24 and 48 dB/s for the bar. Decay lines hold for one second and then accelerate
  independently of the bar, approaching 18 dB/s until they meet the current level.

- Peak and RMS use `levelRangeDbfs`; Momentary and Short-term use `loudnessRangeLufs`. Both are
  always returned.
- `playbackMax` is effective for RMS, Momentary, and Short-term, not Peak. `floatingValue` is
  effective for Momentary and Short-term. `tpMaxMarker` is effective for Peak. `barColors` is
  always effective. `readoutByMode` and `axisMarkerByMode` are optional maps keyed by
  `peak`, `rms`, `momentary`, and `shortTerm`. A patch replaces the supplied map.
  Missing modes fall back to the existing switches, then to Live and Off if those switches are off.
  An explicit choice makes its legacy switch inactive for that mode.
  The maps let an agent configure several modes without switching between them.
  Peak readouts are `live`, `samplePeakMax`, `truePeakMax` and `playbackMax`. Changing `maxHold` leaves the readout intact.
  `peakThresholdsDbfs` is effective for Peak and `rmsThresholdsDbfs` for RMS, both
  only under `barColors: "levelZones"`; otherwise they report `gradientBarColors`.
- No panel-specific analysis status.

### Loudness

- `layers` is a complete set replacement: may be empty, no duplicates, emitted in canonical order.
- Public `reference` maps to the internal `ref` identifier. When the active Profile provides no
  reference, `reference` is omitted from both the value and the schema's options, and submitting it
  fails with `controlUnavailable`. The hidden stored preference survives, so it reappears when a
  suitable Profile is enabled; updating layers while the Profile is off must not erase it.
- Time axis: read-only here.

### Stats

- `metrics` supports merge patches: a patch may supply only `visible` or only `order`.
- `visible` is a complete set replacement of unique known IDs, may be empty, and is output sorted by
  `order`. It defaults to the first eight IDs of the canonical order.
- `order` must be a full permutation of all 15 known IDs and defaults to the canonical order.
- `settings.liveDialogueDetection` and `settings.dialogueVadEngine` control Live detection.
  `analysis.dialogueDetection.requestedByPanel` reports whether dialogue metrics are selected.
  `runtime` follows detection for the displayed source independently of that selection.

### Vectorscope

- `channelPair` takes in-range integer indices with `x < y`. Every distinct pair is valid, not only
  the UI's shortlist; reversed or invalid pairs are rejected, never swapped or clamped.
- `persistenceMs` is the 0–1000 ms Polar Sample trail duration, in 50 ms UI steps and with a 400 ms
  default. It is effective only in `polarSample`; touching it in another mode warns with reason
  `nonPolarSampleMode`.
- `maxHold` is effective only in `polarLevel`.
- Request identity is the channel pair alone; mode, Persistence, and Max Hold do not affect it. Own
  request family.

### Spectrum

- `channel` is `{ "type": "single", "ch": n }` or `{ "type": "pair", "x": n, "y": n }`, limited to
  the choices the product UI offers for the current topology.
- `view` (`combined`, `lr`, `ms`) is effective only for a channel pair.
- Request identity: channel, view, speed, and octave smoothing. Tilt, level range, peak markers, and
  Max Hold are display-only. Shares the Spectrum-like request family with Spectrogram.
- Frequency axis: read-only here.

### Spectrogram

- Channel validation and topology reporting match Spectrum.
- `mode` is `heatmap` (2D), `lines`, or `surface` (3D). `threeD` supports merge patches, and its
  fields are effective only in a 3D mode.
- `azimuthDeg` must satisfy `0 <= value < 360`; unlike the UI's drag repair, the API rejects rather
  than wraps.
- Request identity: channel and octave smoothing, plus a hidden fixed speed. Mode, tilt, dB floor,
  3D controls, and axes do not affect it. Shares the Spectrum-like request family.
- Frequency and time axes: read-only here.

### Waveform

- `amplitudeRangeDbfs` sets the symmetric display boundary in integer dBFS from -48 to 0.
  Each Workspace and Dock panel defaults to 0. The control leaves history and analysis unchanged.
- The frequency split controls are effective only while `frequencyColor` is on; a touched
  `frequencyBandsHz` warns with reason `frequencyColorOff`. Turning Frequency Color off does not warn
  about untouched stored bands.
- Each open Waveform panel requests the shared boolean `spectralWaveform` analysis, reported as
  `analysis.spectralWaveform`. Frequency Color and Centroid only affect display. Resetting controls
  keeps the request active until the last Workspace or active Dock Waveform closes.
- Time axis: read-only here.

### Stereo Map

- Channel-pair validation matches Vectorscope.
- `maxHold` is effective in every mode. Mode-specific ranges stay stored while another mode is active.
- `monoLossFloorDb` runs from -60 through -6 dB; its fixed 0 dB upper bound is not a control.
- `energyFadePercent` is the display-only **Energy Fade Strength** percentage. It previews
  continuously and does not allocate another history.
- `colorBlendPercent` is the display-only Position colour-transition width. It is effective only in
  `position`; touching it in another mode warns with reason `nonPositionMode`.
- Request identity: channel pair, speed, and octave smoothing. Modes and Energy Fade Strength share
  the same data; Color Blend does not change it either.
- Frequency axis: read-only here.

## Automatic placement

`panel.add` measures the undocked Workspace and uses the Add Panel reducer. A blocked
placement returns an opaque ID tied to the pending notice. `panel.confirmPlacement`
rechecks the notice and current geometry before unpinning. Inspect again after refusal.
`desktop.showMissing` delegates to the shared Workspace and Dock Stats action.
