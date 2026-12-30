# Hardware Display protocol

PLVS drives Guition ESP32-P4 touch displays over USB. Each board reports its
logical dimensions in Hello. PLVS measures and prepares the values. The display lays them out,
animates its bars and sends Header button presses back. The display receives numbers, not pixels.

**Status** · Protocol version 1. PLVS uses it only while the Hardware Display
setting is on, as described in
[Desktop development](desktop-development.md#hardware-display). The host side
is `src-tauri/src/hardware_display/` (port, framing, CBOR, handshake, heartbeats) and
`src/hardwareDisplay/` (content and actions). The display firmware lives in the separate
PLVS-Hardware project.

After a verified Hello, the selected Workbench attaches a reader to its Live
session. The reader owns its delivery credit, history cursors and Snapshot reads.
Follow Desktop shares the Workbench's layout, Profile and Live instruments.
Desktop panel clears refresh that screen even without another audio frame.
With an independent Preset the host instead resolves layout, controls, Profile
and instruments for the selected device. Only compatible indefinite Hold values
can survive a disconnect. The optional dashboard below changes only the display presentation.
File review shares the Workbench's recording and cursor. Follow Desktop also
shares Desktop's File instruments. A Preset recovers its own instruments from
the same recorded rows. While analysis appends rows, panel settings have a
separate send timer so a growing time axis cannot delay a Hold change until EOF.
The host sends the last File panel update after the frame interval, including
trackers that finished catching up after the audio publication.
Header actions still use the Workbench's guarded transport functions. The host scopes
each request and reply to its USB connection. Disconnecting releases the reader.

The desktop and the bridge share `buildStatsValues`, `loudnessProfileEvaluate`,
`levelMeterFillStops` and the Theme's CSS colours. The bridge runs in the Workbench
WebView, so a blocked WebView can still delay updates.

## Transport

```
frame   = 0x00 ‖ COBS(message ‖ crc32_le(message)) ‖ 0x00
message = one CBOR data item, the envelope below
```

- CRC-32 is the zlib/IEEE 802.3 variant (reflected; initial value and final XOR `0xFFFFFFFF`),
  appended little-endian. The ESP32-P4 ROM's `esp_rom_crc32_le(0, …)` computes the same value.
- COBS removes every `0x00` from the frame body, so `0x00` only ever separates frames. After any
  loss the receiver is back in step at the next delimiter, and loses at most the damaged frame.
  The device's USB receive path drops data silently when it overflows, which makes this matter.
- Senders write a delimiter before each frame as well as after it, so stray bytes (a boot log
  line, for example) form a damaged frame of their own instead of corrupting the next one.
  Receivers ignore empty frames and count damaged ones.
- The decoded `message ‖ crc` is at most 4096 bytes.
- The codec tests in `src-tauri/src/hardware_display/codec.rs` pin reference vectors shared with the
  firmware and its host simulator. `link_tests.rs` runs the link session against a stand-in
  display, and sends it every message the frontend builds
  (`src/hardwareDisplay/protocol/messages.contract.test.js` writes the fixture).

### Finding and opening the display

PLVS enumerates USB products with VID `303a` and PID `4001` without opening a
serial port. Opening a port may reset a board. Check the product name first, then
the selected serial number. Require the Hello to agree with both before accepting
a connection. The serial identifies a unit. The model ID selects a firmware package.

| USB product and Device label | Hello model (LCD V2 only)        |
| ---------------------------- | -------------------------------- |
| `Guition ESP32-P4 7"`        | `guition-jc1060p470c-i-w-y-lcd2` |
| `Guition ESP32-P4 10.1"`     | `guition-jc8012p4a1c-i-w-y-lcd2` |

After opening, PLVS discards everything received for 300 ms. Those bytes were sent before the
port opened: Hellos queued while nobody was reading, from a device instance the open has usually
just reset. Answering them sends Welcomes to nobody and delays the connection by seconds. With
this rule a connection takes one Hello and one Welcome, within about 1 s of opening.

Hellos also queue while PLVS itself pauses: the display gives it up after 1 s and sends one every
500 ms. PLVS ignores a Hello within 400 ms of a Welcome, so a queue of them starts one connection. On
macOS it holds a latency-critical activity while a display is connected: with its window hidden and no
capture running, App Nap otherwise stopped the link for 1 to 3 s on a busy machine.

## Envelope

Every message is a CBOR map with integer keys. Receivers ignore unknown keys at every level and
unknown message types, so adding a field does not need a new protocol version.

| Key | Name | Type | Meaning                                                    |
| --- | ---- | ---- | ---------------------------------------------------------- |
| 0   | type | uint | Message type                                               |
| 1   | seq  | uint | Per sender and connection; +1 per message                  |
| 2   | conn | uint | Connection id from Welcome; on every message after Welcome |
| 3   | body | map  | Type-specific body                                         |

A receiver drops any message whose `conn` is not the current connection's, so nothing sent before
a reconnect can act after it. The host also binds each IPC command to the connection that
created it and checks that identity when draining the worker queue. Each generation advances
its History cursor only after the previous batch reaches the queue. An unavailable reading is CBOR `null`, shown as a dash. Readings
are float32 values, encoded in the shortest lossless width. Content carries the generation of the State it belongs to, and
the display drops content of any other generation. PLVS therefore holds rows back until the State of
their generation has gone out, and drops frames sent before it: the frontend's messages can overtake
one another on their way to the link.

For a running Live view at the current position, the reader can supply retained rows
directly to the connection's scheduler before React commits. A new measurement,
replaced history, Snapshot or changed configuration takes the normal view update path.
Adjacent `History` and `PanelRows` messages of one generation share a host IPC submission
(up to eight messages). The sender dispatches as soon as the preceding submission clears.
A shared acknowledgement avoids waiting for the WebView between every panel. The link
still checks, splits and paces each message individually. USB framing is unchanged.

## Messages

| Type | Name                 | Direction      | When                                                                                 |
| ---- | -------------------- | -------------- | ------------------------------------------------------------------------------------ |
| 1    | Hello                | display → PLVS | Every 500 ms until a Welcome arrives, and only once the previous Hello has been read |
| 2    | Welcome              | PLVS → display | Reply to a Hello of a supported protocol version                                     |
| 3    | Incompatible         | PLVS → display | Reply to a Hello of another version                                                  |
| 4    | Config               | PLVS → display | After Welcome, and when the configuration changes                                    |
| 5    | State                | PLVS → display | After Welcome, and when the transport or view changes                                |
| 6    | Measure              | PLVS → display | Once per displayed frame, at most about 60 a second                                  |
| 7    | KeepAlive            | PLVS → display | After 200 ms without another message                                                 |
| 8    | Action               | display → PLVS | A Header button press                                                                |
| 9    | ActionResult         | PLVS → display | The outcome of an Action                                                             |
| 10   | DeviceStatus         | display → PLVS | Once a second; also the display's heartbeat                                          |
| 11   | History              | PLVS → display | After Welcome and each new generation (every retained row), then each new row        |
| 12   | PanelData            | PLVS → display | One heavy panel's frame, at most about 30 a second per panel                         |
| 13   | PanelRows            | PLVS → display | History rows of one panel (Spectrogram): a backfill per epoch, then each new row     |
| 14   | Part                 | PLVS → display | A piece of a message longer than a frame (Config)                                    |
| 15   | ScreenPower          | PLVS → display | Turns the backlight on or off on the current connection                              |
| 16   | FirmwareUpdate       | PLVS → display | One operation of a user-confirmed application update                                 |
| 17   | FirmwareUpdateResult | display → PLVS | Acknowledges a firmware operation on the current connection                          |
| 18   | StatsScroll          | display → PLVS | Requests a relative position for one Stats panel                                     |
| 19   | Screenshot           | PLVS → display | Requests one screenshot on the current connection                                    |
| 20   | ScreenshotChunk      | display → PLVS | A contiguous part of the requested RGB565 frame                                      |
| 21   | Goodbye              | PLVS → display | Final message when PLVS intentionally closes the display connection                  |

When PLVS quits or stops driving the display, it sends Goodbye with the current
`conn` and an empty body map. There is no acknowledgement. On receipt the display
returns to **Waiting for PLVS** (60 s until automatic screen off). Update-only
sessions and active firmware transfers ignore Goodbye.

After more than 1 s without a valid message, the display shows **Connection Lost**
(30 s until automatic screen off). This also happens if Goodbye is lost, the host
doesn't send it or older firmware ignores it. In both cases the display clears
the connection and resumes Hello.

PLVS treats the display as disconnected after 3 s without a valid message, or at once on a port error, and
reopens the port. A reconnect is a full handshake followed by the full Config and State; neither
side resumes a previous connection.

### Hello

| Key | Name                | Type               | Example                                                                                                                                  |
| --- | ------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | protocol            | uint               | `1`                                                                                                                                      |
| 1   | firmware            | text               | `"0.4.0"`                                                                                                                                |
| 2   | model               | text               | `"guition-jc1060p470c-i-w-y-lcd2"`                                                                                                       |
| 3   | deviceId            | text               | `"94:A9:90:F3:F7:78"`, the USB serial number                                                                                             |
| 4   | resolution          | [uint, uint]       | `[1024, 600]`                                                                                                                            |
| 5   | modules             | [text]             | `["levelMeter", "stats", "loudness", "spectrum", "stereo-map", "vectorscope", "spectrogram", "waveform", "spatial-scope"]`               |
| 6   | maxChannels         | uint               | `16`                                                                                                                                     |
| 7   | maxPanels           | uint               | `16`: more redraw too slowly to use (32 at 1-2 fps)                                                                                      |
| 8   | frames              | [uint, uint]       | Optional: frames received intact and damaged since boot                                                                                  |
| 9   | maxNodes            | uint               | `64`, layout nodes, panels and splits together                                                                                           |
| 10  | maxChildren         | uint               | `8`, children of one split                                                                                                               |
| 11  | maxMessage          | uint               | `65536`, bytes of the longest message it joins from Parts; absent if it cannot                                                           |
| 12  | body                | [uint, uint]       | `[784, 424]` on current firmware, the panel area below the Header, in pixels                                                             |
| 13  | gap                 | uint               | `4`, pixels between panels                                                                                                               |
| 14  | insets              | map                | `{"chart": [40, 8, 12, 22], …}`, from a panel's frame to its plot: left, top, right, bottom                                              |
| 15  | Reserved            | —                  | Unused                                                                                                                                   |
| 16  | link                | [uint, uint]       | `[200000, 12000]`, bytes a second PLVS may send, and bytes at once after a quiet spell                                                   |
| 17  | modulePanels        | map                | `{"spectrogram": 4, …}`, panels of one module it draws, where fewer than maxPanels                                                       |
| 18  | moduleChannels      | map                | `{"waveform": 16}`, channels a module draws; absent means `{"waveform": 8}`                                                              |
| 19  | insetsBare          | map                | `{"chart": [8, 8, 8, 8], …}`, the insets while Config's `axes` is false; absent if it always draws axes                                  |
| 20  | firmwareChunkBytes  | uint               | Maximum firmware chunk size in bytes, up to 2048. Absent if self-update is unavailable.                                                  |
| 23  | resetReason         | uint               | Optional ESP-IDF `esp_reset_reason_t` code for the current boot. Older hosts ignore it.                                                  |
| 26  | positionedTimeTicks | bool               | Accepts time labels with explicit positions for all three history panels.                                                                |
| 27  | approximateStats    | bool               | Renders the Measure estimate mask as an approximation mark.                                                                              |
| 28  | screenshot          | bool               | Optional support for a single RGB565 scanout request.                                                                                    |
| 29  | screenshotRotation  | uint               | Clockwise degrees from native scanout to logical orientation, required with key 28 true.                                                 |
| 30  | firmwareProtocol    | uint               | Basic firmware transfer protocol. Value 1 permits negotiation independently of the display protocol.                                     |
| 31  | ota                 | [uint, text, bool] | Running slot address, state (`initial`, `valid` or `unknown`) and verified rollback flag. An initial state does not confirm an OTA boot. |
| 32  | hardware            | [uint, uint]       | ESP32-P4 silicon revision (e.g. 302 for v3.2) and physical flash capacity in bytes.                                                      |
| 33  | dashboard           | bool               | Supports the optional Desktop dashboard in Config. Requires keys 22 and 25.                                                              |
| 34  | firmwareBuild       | text               | Optional `stable/normal`, `dev/normal` or `dev/performance`. Missing or unrecognized values leave the build unknown.                     |

The build is independent of the version at key 1. The build alone proves
neither publication nor authenticity. Keep the existing version comparison
and package checks. Check a marked image against the fresh Hello after installation.
Older hosts ignore the new field.

PLVS logs the reset reason alongside the frame counters on each connection. The same boot
can span several USB connections, so a repeated reason alone cannot explain a disconnect.
Missing means the display did not report a reason. Zero means the chip reported an unknown
cause. Preserve unfamiliar numeric codes without rejecting the handshake.

The display reports its own resolution and layout limits, and PLVS checks its layout against them
rather than assuming any one display. A display that omits keys 7, 9 or 10 is taken to allow 8
panels, 16 nodes and 4 children per split.

Keys 12 to 19 are the geometry, link budget and module limits PLVS prepares content for
(`src/hardwareDisplay/protocol/capabilities.js`, `link.rs`). Insets are keyed `chart` (Loudness, Spectrum, Stereo
Map, Spectrogram and Waveform), `meterVertical` and `meterHorizontal` (the Level Meter by its bars'
direction; PLVS uses only the insets along the bars). The optional `chartWithTopInset` in either
inset map applies to Spectrum and horizontal Loudness. Otherwise these panels use `chart`.
Firmware that omits the base insets is taken to
have the values shown, except that `modulePanels` then limits nothing and older firmware's insets
were `[40, 34, 12, 22]`, `[40, 34, 12, 28]` and `[36, 34, 12, 24]` (a title above the plot). PLVS
sizes content with `insetsBare` in place of `insets` while it sends `axes` false. A module's panels beyond
`modulePanels` keep their place in the layout and carry a `message` (Config) instead of content. PLVS
never sends slower than 20,000 bytes a second nor allows a burst below 12,000 bytes, which a frame
and the room left for other panels need.

### Welcome and Incompatible

The firmware update messages are an optional extension to protocol 1. Older hosts and displays
continue to use the same handshake.

Welcome: `0` protocol PLVS will speak, `1` a random non-zero 32-bit connection id, `2` host name
for display (`"PLVS 0.27.0"`).

Incompatible: `0` protocol PLVS speaks, `1` `"device"` or `"host"`, naming the side to update.
The display shows that instead of stale readings. With a matching USB product, serial
and Hello model, valid firmware version and compatible hardware, Hello keys 20,
30, 31 and 32 can negotiate a basic update session. A nonzero connection ID and Incompatible
key 2 equal to 1 acknowledge this session. Only KeepAlive, DeviceStatus and
firmware transfers may use it. Omit the acknowledgement to refuse the session.
Normal rendering and controls wait for a compatible handshake. Only an incompatible change increments the
protocol version; it is independent of the PLVS and firmware versions.

### Config

Config is sent rarely and its inner maps use text keys, named after PLVS's public panel controls
where one exists.

| Key | Name        | Type    | Meaning                                                                                    |
| --- | ----------- | ------- | ------------------------------------------------------------------------------------------ |
| 0   | revision    | uint    | Increments on every configuration sent                                                     |
| 1   | theme       | map     | Colour role → `0xRRGGBB`                                                                   |
| 2   | layout      | node    | Split tree filling the canvas below the Header                                             |
| 3   | panels      | [panel] | Panel instances                                                                            |
| 4   | channels    | [text]  | Channel labels in order, as the desktop charts show them (`12` for `Ch 12`)                |
| 5   | notice      | text    | Optional short Header notice                                                               |
| 6   | layoutError | text    | Sent instead of a layout the display cannot show; the display explains it below the Header |
| 7   | axes        | bool    | False while the Workbench hides axes and labels (Hide Axes & Labels); absent means true    |

A display that reports Hello key 22 (`interfaceSizing`, true) accepts optional Config key 8
(`interfaceSizes`). It is an array of seven pixel sizes from the selected Workbench's Interface
Size profile, in order: Axis, Status, Control, Dynamic Display, Metric Annotation, Metric Value,
and Control Height. Hello continues to report base geometry with a 12 px axis and 24 px
Control Height. The Header and its touch targets gain the difference from that base height.
Axis rails and tick spacing follow the requested Axis size.

#### Desktop dashboard

Hello key 33 must be true alongside Interface Sizing and Shared Typography.
Keep Hello key 12 unchanged for older hosts. Require a 4 px gap and a base
body equal to the logical resolution less 8 px horizontally and 60 vertically.
Without these capabilities omit Config keys 10–12. Without a valid key 10
the device keeps the original Header, State filename and legacy body adjustment.

Config key 10 is `[flags, barHeight, summaryHeight, labelId]`. Bit 0 hides
both bars and bit 1 selects File. No other bits are defined. The bar height
is Control Height plus 8 (32, 34, 36 or 40). Reserve zero for an absent
summary. Only File with a session or queue reserves a summary, sized as
16 + ceil(1.30 × Font S) + ceil(1.35 × Font L) px. Start with the logical
screen inset by 4 on every edge. Subtract each permanent bar and its 4 px
gap, then the summary and its 4 px gap above the plots. Do not also apply
the legacy adjustment. A local temporary reveal overlays the plots, below
any permanent summary. It never changes plot bounds or history epochs.

Key 11 is `[source, profile, preset, filename, metadata, warning, metrics]`.
The first five are single-line display strings (empty for missing fields).
The filename is a basename. Warning is a boolean, never a decoder message.
Metrics are at most ten ordered `[label, value, unit]` text triples with
whole-file values already formatted by PLVS. Key 12 optionally carries
four masks in Source, Profile, Preset, filename order. Each is null or
`[width, bytes]` in the same 24-row, 2-bit format as the legacy State
filename, up to 460 px wide. These masks preserve multilingual names.
The firmware supplies the ink. Drop masks before dropping a layout that exceeds
the message budget. No report, path or audio samples are required.

Use the first Config revision carrying a set of labels as its nonzero
connection-local labelId. Include the labels until DeviceStatus confirms
that revision or a later Config carrying them. Subsequent Configs may
reference that same set by ID. Never reuse a previous connection's labels.
State continues to carry the clock, flags and selection. In dashboard mode
Header field 2 carries the Desktop status readout, the filename and image
fields are empty and File actions are disabled. Until Config and State agree
on the source, disable actions. The host checks actual state on every request.
A pending Snapshot can have view 1 without a timestamp. Keep the Snapshot
action and use field 2 for the placeholder. The theme adds ready, live and
snapshot pairs of Surface and Border roles for the Transport pill.

With Hello key 26, Loudness, 2D Spectrogram and Waveform use the desktop adaptive
time scale at the display's plot extent. PLVS sends up to 24 labels and matching
positions in chronological order. A vertical label can contain line breaks.
The display mirrors positions for reversed axes and omits overlapping labels
without redistributing the remaining ones. Without key 26 PLVS sends the five
legacy candidates. Without positions the display uses equal spacing.

With Hello key 25 (`sharedTypography`, true) and key 22, PLVS maps the desktop Interface Size
directly to [S, S, M, M, M, L, heightS]. For example, Default sends [11, 11, 14, 14, 14, 18, 26].
These sizes are display pixels, independent of the monitor's pixel ratio.
Without negotiated dashboard support (Hello key 33), cap Control and Metric Annotation
at 17 px. Earlier firmware rejects the entire tuple if either exceeds 17 px, which also
resets the Header height. Extra Large then uses [15, 15, 17, 18, 17, 24, 32]. Use
the same Control size for the legacy filename mask.
Older displays that only support key 22 use the legacy bitmap sizes in
`src/hardwareDisplay/layout/interfaceSize.js`. Without key 22 the display uses its built-in sizes.

With Hello keys 22 and 24 (`chartStart`) both true, PLVS also sends Config key 9 for plots
with axes. This unsigned value is the absolute left inset in display pixels, including panel
padding. It follows the desktop plot start of 28, 32, 36 or 40 px from Small to Extra Large.
Both sides use that inset when sizing history and live plots. Without a valid size tuple or
an inset in the range 28–40, the display keeps the font-based rail. Hidden axes always use
the bare insets from Hello key 19.

Theme roles and the desktop colour PLVS resolves for each: `background` (`--background`), `panel`
(`--card`), `text` (`--foreground`), `mutedText` (`--muted-foreground` for ordinary ticks and secondary labels),
`annotation` (`--ui-text-annotation` for channel names, falling back to `mutedText`), `accent` (`--primary`),
`accentText` (`--primary-foreground`, falling back to `text` when omitted),
`activityLive` and `activitySnapshot` (the Live and Snapshot Indicators), `statusOk`
(`--foreground`), `statusWarn` (`--ui-stats-warning-value`) and `statusFail`
(`--ui-stats-critical-value`). The status roles follow the Stats value colours: an ok reading stays
at the foreground colour, and a pending one shares the warning colour. The display has built-in
defaults for missing roles. `feedbackSuccess`, `feedbackWarning`, and `feedbackDanger` resolve
the Workbench's `--ui-feedback-*` roles for connection and Header messages. Older firmware
ignores the extra roles. `headerSurface` resolves the desktop toolbar's `--ui-surface-panel`.
`headerStartPressed`, `headerLive`, `headerLivePressed`, `headerSnapshot`,
`headerSnapshotPressed`, and `headerClearPressed` resolve the desktop transport and neutral
button colours. The pressed roles apply while the control is touched.

Layout node: `{"panel": <id>}` or `{"split": "row" | "column", "ratios": [float…], "children":
[node…]}`. Both endpoints split the space left after gaps with float32 weights, rounding each
child to the nearest pixel within the remaining space. The last child gets the remainder.
If any weight is zero (a pin can exhaust the desktop width), the split uses equal weights.

Panel: `{"id": uint, "module": text, "title": text, "controls": map}`, and optionally `"message": text`, shown in place of the
content. `module` is the
PLVS module id. The display shows no panel titles: the plot takes their room, as the desktop's
Hide Panel Headers does. A panel of a module the display does not draw keeps its place and shows
"Not available on this display yet", so the proportions still match the desktop.

With `axes` false the display hides what the desktop's Hide Axes & Labels hides: tick and axis
labels, channel names beside meters and lanes, and Spatial Scope's speaker names. Readings, Stats
metric names, Peak Markers, the correlation rail and the grid stay. The plot takes the labels' room
(`insetsBare`).

Level Meter controls:

| Name                                          | Type          | Meaning                                                                       |
| --------------------------------------------- | ------------- | ----------------------------------------------------------------------------- |
| `orientation`                                 | text          | As the public control, in all four directions                                 |
| `mode`                                        | text          | `peak`, `rms`, `momentary` or `shortTerm`                                     |
| `range`                                       | {min, max}    | The active mode's range                                                       |
| `fillKind`                                    | text          | `gradient` (interpolated) or `zones` (hard steps)                             |
| `fill`                                        | [{db, color}] | Bar colours from `levelMeterFillStops`; `db: null` is the bottom of the range |
| `readoutColor`                                | rgb           | The number on each bar                                                        |
| `releaseDb`                                   | uint          | Optional Peak fall speed in dB/s, 12, 24 (default) or 48                      |
| `holdNeutral`                                 | bool          | Max Hold uses marker colour 1 with a Profile, otherwise colour 0              |
| `markerColors`                                | [rgb]         | The scale marker's colours, by PanelData `markerColor`                        |
| `playbackMax`, `floatingValue`, `tpMaxMarker` | bool          | As the public controls                                                        |

Stats controls: `metrics`, the visible stat ids in display order, `columns`, a column count
or `null` for automatic, and optional `watched`, the displayed stat ids with rules in the
active Loudness Profile. Labels, units and decimals come from the stat table, which the display
embeds.
In Follow Desktop, Stats PanelData carries `statsViewport: [configRevision, firstRow, rowCount, progress, extent]`.
Each screen maps the shared progress (0–1000) onto its own overflow. Even if the desktop shows
every row (extent 1000), retain progress so the display can still reach the last metric and the
desktop can restore the same position after resizing. The other row fields describe the desktop
for older displays.

Independent views omit the desktop viewport and ignore StatsScroll.

The optional unsigned `statsTouch` field in the same map enables touch scrolling. It starts at
zero and echoes the last accepted StatsScroll serial for that panel and Config. Without the field
the display only follows the desktop. StatsScroll uses unsigned keys 0 (Config revision), 1 (panel
id), 2 (progress, 0–1000) and 3 (increasing nonzero 32-bit serial). Accept only a current
connection, revision and Stats panel with matching metric order. A repeated serial must not move
the desktop again. A display can update immediately and ignore older echoes while waiting for
its serial. Retry a lost request with the same serial and resume following desktop updates after
a bounded timeout. No Header action or ActionResult is involved.

Loudness controls:

| Name            | Type                              | Meaning                                                                                    |
| --------------- | --------------------------------- | ------------------------------------------------------------------------------------------ |
| `orientation`   | text                              | As the public control, in all four directions                                              |
| `range`         | {min, max}                        | The y range, LUFS                                                                          |
| `layers`        | [text]                            | Visible layers: `momentary`, `shortTerm`, `ref`                                            |
| `windowSec`     | float                             | The window the desktop panel shows, after its linked time viewport (`resolveAxisViewport`) |
| `offsetSec`     | float                             | How far that window is scrolled back from the live end; the display ends its window there  |
| `timePositions` | [uint]                            | Optional positions from oldest (0) to newest (65535), one per time label                   |
| `timeTicks`     | [text]                            | Time-axis label candidates for that window, oldest first                                   |
| `reference`     | float or null                     | The active Loudness Profile's reference, LUFS; `null` when the Profile is Off              |
| `colors`        | {momentary, shortTerm, reference} | Trace and reference colours, resolved from the panel's Theme tokens                        |

Optional `momentaryBands` and `shortTermBands` contain up to five `[startFraction, rgb]` pairs
each. They start at fraction 0, the top of the value range, and describe the resolved desktop
Loudness Profile colours down to the bottom of the range. When absent the trace uses its base colour.

Spectrum controls; the curves themselves travel as PanelData:

| Name        | Type                 | Meaning                                                                                  |
| ----------- | -------------------- | ---------------------------------------------------------------------------------------- |
| `range`     | {min, max}           | The level range, dB                                                                      |
| `freqRange` | {min, max}           | The frequency range, Hz, after the panel's linked frequency viewport                     |
| `colors`    | {primary, secondary} | Line and fill colours from the panel's Theme tokens, the Snapshot variants in a Snapshot |

Stereo Map controls; each band's value and colour travel as PanelData:

| Name          | Type       | Meaning                                                                       |
| ------------- | ---------- | ----------------------------------------------------------------------------- |
| `mode`        | text       | `position`, `correlation`, `monoLossDb` or `msRatioDb`                        |
| `range`       | {min, max} | The mode's value range (`stereoMapRangeForMode`): ±1, or dB from the settings |
| `freqRange`   | {min, max} | The frequency range, Hz, after the panel's linked frequency viewport          |
| `fillOpacity` | float      | The fill's opacity relative to the line's (`CHART_FILL_OPACITY`, 0.16)        |
| `hold`        | bool       | Whether the Max Hold lines are shown                                          |
| `colors`      | {primary}  | The Max Hold lines' colour                                                    |

Vectorscope controls: `mode` (`lissajous`, `polarSample` or `polarLevel`) and `colors` {`trace`,
`guides`, `correlationCritical`, `correlationWarning`, `correlationSafe`}, the trace's Snapshot
variant in a Snapshot.

Spatial Scope controls: `colors` {`primary`, `secondary`, `grid`, `axisLabel`}: the main and upper
beds' colours (`--primary` and the Theme's `core.secondaryData`, the Snapshot variants in a
Snapshot), the rings' (`data.grid`) and the labels', and `band`, `bandB`, the two beds' Frequency
Bands fills (`--ui-spectrum-primary` and `--ui-spectrum-secondary`, the beds' Snapshot colours in a
Snapshot), drawn at `fillOpacity` (`CHART_FILL_OPACITY`, 0.16). The view, the camera, Energy Centers
and Frequency Bands are in the geometry PLVS sends.

