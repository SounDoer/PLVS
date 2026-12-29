# Visual Capture

Visual Capture lets an agent save the pixels currently rendered by a running PLVS window. It is
available for screenshots and recordings on Windows, macOS, and experimental Linux builds.
Screenshots are PNG files; recordings are H.264 MP4 files. Every platform supports either no
audio or the same Live source PCM that PLVS measures. Linux recording excludes the system pointer
and needs the distribution FFmpeg (see Audio). Visual Capture does not independently capture
File-analysis audio, microphones, arbitrary system audio, or raw canvas/DOM data. Dock region
recordings also include any desktop or other windows visible within that region.

## Commands

Command syntax and arguments are in [`generated/commands.md`](generated/commands.md).

`visual describe` is the discovery query. It reports platform support, current runtime
availability, formats, codecs, audio sources, cursor modes, frame rates, duration and size limits,
recording permission, and the current global revision. `recording.permission` is `granted`,
`required`, or `unsupported`; discovery never requests permission. It creates no capture session or
artifact. `recording.unavailable` is `null` while recording is available; otherwise it is
`{ reason, message, details }`, the same failure a recording start would return. Its `reason` is
`visualUnavailable`, or `recordingEncoderUnavailable` on Linux, where `details` holds
`encoderPath`, `missingEncoders`, and the `remedy` command.

## Targets and pixels

- `main` is the complete PLVS main WebView client area, excluding native window chrome.
- `--target-id <id>` crops to a visible named control or region in the main WebView. Use the
  IDs returned by `ui targets`. The crop is bounded by the viewport and includes the pixels
  currently painted there. An absent or hidden target returns `targetUnavailable`.
- `workspace` is the rendered workspace inside the main WebView. It is unavailable in Dock form.
- `panel` is one currently rendered Panel body selected by `--panel-id`; hidden inactive tabs fail.
- `dock-header`, `dock-editor`, `dock-update`, `dock-import`, and `dock-settings` are the complete client areas of those accessory WebViews. They
  are screenshot-only and must currently exist, be ready, and be visible.
- `tray` is the visible Tray panel and its picker on Windows and macOS. Use the revision and UI
  generation from `tray inspect` for optional guards. See [Tray Control](tray.md).