Spectrogram controls; the rows themselves travel as PanelRows, the same rows in every mode:

| Name                                                   | Type              | Meaning                                                                    |
| ------------------------------------------------------ | ----------------- | -------------------------------------------------------------------------- |
| `mode`                                                 | text              | `heatmap`, `lines` or `surface`                                            |
| `orientation`                                          | text              | 2D only, in all four directions                                            |
| `windowSec`, `offsetSec`, `timeTicks`, `timePositions` |                   | As the Loudness panel's                                                    |
| `freqRange`                                            | {min, max}        | After the linked frequency viewport                                        |
| `dbFloor`                                              | float             | The panel's dB floor: a 3D height is `(dB − floor) / (max − floor)`        |
| `dbScale`                                              | {min, max}        | The rows' colour-step scale, `SPECTROGRAM_DB_MIN` and `SPECTROGRAM_DB_MAX` |
| `colorize`                                             | bool              | 3D: the colour ramp, or the monochrome inks                                |
| `heightGain`, `azimuthDeg`, `elevationDeg`             | float             | The 3D view, as the panel's controls                                       |
| `colors`                                               | {ink, surfaceInk} | The Theme's monochrome Lines and Surface inks                              |

The display draws the 3D modes as the desktop's waterfall (`useSpectrogram3dCanvas`): rows kept one
per absolute-time bucket (whole 40 ms periods, at most one bucket per ridge), plus the newest row,
each ridge at its own time; heights converted from the rows' colour steps; Surface smoothed along
frequency and time as the desktop's Surface and sunk into the floor at the oldest end, closed down
to the floor line at its edges. It draws Lines without anti-aliasing and Surface behind a floating
horizon rather than as a mesh, without anti-aliasing. `floorGrid` draws the floor and its axis names
(`colors.floorGrid`, `colors.axisLabel`). In a Snapshot the selected ridge takes `colors.selection`. A full-screen 3D
scene redraws at about 7–8 frames a second: building it on the other core made the panel lose
sync (PSRAM bandwidth), so it is built between redraws.

Waveform controls: `orientation` (all four time directions),
`windowSec`, `offsetSec`, `timeTicks` and `timePositions` as the Loudness panel's, `frequencyColor` and `centroid`,
whether each is on, and `colors` {`trace`, `centroid`}, the trace's Snapshot variant in a Snapshot.
Lanes follow the Config's `channels`. The envelope travels as PanelRows. An optional
`amplitudeLabel` is the signed integer boundary in dBFS as text, from `-48` to `-1`.
At 0 dBFS PLVS omits it. The display places it at the positive edge when the lane has room.

Axis ticks: panels with a value or frequency axis (Level Meter, Loudness, Spectrum, Stereo Map,
Spectrogram) carry `valueTicks` and `freqTicks`, each `[{v, label}]`. PLVS generates candidates
for the effective range and nominal plot length with the shared scale builders. The display
measures its own text and fits labels to the actual plot at layout time. Frequency ticks
reserve the first and last entries for range boundaries. Interior candidates travel in
priority order so a minor label cannot displace a major one. Label visibility
does not change the grid. Peak and RMS Level Meter and the Stereo Map dB modes prioritize 0 dB.
Stereo Map's Position and Correlation modes show labels as a group. An empty label preserves
its tick value and position. Each tick list is limited to 24 entries. Without ticks, the display
falls back to fixed steps. Time-axis labels retain their positions in the shared window; the
display fits them to the plot it draws.