- `hardware-display` (wire kind `hardwareDisplay`) captures the connected display’s scanout.
  PLVS rotates the pixels into viewing orientation and reports the logical PNG dimensions.
  This screenshot-only target follows Hardware Display availability. The owning Workbench
  lists it in `visual.describe` under `runtime.availableScreenshotTargets` only after the
  link is confirmed and Hello advertises [screenshot support](../hardware-display-protocol.md#screenshot-and-screenshotchunk).
  A missing connection, a pending trial or unsupported firmware returns `targetUnavailable`.
  No screenshot request opens a port or selects a display.
  The app checks revision and UI generation before requesting the frame, without revealing
  a window. The result omits `measurement` because the board cannot identify a desktop sample.
- `dock` is recording-only on Windows and macOS: the screen region of the Dock strip extended
  toward the middle of the screen by the toolbar and the tallest editor, so the toolbar and an
  open editor appear in the same take. The region is fixed for the take; it is screen pixels, so
  whatever lies behind transparent Dock surfaces is recorded too. It requires Dock form.
  Linux does not advertise it and refuses it with `targetUnavailable`.

Capture preserves actual rendered pixels. Open menus, PLVS-rendered cursors, hover state, selection
hints, and overlays remain visible when they intersect the target. When something drawn over a
`panel` or `named` target covers part of it, the screenshot result carries a `targetOccluded`
warning with the `coveredPercent` of the target and the `openSurfaces` (`surfaceId`, `kind`) that
`ui inspect` reports, so a caller that wanted the bare panel can close them and capture again.
Coverage is sampled on a grid; elements that ignore the pointer, such as tooltips, are not counted.
The recording indicator is
visible by default and can be hidden for an individual recording with `--indicator hidden`. There
is no general clean-UI mode. Target bounds settle across the font and paint barrier before capture, and
screenshot metadata reports the actual output width and height after device/WebView scaling.

On macOS, screenshots use WebKit's app-owned snapshot path. They do not request Screen Recording
permission and do not include the native title bar, window shadow, desktop, or pixels from another
application behind transparent PLVS content.

On macOS, Dock accessory screenshots use the actual native client bounds even when the monitor
constrains the editor's preferred size. Main-window, workspace, and Panel screenshots retain their
DOM crop so native padding is excluded.

On Linux, window screenshots and recording frames use WebKitGTK's app-owned visible-WebView snapshot path.
They require the PLVS window to remain visible in an unlocked display session, work under Wayland
without a desktop-capture portal, and do not include native window chrome, the desktop, other
applications, or the system pointer.

Screenshots and recordings do not increment the global revision. Optional `--expected-revision`
is checked after render settlement and before native capture allocation, so a conflict creates no
artifact. Screenshots also accept optional `--expected-ui-generation`; it protects the transient
surface observed through [UI Navigation](ui.md) at the same settlement boundary. A stale UI token
also creates no artifact. Window screenshot results include the captured revision, UI generation, and
coherent measurement generation and sequence. Recordings retain `startedRevision`,
`currentRevision`, and `endedRevision` as correlation metadata. `endedRevision` records the first
revision at which the app observed the terminal result. These fields do not lock the app against
later mutations.

Render settlement waits for opening and closing popover animations that overlap the capture area.

## Background windows

Capture never takes keyboard focus from the user's current app. A WebView stops drawing while
its window is hidden, minimized, or fully covered, so render settlement asks for one native
reveal when the page reports itself hidden or no animation frame arrives within 150 ms. The reveal
restores a minimized main window and orders it above other windows without activating PLVS:
`orderFrontRegardless` on macOS, `SW_SHOWNOACTIVATE` with a non-activating `SetWindowPos` on
Windows, and a raise with focus-on-map disabled on Linux. A window that is already drawing keeps
its place; on Windows that includes a minimized window, because WebView2 captures it in place.
A window hidden with `window hide` or the Tray's Hide stays hidden, because that is a
deliberate choice. Capture reports `windowHidden`; call `window show` first. A docked strip is left to the Dock lifecycle; on macOS
its Space-aware reveal applies.
A window manager may decline the raise. Under Wayland a client can neither raise its window nor
restore it from minimized, so there PLVS must already be visible; capture otherwise fails as
`renderNotSettled` with `details.revealed: true`, and the agent can ask the user to bring PLVS
into view.

A recording of `main` or `workspace` captures the native window, which yields no pictures while
it is minimized on any platform. `recording start` restores the window without taking focus
where the platform supports it. On macOS it orders the window forward once deminiaturization
finishes so WebKit can draw before recording begins. Once recording, PLVS never moves the window: if
the user covers, minimizes, or hides it, the recording repeats the last picture. Each such span is
logged in the recording's `events` as `renderStalled` and ends with `renderResumed` when PLVS draws
again, with `elapsedMs` on the recording clock, so an agent can tell a frozen span from a still
meter and decide whether to record again. Dock region recordings capture the screen and are not
watched.

## Screenshot workflow

```powershell
$state = plvs-cli inspect --json | ConvertFrom-Json
plvs-cli visual screenshot --target workspace --expected-revision $state.result.revision --out .\workspace.png --json
plvs-cli visual screenshot --target panel --panel-id spectrum-2 --out .\spectrum.png --json
plvs-cli visual screenshot --target-id toolbar:dialogue-detection --out .\dialogue-toggle.png --json
```

For an overlay or editor, use `ui inspect -> ui show -> visual screenshot -> ui close` and pass the
two tokens returned by `ui show` to the screenshot. This proves the intended surface is still open
without making every capture depend on UI Navigation. See the complete example in
[UI Navigation](ui.md).

`--out` is required. The app first creates a private staged PNG, then the CLI copies it to the
caller-relative path and returns metadata with `artifact.out`. A copy failure leaves the staged
artifact intact, but media bytes never appear in JSON.

## Recording workflow

Only one recording may be active. `start`
returns promptly with a process-local recording ID;
`inspect` returns its latest state; `wait` long-polls for a terminal state; and `stop` requests
bounded drain and finalization. States are `starting`, `recording`, `stopping`, `completed`, and
`failed`. Stop is idempotent for a known ID. A wait timeout is a successful observation with
`outcome: "timeout"` and does not stop the recording.

Start has no `--out`. A terminal `wait` or `stop` copies the finalized artifact:

```powershell
# Explicitly silent recording.
$silent = plvs-cli visual recording start --target main --audio none --max-duration-seconds 10 --json | ConvertFrom-Json
plvs-cli visual recording wait $silent.result.recording.recordingId --timeout-ms 30000 --out .\silent.mp4 --json

# Live defaults to the measured source when --audio is omitted.
$live = plvs-cli visual recording start --target workspace --fps 30 --json | ConvertFrom-Json
plvs-cli visual recording inspect $live.result.recording.recordingId --json
plvs-cli visual recording stop $live.result.recording.recordingId --out .\live.mp4 --json

# The same Live choice can be made explicitly.
plvs-cli visual recording start --target workspace --audio measured-source --json

# Include the system pointer while it is over the captured PLVS window.
plvs-cli visual recording start --target workspace --cursor visible --json
```

The initial target fixes the encoded canvas size. Later target resizing is aspect-fitted with
letterboxing; a temporary target loss holds the last frame, while permanent window loss finalizes
the recording. App mutations remain allowed and visible during recording. The recording indicator
is inside `main` and outside `workspace` by default. Pass `--indicator hidden` for a clean guide
recording, or `--indicator visible` explicitly. This per-recording option hides only the PLVS dot
in normal, Fullscreen, and Dock views; it does not affect recording state, inspect, wait, or stop.
It is not saved as a preference, and the next recording defaults to visible.

On Windows, video capture timestamps and measured-source PCM share one monotonic time origin.
Waiting for the first picture or a delayed encoder does not shorten the video timeline. Frames
before the first available capture are black; later unchanged slots retain the most recent
picture captured at or before that slot. Future frames are not moved into earlier time slots.

Frame rate defaults to 30 and accepts 15, 30, or 60. Duration defaults to 60 seconds, accepts 1
through 1800 seconds, and is capped at 30 minutes. The hard artifact limit is 2 GiB. Duration or
size exhaustion performs normal finalization with `durationLimit` or `sizeLimit`.

The system pointer is excluded by default. `--cursor visible` includes it while it is over the
captured PLVS window. This option does not alter PLVS-rendered cursors, hover state, or overlays;
those are ordinary application pixels and are always preserved.

Linux advertises only `--cursor none`; a caller must discover cursor modes through
`visual describe` rather than assuming cross-platform parity.

On macOS, `visual describe` checks Screen Recording access without prompting. The first explicit
recording start requests access when needed. If macOS does not grant it immediately, the command
returns `screenCapturePermissionRequired`; allow PLVS under System Settings > Privacy & Security >
Screen & System Audio Recording, restart PLVS, and start again. The stream remains restricted to
the current PLVS window and ScreenCaptureKit audio capture stays disabled.

## Audio

`none` creates a video-only MP4 and is always available. When `--audio` is omitted, Live defaults
to `measuredSource` and File defaults to `none`. An explicit `measured-source` start while File is
selected fails with `audioUnavailable`; File decoder PCM is never recorded.

Measured-source audio is the current Live Capture PCM only. Starting while Live is stopped is
allowed and begins with silence. Live stop/restart/device transitions, switching to File, timestamp
gaps, and bounded audio backpressure insert timeline-correct silence while video continues. Video
is the master clock. Output is AAC-LC stereo at 48 kHz and 192 kbit/s; mono is duplicated and
supported multichannel layouts are downmixed. Inspection reports aggregate silent duration and a
bounded interruption history.

On macOS, measured PCM crosses a bounded Rust-to-native queue and is encoded by AVAssetWriter; it
does not enable ScreenCaptureKit system-audio capture. The public source meaning and interruption
metadata are therefore the same as on Windows.

Linux feeds fixed-canvas WebKitGTK frames and the shared measured-source PCM timeline to the
distribution FFmpeg at `/usr/bin/ffmpeg`, never to the audio-only FFmpeg that the Ubuntu package
bundles for file analysis ([ADR 0037](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0037-linux-recording-uses-distribution-ffmpeg.md)).
Video and audio use separate inherited pipes so encoder backpressure never reaches the capture
callback. The resulting measured-source MP4 uses the same H.264 plus AAC shape and interruption
metadata as Windows and macOS; explicit `--audio none` remains video-only.

PLVS lists that FFmpeg's encoders when it starts and again at each recording start. Without
libx264, recording is unavailable and start fails with `recordingEncoderUnavailable` before any
recording exists; without AAC, only `--audio none` is offered. Install Ubuntu's FFmpeg with
`sudo apt install ffmpeg` and restart PLVS. `PLVS_RECORDING_FFMPEG` can name another absolute
FFmpeg executable for development and tests; `PLVS_FFMPEG_DIR` does not affect recording.

## Artifacts and errors

PLVS stages completed artifacts under its identity-specific app-data directory. Dev and
stable apps therefore do not share artifacts. Files are published atomically with 24-hour
retention, then removed. Before a new artifact is published, cleanup evicts the oldest completed
files as needed to keep staged usage at most 4 GiB. An individual artifact over 4 GiB fails with an
artifact error. Active recording temporary files are not evicted. Copying with `--out` does not
extend retention.
If the staging directory is unavailable, PLVS still starts. Screenshot and recording requests
report an artifact error until storage is available on the next launch.

## Desktop smoke

With the dev app already running and Agent Control enabled, run:

```text
npm run smoke:agent-control
```

The smoke performs no durable settings or scene mutations. It verifies `capabilities`, `inspect`,
and `ui inspect`; opens Settings at Appearance, takes a generation-correlated real main-window PNG,
closes the exact surface, then records three silent seconds to MP4. It independently checks both
files' length and SHA-256 against the returned artifact metadata. Results are retained under
`artifacts/agent-control-smoke/` by default; use `-- --out-dir <directory>` to choose another
location. A successful run writes the compatibility `smoke-report.json`. Success or a caught
product/cleanup failure also writes the shared acceptance envelope as `result.json`, including the
exact clean source SHA, completed and skipped scenarios, artifact hashes, and cleanup outcome. Run
it on Windows, macOS, and Linux before treating that platform's native transport or Visual Capture
work as accepted; one platform's contract tests or evidence do not certify another. Linux
acceptance requires a visible PLVS window in an unlocked real GNOME Wayland session.

Stable Visual Capture errors are:

- `visualUnavailable`, `targetUnavailable`, `panelNotFound`, and `panelNotVisible` for capability
  or semantic-target failures;
- `screenCapturePermissionRequired` when a supported macOS recorder needs Screen Recording access;
- `revisionConflict`, `uiGenerationConflict`, and `renderNotSettled` for correlation or
  paint-settlement failures;
- `captureBusy` and `captureFailed` for screenshot/recording resource and native capture failures;
- `recordingNotFound`, `recordingFailed`, and `audioUnavailable` for lifecycle or audio failures;
- `recordingEncoderUnavailable` when Linux has no usable distribution FFmpeg encoder; `details`
  names the missing encoders and the remedy;
- `artifactExpired` and `artifactWriteFailed` for staged-media failures;
- `waitLimitReached` when the shared bounded wait pool is full.

A failure after start includes the recording ID and latest state when known. A failed record keeps
a playable finalized artifact when finalization succeeded. Inspect the known recording before
starting another one blindly.