Grid: while a Loudness, Spectrum or Stereo Map panel's Grid is on, its controls carry `grid`,
`{values: [float…], freqs: [float…]}`, and `colors.grid`. Lines sit at interior device ticks,
including ticks with hidden labels. Loudness omits the exact value of a visible reference.
With axes shown, the display also drops each Loudness grid line whose label does not fit
after reserving the in-range reference label first, followed by the endpoints. The display
draws the grid under the fills.

History panels (Loudness, Spectrogram, Waveform) follow the desktop's window, including a
scroll-back from the live end (`src/hardwareDisplay/panels/historyWindow.js`). The window and offset are
whole history rows (100 ms), as `getHistoryViewport` takes them. The desktop also clamps the
offset so its window never starts before the oldest row; the display takes the offset as set, so
after a Clear while scrolled back it shows an empty stretch until the history is long enough. The
Loudness chart ends its window `offsetSec` before the newest History row. Spectrogram and Waveform
rows are chosen by PLVS for that window: Spectrogram rows up to the meter-history row the window
ends at (`spectrogramTimeWindow`), Waveform buckets from the same time viewport as the desktop.
File Mode uses clamped windows and absolute media labels from the desktop history functions.
Loudness uses the optional `fileSpanMs` to scale actual row times over the selected File window.
A Spectrogram with optional `fileSpanMs` in Config places its rows at milliseconds relative to the
start of that fixed window. Without it, the window advances as new rows arrive.
File windows include both millisecond endpoints. A reduced backfill preserves both ends
when at least two columns fit and the newest row when only one fits. A change in plot width
starts a fresh backfill even when the panel size stays fixed. An empty selection starts a new epoch
with a palette and zero rows so the display clears the previous image.

PLVS uses the chosen Workspace layout (`src/hardwareDisplay/layout/layout.js`). Each leaf
shows its active tab with its own controls and title. Follow Desktop respects
fullscreen. A saved Preset uses its saved layout, independent of Desktop's Dock
and temporary fullscreen state. Both use desktop split sizing in the window's
pixel space for pinned panels. A view switch installs Config before new panel
data. Desktop edits are coalesced for about 0.25 s during a divider drag.

### Part

A message longer than one frame, in pieces: `0` id, the same in every piece, `1` index from 0, `2`
count, `3` bytes. The pieces joined in order are one whole message, envelope included. Only Config
grows that long (from about ten panels). PLVS sends the pieces in order, nothing between them, at
the pace of the link's budget; the display starts over at index 0 and drops a set with a piece
missing. When the message is longer than the display's `maxMessage`, PLVS sends a Config with
`layoutError` instead.

### State

| Key | Name               | Type | Meaning                                                                           |
| --- | ------------------ | ---- | --------------------------------------------------------------------------------- |
| 0   | generation         | uint | Increments on Clear, a source change and a new history; a Snapshot keeps it       |
| 1   | running            | bool | Transport running                                                                 |
| 2   | elapsedMs          | uint | Transport duration when sent; while running the display adds its own elapsed time |
| 3   | view               | uint | 0 Live, 1 Snapshot                                                                |
| 5   | snapshotMs         | uint | The Snapshot's position, shown in place of the running clock                      |
| 7   | header             | map  | Optional Header presentation. Older senders omit it and the display shows Live    |
| 8   | selectionPositions | map  | Snapshot cursor positions scoped to a Config revision                             |
| 9   | stateRevision      | uint | Optional nonzero uint32 identifying this State on the current connection          |

A State revision can advance without changing the measurement generation, for example
on Stop or when leaving a Snapshot. A refresh of the same State keeps its revision
and updates the clock. Older hosts omit key 9 and older displays ignore it.

In field 8, key 0 identifies the Config revision. Keys 1 through 32 are panel slots.
Values 1 through 1000001 span the plot from oldest to newest in millionths of its
width or height. Values 0 and 1000002 request the older and newer edge hints.
A missing slot, missing map, mismatched Config revision or Live view hides the cursor.
The host projects the original selection time separately for each panel and resends
State after a Snapshot layout change. The display applies orientation and pixel rounding.
Desktop and firmware must both implement field 8 for cursor display.

The Header map uses integer keys: `0` File mode (bool), `1` displayed filename (text, up to
223 UTF-8 bytes), `2` status (text), `3` numeric readout (text), `4` transport busy (bool),
`5` Clear available (bool), `6` warning status (bool), and `7` filename is a placeholder (bool,
false when omitted). Empty text omits that field visually.
Status and numeric text have budgets of 39 and 31 UTF-8 bytes respectively. File mode uses the
selected Workbench's displayed file, and shows duration, analysis progress, or the selected
position. Live shows the clock as `HH:MM:SS`. The dashboard returns to Ready after Stop. The legacy Header holds the elapsed time. A new
generation blanks every reading until a Measure of that generation arrives, so readings from
before a Clear never reappear, even when a frame was already on its way.

### Measure

| Key | Name             | Type                     | Meaning                                                                          |
| --- | ---------------- | ------------------------ | -------------------------------------------------------------------------------- |
| 0   | generation       | uint                     | The display drops a Measure of any other generation                              |
| 1   | peak             | [float or null]          | Per-channel Peak, dBFS, for the first `maxChannels` channels                     |
| 2   | rms              | [float or null]          | Per-channel RMS, dBFS, for the first `maxChannels` channels                      |
| 3   | stats            | map uint → float or null | Every stat by id                                                                 |
| 4   | status           | map uint → uint          | Loudness Profile status of judged stats only: 0 pending, 1 ok, 2 warn, 3 fail    |
| 5   | panels           | map uint → map           | Reserved, empty: per-panel values travel as PanelData                            |
| 6   | dialogueActive   | bool                     | Speech activity in the displayed frame; omitted means inactive                   |
| 7   | hiddenStats      | uint                     | Optional 16-bit mask, one bit per stat id, for values hidden in Stats only       |
| 8   | dialogueOff      | bool                     | Optional. True when Dialogue Detection is disabled for the displayed source.     |
| 9   | approximateStats | uint                     | Optional 16-bit mask, one bit per estimated stat id. Omission resets it to zero. |

When disabled, PLVS sends null for Stats IDs 9–12, omits their Profile statuses
and sends false for activity. Updated displays show **Off** without units or
an activity dot. Older displays ignore key 8 and show dashes. An absent key
keeps the previous behaviour, including when connected to an older host.
Neither inactivity nor a missing reading implies disabled detection.

PLVS sends what this Workbench displays, so a Snapshot sends the Snapshot's readings, and PanelData
from the frozen history. A Snapshot sends no new rows; on return to Live the rows since follow. History
panels scrolled back mark their newest edge, as the desktop does. History
panels draw a dashed selection line at their assigned position in `colors.selection`. While
stopped, or in a Snapshot, PLVS repeats the last Measure and PanelData every second. A 2-channel Measure is about
120 bytes, roughly 7 KiB/s at 60 a second.

### History

Loudness history rows, the same 10 Hz rows the desktop Loudness panel draws (`HIST_SAMPLE_SEC`).

| Key | Name       | Type  | Meaning                                                                                                              |
| --- | ---------- | ----- | -------------------------------------------------------------------------------------------------------------------- |
| 0   | generation | uint  | The display drops History of any other generation                                                                    |
| 1   | start      | uint  | Sequence number of the first row                                                                                     |
| 2   | momentary  | bytes | One little-endian int16 per row: hundredths of an LU; `-32768` is unavailable                                        |
| 3   | shortTerm  | bytes | The same for Short-term; as many rows as `momentary`                                                                 |
| 4   | firstMs    | uint  | Optional first row timestamp in milliseconds, modulo 2³². Subsequent rows advance by 100 ms unless key 5 is present. |
| 5   | times      | bytes | For irregular chunks, one little-endian uint32 millisecond timestamp per row, including the first.                   |

Sequence numbers are the history's lifetime row numbers (`retainedStartSequence`), which keep
counting as old rows expire. The display advances in whole columns by timestamp. Without key 4 the first timestamp defaults to (start + 1) × 100 ms.
After Welcome and whenever the generation changes, PLVS sends every retained row this Workbench displays,
then each new row as it arrives. The link splits rows into messages of at most 800 rows (480 for irregular batches) and sends
them, with PanelRows, whenever the byte budget holds 4 KB, below what the display reliably
receives, because its USB receive path drops overflow silently. Four hours of history arrive in
about three seconds. Pacing by bytes rather than by message lets short rows go out together: one
message per 15 ms capped a heavy layout (five Spectrograms and a 12-channel Waveform) at about
66 messages a second, so its queue grew while capture ran and the display kept scrolling for
minutes after Stop.

The display keeps four hours of rows, the desktop's longest retention, and forgets them on a new
generation. Rows between the ones it holds and new ones are stored as unavailable.

### PanelData

What one panel draws for one frame, for panels whose frames are too large to share a Measure.
PLVS sends at most about 30 a second per panel, the display's useful redraw rate, and the display
keeps the latest per panel.

| Key | Name       | Type | Meaning                                                    |
| --- | ---------- | ---- | ---------------------------------------------------------- |
| 0   | generation | uint | The display drops PanelData of any other generation        |
| 1   | panel      | uint | The panel id from Config                                   |
| 2   | data       | map  | Text keys, by module; an absent map leaves the panel empty |

Values are one byte each over the panel's visible range: `0` is the range's minimum, `254` its
maximum, so that a frame is about half the size of int16 values and several heavy panels fit the
link together (PLVS-Hardware experiment 04, "Heavy panels").

A frame with `message` (text) shows it in place of the panel's content: no data at a Snapshot's time, or
a mono source for Stereo Map.

Level Meter data, sent in Snapshots too. The bars follow Measure.

| Name          | Type   | Meaning                                                                                     |
| ------------- | ------ | ------------------------------------------------------------------------------------------- |
| `readouts`    | [text] | The number on each bar, as the desktop words it, Playback Max included; empty shows none    |
| `markerValue` | float  | Where the marker stands on the scale (TP Max or the floating value); absent means no marker |
| `markerText`  | text   | The marker's text                                                                           |
| `markerColor` | uint   | Index into `markerColors`: legacy accent, neutral (including no Profile), warning, critical |

The desktop limits readouts and envelope triples to the smaller of `maxChannels` and
`moduleChannels["levelMeter"]` when the display advertises both.
The Readout marker follows those channels. TP Max still covers all channels.

Peak panels may also send `peakEnvelope`, a flat array of triples in channel order:
bar dBFS, held dBFS, remaining hold time in milliseconds. A null level means no value.
A time of -1 holds indefinitely, zero releases immediately. An empty array selects direct
display of a historical reading. Absent checkpoints leave the bar driven by Measure alone.

The display takes a higher Sample Peak immediately and falls at `releaseDb` using elapsed
time. Checkpoints recover peaks between Measure updates and synchronize the hold state after
a click or reconnect. A timed line holds for 1000 ms and falls independently of the bar.
After expiry its speed is 18 × tanh(t / 500) dB/s, with t in milliseconds. Optional
`decayAgeMs` gives elapsed time since expiry per channel (default zero). Use the integral
between updates to continue acceleration from a checkpoint.
Older firmware may interpolate lines at the bar rate between checkpoints. Hold lines
and Sample Peak Max numbers use the session maxima. Decay never overrides a number.
The display maps both values to its own pixel range. RMS and loudness bars follow Measure
directly because their measurement windows already integrate the signal.

A marker outside the range is pinned to that end, with an arrow pointing out of it.

Spectrum data, prepared by the desktop Spectrum panel's own functions: the band grid's rows after
tilt, with Max mode's fill edges.

| Name       | Type           | Meaning                                                                                                                                                                |
| ---------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `x`        | [float, float] | Horizontal position of the first and last band as a fraction of the plot                                                                                               |
| `range`    | [float, float] | The level range the values are scaled to                                                                                                                               |
| `line`     | bytes          | The primary curve, one value per band                                                                                                                                  |
| `lineB`    | bytes          | The secondary curve (L/R or M/S view); absent otherwise                                                                                                                |
| `fill`     | bytes          | Upper edge of the primary fill: peak (Decay) or hold (Hold); absent means `line`                                                                                       |
| `fillB`    | bytes          | Upper edge of the secondary fill; matches `lineB` with Max Hold Off, absent when no area is visible                                                                    |
| `peaks`    | bytes          | Peak Marker candidates in priority order, 3 bytes each: the dot's x over 65535 of the plot's width (little-endian uint16), and its level; absent with Peak Markers off |
| `peakText` | [text]         | Each peak's frequency, as the desktop words it                                                                                                                         |

Spectrum and Stereo Map share a log-uniform **wire** grid. The analyzer's native centers
are unevenly spaced. PLVS projects the visible range to at most 958 samples so four byte
planes and Peak Markers fit a 4096-byte frame. Sparse spans interpolate in log frequency.
Dense bins retain the highest tilted level for each Spectrum plane, the largest absolute
Stereo Map value and each directed Hold extreme. Invalid Stereo Map points break the trace.
Peak frequencies and Hold accumulation still use the native grid.

The display places band `i` of `n` at
`x[0] + (x[1] − x[0]) · i / (n − 1)`, clamped to the plot, as the desktop clamps bands outside the
frequency range to its edges. Levels map onto the full plot height. PLVS leaves out each curve or
fill the desktop would not draw (`buildSpectrumContour`), each on its own, so a Max fill stays
while the live curve lies below the range. The display marks a Max fill that lies wholly on the
bottom row with a thin line at the fill's top opacity. In Live, Follow Desktop reads
the panel's Hold by panel ID, analysis key and mode. The held edge can predate the USB
connection and the retained history. Snapshot uses only the selected history prefix.

Stereo Map data, prepared by the desktop Stereo Map's own functions from the engine's PL, PR and
C rows: the mode's value per band (`deriveStereoMapRow`), its colour (`segmentColor`, with the
panel's Color Blend) and its energy fade (`energyFadeOpacity`).

| Name    | Type           | Meaning                                                                          |
| ------- | -------------- | -------------------------------------------------------------------------------- |
| `x`     | [float, float] | As for Spectrum                                                                  |
| `range` | [float, float] | The mode's range the values are scaled to                                        |
| `value` | bytes          | One per band over the range; `255` is a band the desktop does not draw (a break) |
| `alpha` | bytes          | One per band: the line's opacity, `255` opaque                                   |
| `color` | bytes          | Two per band: RGB565, little-endian                                              |

The display draws the range over the plot's full height, a line in each band's colour at its
opacity, and a fill from the line to the zero baseline at that opacity times `fillOpacity`.

Live and File readers own Playback Max, Hold, Decay and live peak markers.
USB sampling never advances a second accumulator. A selected Snapshot computes
its markers from the frozen row. USB caches that result and delivery state.

PLVS computes Decay and Hold on the host. Both use the existing enabled flag and curve
payloads. The display strokes the live curve over the fill between each held edge and zero.
The host clips each edge to its side of zero. Correlation keeps its lower edge first for
compatibility. Position and M/S Ratio use the upper edge first. Mono Loss has only a lower edge.

Stereo Map Max Hold travels in PanelData of its own, since the panel's frames already fill a message.
PLVS sends it when the held extremes change, at most 10 times a second, and repeats it every second.
It leaves the panel's latest frame in place; the display keeps the two apart.

| Name          | Type           | Meaning                                                                                                        |
| ------------- | -------------- | -------------------------------------------------------------------------------------------------------------- |
| `x`, `range`  | [float, float] | As above                                                                                                       |
| `holdA`       | bytes          | First edge per band, `255` for none                                                                            |
| `holdB`       | bytes          | Opposite edge per band, omitted for Mono Loss                                                                  |
| `holdPalette` | bytes          | Optional RGB565 little-endian colours for level bytes 0 through 254, using the active Theme and Snapshot state |

Vectorscope data, from what the desktop Vectorscope draws for the panel's effective pair:

| Name              | Type          | Meaning                                                                                                     |
| ----------------- | ------------- | ----------------------------------------------------------------------------------------------------------- |
| `points`          | bytes         | Lissajous: the engine's trace (already auto-zoomed), x and y per point, one byte each over the 260-unit box |
| `correlation`     | float or null | The marker's value after the panel's signal gate; `null` hides it                                           |
| `correlationBand` | uint          | Palette index for a visible marker (0 critical, 1 warning, 2 safe)                                          |
| `labels`          | [text, text]  | The pair's channel names                                                                                    |
| `level`           | bytes         | Polar Level: the envelope's radius per direction, 64 bytes over the plot radius                             |
| `hold`            | bytes         | Polar Level: the Max Hold's radius per direction, when Max Hold is on                                       |
| `dots`            | bytes         | Polar Sample: new history rows, 100 (angle, radius) byte pairs each; `255, 255` is a pair below the floor   |
| `rowTimes`        | [float]       | Polar Sample: each new row's time, ms, on a clock of its own                                                |
| `persistenceMs`   | float         | Polar Sample: the panel's persistence window                                                                |
| `reset`           | bool          | Polar Sample: clear buffered rows before adding this frame's rows                                           |

The display draws the trace in a square plot with the desktop's dashed corner-to-corner guides,
and below it the correlation rail from −1 to +1. The marker follows the latest gated 300 ms correlation reading. All three palette slots carry the same neutral foreground.

The polar modes draw on a half disc with the desktop's arc and baseline (`VectorscopePolarPlot`).
Radii are on the panel's fixed dB scale (`polarRadiusFraction`: full scale of a clipped pair at
the arc, −48 dB at the centre); angles run from −90° to +90° over 0..254. Polar Level's envelope
(attack 20 ms, release 220 ms over the newest 180 ms of rows) and Max hold run on PLVS's side with
the panel's functions. Hold accumulates directional peaks before attack or release.
A Snapshot sends the reconstructed moving envelope and the Hold through its cursor.
The display
strokes the current level and fills to the hold when present, otherwise to the level.
Clearing or changing Max Hold preserves the live envelope. Polar Sample sends at most 18
rows per message. A longer window uses a second message in the same epoch. The host keeps
this continuation separately from coalesced live updates and replays it after both reset copies. A reset frame waits for its Config, State and the serial budget
before the link sends it, ahead of any following rows for that panel. The link keeps the reset
and the newest following rows to replay after a Config retry. Returning to Live sends the
current rows again with a reset. The display keeps recent rows and draws each row's dots at
`1 − age / persistenceMs` opacity, measured from the newest row.

Spatial Scope uses the desktop panel's scene (`spatialScopeScene`). PLVS projects Top or 3D
with the panel's camera. The display lays out speaker names using its own font. Points are 4 bytes each,
x then y as little-endian uint16 over the panel's 100-unit plot square: `0` its left or top edge,
`65534` the other; `65535, 65535` is an absent point. The plot square's side is
`min(width − 8, height − insets.chart[1] − 4)`, centred below the top inset.

The ring radius is 40 plot units, or 45 when the user hides axes and labels. In 3D the
projected rings and any overhead spoke determine the vertical centre. Names follow the spoke ends, pointing out
from the listening position or, for upper speakers in 3D, the centre of the upper ring
(the midpoint of opposite samples). The display keeps names within one font size of their
anchors. If the group cannot fit, it hides all names without changing the radius. Repeated
identical scenes do not trigger another layout.

Each frame:

| Name      | Type  | Meaning                                                                                                                                           |
| --------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tips`    | bytes | Each speaker's level along its spoke, in the scene's order (by azimuth)                                                                           |
| `active`  | bytes | One per speaker: `1` when its level is above the display floor                                                                                    |
| `hull`    | bytes | The main bed's convex outline through the active tips; absent with no bed                                                                         |
| `hullB`   | bytes | The upper bed's outline; absent without upper speakers                                                                                            |
| `centres` | bytes | The two beds' energy centres, either absent; the key absent with Energy Centers off                                                               |
| `bands`   | bytes | Frequency Bands: 30 per speaker in the scene's order, each band's half-width over 0..254 of the widest, `0` none; absent with Frequency Bands off |
| `note`    | text  | Shown below the plot: "No frequency data at this time" when Frequency Bands has no row                                                            |

The fixed parts travel in PanelData of their own, as Stereo Map's Max Hold does: when they change
(speakers, view or camera), checked at most 10 times a second, and repeated every second.

| Name            | Type   | Meaning                                                               |
| --------------- | ------ | --------------------------------------------------------------------- |
| `ring`          | bytes  | The main ring, 96 points                                              |
| `ringB`         | bytes  | The upper ring in 3D with upper speakers; absent otherwise            |
| `spokes`        | bytes  | Each speaker's spoke end on its ring                                  |
| `upper`         | bytes  | One per speaker: `1` for an upper-bed speaker                         |
| `centre`        | bytes  | The listening position                                                |
| `labelText`     | [text] | Speaker names in spoke order, empty when axes are disabled            |
| `bandPos`       | bytes  | Each of the 30 bands' place along its spoke, over 0..254 of the spoke |
| `bandHalfWidth` | float  | The widest band's half-width, in plot units                           |

The display draws the rings, a dashed spoke from each tip to its end and a solid one up to an active
tip, each bed's outline (a dot or a segment with one or two active speakers) in its colour, the
main bed's centre as a disc and the upper bed's as a ring, all 1 px without anti-aliasing.
Frequency Bands follow the desktop's band profile: along each spoke not seen end-on, each run of
bands with width rises from the axis at the band before and returns to it at the band after,
mirrored across the spoke; the spoke's length stretches the profile but not its width. The display
fills it in the bed's `band` colour at `fillOpacity`, over the spokes and under the outline. PLVS
sends `message` instead when the source has no readings, a speaker's direction is unknown, or there
are more speakers than `moduleChannels["spatial-scope"]`, else `maxChannels`.

### PanelRows

History rows of one panel, for panels that draw a scrolling history: the Spectrogram and the
Waveform. A message carries at most 32 rows.

| Key | Name       | Type   | Meaning                                                                                |
| --- | ---------- | ------ | -------------------------------------------------------------------------------------- |
| 0   | generation | uint   | The display drops PanelRows of any other generation                                    |
| 1   | panel      | uint   | The panel id from Config                                                               |
| 2   | epoch      | uint   | Changes when what the rows encode changes; the display then clears the panel           |
| 3   | seqs       | [uint] | Each row's lifetime sequence number: new rows ascending, then backfill rows descending |
| 4   | rowBytes   | uint   | Bytes per row                                                                          |
| 5   | rows       | bytes  | The rows, `rowBytes` each                                                              |
| 6   | palette    | bytes  | Optional: 256 RGB triples, with an epoch's first rows, on a Theme change and every 2 s |
| 7   | times      | [uint] | Each row's time in ms from the epoch's oldest backfill row; missing: 40 ms per `seqs`  |

Spectrogram rows are the 40 ms history rows (`getSpectrogramSnapsForKey`) of the panel's
effective key, each as 256 colour steps over the frequency range, highest bin first. Each bin
uses the desktop's `heatmapProjection` and `heatmapLevel` to retain the strongest tilted
sample or interpolate between sparse frequencies. Heatmap uses 256 intervals and the 3D mesh
uses 255 to include both endpoints. `spectrogramColorFrac` maps the result against the dB floor. The
palette is `buildSpectrogramLut` of the Theme's intensity stops; like the desktop, the display
draws each step over the panel background at an opacity equal to the step.

A new epoch starts after a connect, a new generation, a new Config, or a change to the analysis
key, the frequency range, the floor, the tilt or the window. When a Snapshot or a stall
leaves a full window of unsent rows, PLVS starts a new Spectrogram epoch with a fresh time
origin and palette. Otherwise the display would treat all but the newest backfill row as
duplicates inside the previous epoch. Shorter gaps catch up in ascending order.
PLVS then backfills a new epoch with the newest
row of each run of rows, anchored to sequence numbers. Runs hold `window ÷ columns` rows rounded
up, where the window's rows come from the measured row period and the columns are the panel's
plot width on the display (its frame width by the display's layout rule, less 52 px; 800 when
unknown). A backfill therefore sends at most one row per column the display can show: for a 60 s window,
about 420 rows for a panel 84% of the screen wide and about 625 (160 KB) full screen. The backfill goes newest first, in a message of its own after
the epoch's first message (which carries the palette). The link sends backfill rows last: only
when no new rows wait and the budget holds 6 KB beyond a message, so every panel's next frame
still fits. Filling one panel's past therefore never costs another panel a frame; the live end
shows at once and keeps moving, and the past fills in leftward as fast as the spare budget allows
(about a second when the link is otherwise quiet). A newer epoch of the panel discards its queued
backfill. Sent oldest first with the new rows, a backfill held the live end still for about a
second and then visibly caught up. The link
splits rows into messages of at most 12 and paces them with History. When the oldest queued
PanelRows of the shown generation has waited more than a second, the link drops every queued
PanelRows and the backfill of those epochs, ignores rows of those epochs that still arrive, and
tells the frontend (`rowsDropped`), which starts those panels' streams again: the next build is a
new epoch whose backfill redraws the window. The display therefore never lags the desktop by more
than about a second, however much the layout asks of the link. The display places rows by
time, as the desktop does: each column spans `window ÷ plot width` and shows the newest row of its
span (decision 19). The engine emits rows about every 48 ms rather than exactly every 40 ms, so
placing them by sequence number drifted away from the desktop's time axis. A row fills the columns
back to the previous row unless the two are more than 2.5 periods apart (48 ms, or one column when
that is longer); those columns stay blank, as the desktop leaves gaps transparent. A backfill row
older than everything placed extends the left end the same way: the row it precedes fills the
columns between them.

Waveform rows use `sliceWaveformViewport` or `sliceWaveformBlockViewport`, one bucket per
time-axis pixel. PLVS scales both extrema by `10^(-boundaryDbfs/20)` before clipping and
quantizing to signed bytes. ±127 represents the lane edges. A range change starts a fresh
epoch and backfills existing history without scaling centroid or frequency color. `rowBytes`
is twice the channel count (at most the channels `moduleChannels` gives the Waveform). With `frequencyColor` or `centroid` on, each channel
has three bytes more, and `rowBytes` is five times the channel count: the bucket's colour (RGB565,
little-endian) and its centroid's height, `1` at the lane's top to `255` at its bottom, `0` for none.
PLVS then sends the last few buckets again too, as their spectral readings may come later. A row's sequence number is the bucket's absolute
index: bucket `k` always covers the same history, so the display puts it in column `k mod width`
and the envelope scrolls by whole columns. Rows carry no `times`. The newest bucket is usually
still filling, so PLVS sends it again with each new history row until a later bucket starts; the
display overwrites a bucket it already has and blanks any it skips. A new epoch (connect,
generation, Config, window, channel count or plot width) backfills the window newest first, like
the Spectrogram's.

### KeepAlive

`0` generation. Keeps the connection alive while nothing else is sent.

### Action and ActionResult

Action: `0` request id, `1` action: 1 start Live, 2 stop Live, 3 Clear, 4 return to Live.
Optional key `2` echoes the displayed State revision (State key `9`). Capture the
action at press time. Discard unsent actions when State changes, the connection
ends or a firmware transfer starts. Start the reply timeout only after transmission.

PLVS checks the connection, reader readiness, current Live source, meter and
transport permissions at dispatch. A revision must match the current State.
Once a display reports revision support, PLVS also refuses an absent revision.
Legacy combinations retain local guards but cannot verify a revision in flight.
Use a fresh request id per press. PLVS ignores a duplicate of the last
request on the connection. A rejected action is never replayed during recovery.

In Live mode the Header offers one primary button (Start, Stop, or Live in a Snapshot) and
Clear. Use a history chart on the desktop to enter a Snapshot. The display mirrors it and
offers Live to leave it. The File Header is read-only. Select files, manage analysis, and
change the selected position on the desktop.

PLVS runs actions through the same transport functions as the desktop Header. Each button does
only what it means in the current state. Refuse Start and Stop during a Snapshot,
all requests during a Live transition and all four actions in File mode.
A late Start must never stop a running capture.

ActionResult: `0` request id, `1` outcome (0 done, 1 refused, 2 failed), `2` reason or `null`.
The effect itself arrives as State. The display keeps one request pending, never resends it after
a reconnect, and gives up after 5 s without a result.

### ScreenPower

Key `0` is a boolean, true to wake the screen and false to turn off its backlight. A display
supports this command when it reports a boolean at DeviceStatus key `7`. The command only
applies on the connection in its envelope. PLVS uses the reported backlight state to confirm
the change, including when a tap on the display wakes it locally. Screen power is independent
of transport and the USB link.

### FirmwareUpdate and FirmwareUpdateResult

A firmware transfer requires the exact Hello model and an adopted connection.
Both display and update-only sessions must report all four capabilities.

- Key 20 advertises a chunk size from 1 to 2048 bytes.
- Key 30 selects firmware protocol 1.
- Key 31 reports a valid running slot at `0x20000` or `0x420000`. A newly
  provisioned device may report `initial` at `0x20000` with no rollback flag.
  A previous verified rollback to a valid slot still permits a retry.
- Key 32 identifies ESP32-P4 revision 300 through 399 and 16 MiB physical
  flash. The signed application header independently binds these limits.

Missing or unsupported capabilities disable firmware transfer. A compatible
display can still receive readings. Keep all operations on that connection. PLVS pauses display content
while an update is in progress, sends one request at a time, and waits for its acknowledgement.

| Operation (key 0) | Key 1                      | Key 2                 | Key 3                  |
| ----------------- | -------------------------- | --------------------- | ---------------------- |
| 1 Begin           | Model text                 | Image length in bytes | 32-byte SHA-256 digest |
| 2 Write           | Byte offset from the start | Image chunk as bytes  | —                      |
| 3 Finish          | —                          | —                     | —                      |
| 4 Cancel          | —                          | —                     | —                      |

Each FirmwareUpdateResult contains the request envelope sequence (key 0), a result code (key 1),
and the next write offset (key 2). A result of `ok` acknowledges that operation. A failed or
missing acknowledgement during transfer stops it. The device drops incomplete writes on Cancel,
connection loss, or five seconds without a firmware chunk. Each new Begin starts at byte zero.

Finish verifies the image before selecting the inactive application partition and restarting.
The restart can interrupt the last acknowledgement. After initializing and
rendering, the display confirms the application with its bootloader. PLVS waits
for a fresh Hello on a new, compatible display connection. The serial, model,
silicon revision and flash capacity must match the starting device. The Hello
must report the expected firmware version and build, the supported update
capabilities and the other slot in `valid` state with no rollback flag. An update-only
connection, a failed boot or incomplete evidence leaves installation unconfirmed.
PLVS keeps the verified download for recovery.

### Screenshot and ScreenshotChunk

The connected Workbench sends type 19 with an empty map only on explicit request,
with Hello key 28 true and a matching model, logical resolution and rotation.
A missing or invalid capability leaves the rest of the link usable.

| Hello model                      | Logical PNG | Native scanout | Key 29 | Frame bytes | Chunks |
| -------------------------------- | ----------- | -------------- | ------ | ----------- | ------ |
| `guition-jc1060p470c-i-w-y-lcd2` | 1024 × 600  | 1024 × 600     | 0      | 1,228,800   | 400    |
| `guition-jc8012p4a1c-i-w-y-lcd2` | 1280 × 800  | 800 × 1280     | 270    | 2,048,000   | 667    |

Copy the single scanout buffer once between completed LVGL refreshes. Return type 20
messages with key 0 the request envelope sequence, key 1 the byte offset from zero and
key 2 a byte string of exactly 3,072 bytes or the remaining bytes if fewer. The last
Guition 10.1 chunk has 2,048 bytes. Empty data indicates refusal or copy failure.
Pixels are little-endian RGB565 in native orientation, top row first, left to right,
without padding. The host applies key 29 after reassembly.

Apply the usual framing and CRC to each message. Status, actions and Live traffic
continue. The display tries at most one chunk per idle tick for up to 4 s. The host
accepts one contiguous frame within 5 s on the requesting connection. Discard
incomplete frames, old requests and transfers interrupted by reconnection or
firmware update. A retry always requests a fresh frame.

### DeviceStatus

`0` uptime in ms, `1` frames received intact, `2` frames damaged, `3` redraws per second, and
optionally `4` Measures dropped for an old generation, `5` the revision of the last Config taken
on this connection (0 before any), and `6` its free memory in bytes: internal RAM and its least since
boot, then PSRAM likewise. PLVS sends its last Config again, up to three times, while the
display reports another. Optional key `7` is the current backlight state (bool), reported
both while the screen is lit and while it is dark. Optional key `8` reports
the cached filename image id. Optional keys `9` and `10` report the State
revision and measurement generation applied on this connection, respectively.
Zero indicates that no corresponding value has been applied.

For the same generation, PLVS refreshes the current State after two reports
of a different revision. Continued mismatches back off to one refresh per
16 reports. A legacy receiver gets a periodic refresh after five quiet reports.
Two consecutive reports of the wrong generation for the same measurement,
or two consecutive increases in the legacy rejection counter, indicate that
history may also be missing. An increase in the rejection counter before
the first acknowledgement of a new generation also requires replay, even
if a later State restores the header. In these cases, or when the final Config retry
goes unconfirmed for the full retry interval, PLVS stops sending and waits
for a new Hello to rebuild the layout, State and retained history. Recovery
is suspended while the connection is reserved for firmware installation.

#### Dev Performance sample

Only a compatible session with `dev/performance` at Hello key 34 can supply
optional DeviceStatus key `11`. Ignore malformed samples independently of
the heartbeat. Each sample contains exactly 36 unsigned 32-bit integers.
Counters cover the preceding interval, starting fresh at Welcome.

| Indices | Contents                                                                                                             |
| ------- | -------------------------------------------------------------------------------------------------------------------- |
| 0       | Nonzero elapsed milliseconds                                                                                         |
| 1–5     | Redraws, updates, pixels redrawn, full refreshes, invalidation overflows                                             |
| 6       | Current stage from 0 to 6 in order of boot, rotate, LVGL, touch, wait, idle, update                                  |
| 7–15    | Spectrogram, Waveform and Loudness each supply forward advances, position changes, longest gap between changes in ms |
| 16–18   | Refresh, flush and update time in microseconds                                                                       |
| 19–26   | Update microseconds for Meter, Loudness, Spectrum, Spectrogram, Waveform, Stereo Map, Vectorscope, Spatial Scope     |
| 27–35   | Draw microseconds in the same order with 3D Spectrogram inserted after Spectrogram                                   |

Spans can overlap. The first horizontal trace of each type contributes motion.
A forward jump counts once. Zero gap gives no positive interval observation.
Changes are software positions, independent of panel scanout. Never send
unframed diagnostic text. An older host can ignore the entire sample.

## Stat ids

Fixed for good; a new stat takes a new number.

| Id  | PLVS id        | Id  | PLVS id              | Id  | PLVS id                   |
| --- | -------------- | --- | -------------------- | --- | ------------------------- |
| 1   | `momentary`    | 6   | `lra`                | 11  | `dialogueRange`           |
| 2   | `shortTerm`    | 7   | `psr`                | 12  | `loudnessToDialogueRatio` |
| 3   | `integrated`   | 8   | `plr`                | 13  | `truePeak`                |
| 4   | `momentaryMax` | 9   | `dialogueCoverage`   | 14  | `correlation`             |
| 5   | `shortTermMax` | 10  | `dialogueIntegrated` | 15  | `sideToMid`               |

PLVS starts with `buildStatsValues`. Non-finite readings travel as `null`.
With Hello key 27, `limitedStats` readings retain their values and the display
prefixes them with **≈**. Otherwise PLVS sends `null` for those readings.
The Profile status still comes from the original reading. This applies
to Live and its Snapshot, including values derived from Integrated.

The host keeps the raw values used by the meter bars except at rounding
boundaries. If float32 conversion or the display's scaled integer cache could
change the last digit, PLVS sends the same rounded value used to judge the
Profile rule.
