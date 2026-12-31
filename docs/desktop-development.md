# Desktop development and platform packages

This guide covers the dev app identities, Agent Control development checks, experimental Linux
capture, and Ubuntu Preview packaging. Environment setup and everyday commands remain in
[CONTRIBUTING.md](../CONTRIBUTING.md).

## Desktop development

### Observe a running Windows dev app

For a temporary Windows copy, build with `npm run desktop:dev-optimized -- --no-bundle`.
Create a fresh run directory and run `node scripts/stage-desktop-dev.mjs stage <run>/bin`.
This copies the executable, sidecars and configured resources from `src-tauri/target/release`.
Run `node scripts/stage-desktop-dev.mjs check <run>/bin` to verify both tray icons before
launch. A missing icon can leave the app running without a tray entry. The Windows desktop
performance rig checks the icons before starting a player. Confirm the dev identity and
the actual tray separately. A resource check cannot establish either.

Run `npm run monitor:desktop` from the checkout with the dev CLI built and Agent Control
enabled. It observes a running dev app in the default Windows profile for 12 hours at
10-second intervals. With multiple instances, pass `-- --instance <id>`. For a short
check use `-- --seconds 60 --every 5`. Use `--hours` or `--seconds` for the duration.
Keep the recorder in the same Windows session through Remote Desktop disconnects.
Signing out ends the session. Ctrl+C ends recording without closing PLVS.

Open `report.html` under `artifacts/desktop-monitor/<timestamp>/` after recording.
`samples.jsonl` contains one row per observation and `result.json` summarizes memory and storage.
The monitor does not start capture, change settings, read audio or trim memory.
It continues across hidden windows, stopped capture and missing counters. Session,
window and capture changes are sampled, so short transitions may be missed.
The initial drop counters can include earlier activity. Missing readings are unknown.
CPU percentages use one logical core as 100%. Renderer values sum the renderer
descendants of the selected host. Shared working set pages can count more than once.

For comparison with Task Manager, use the private working set chart. It shows the
host, the WebView2 group, its renderer subset and the combined host and WebView2 total.
The renderer is already included in the group. Each process in `samples.jsonl` reports
`privateWorkingSetMiB`. The same key in `result.json` contains peaks and final values.
A missing counter leaves the corresponding group and total unknown. Older recordings
cannot recover this value from the working set or private commit.

Each sample's `renderer` object records the animation frame count and age, DOM element count
and, when available, the browser's estimated JavaScript heap usage and capacity in bytes.
These estimates can be rounded and omit allocations outside the JavaScript heap. Compare
their trends with the renderer's private working set without adding the figures together.

Windows builds with `dev-identity` include internal host counters in both `desktop:dev` and
`desktop:dev-optimized`. The Rust allocator maintains a live byte count even between inspections.
Each inspection samples the default Windows heap and the published Live history index on demand.
There is no background sampler or automatic log. Stable and preview builds omit the instrumentation.

Compare the **Host allocations** and **Live history buffers** charts. These numbers overlap, so
do not add them. Rust counts outstanding requested bytes. The default Windows heap also serves
native libraries and can keep committed pages after their allocations are freed. Private commit
includes other heaps and memory outside the default heap. The two history series count the capacity
of timeline row, packet and tail buffers and spectrum time, sequence, frequency, peak and tail
buffers. They exclude index metadata, file contents and older snapshots held only by readers.
A busy index or unavailable heap produces a gap. Empty history reports zero.
`samples.jsonl` stores bytes under `nativeMemory`. The `nativeMemoryMiB` summary reports peak
and final values. Older builds cannot supply these measurements.

Windows capture timing records process totals at each observation. It covers CPAL
inputs and system loopback with an active silence stream. The first packet establishes
the capture clock. A runtime xrun must coincide with a forward jump of at least 2 ms
beyond the previous packet's duration. The next packet must follow the new clock
within 2 ms to count a possible interruption. These provisional thresholds need
device validation. CPAL exposes capture and callback times but does not expose
the native timestamp error flag or packet position to the application.
Late deliveries count increases of at least 10 ms in delivery delay while the
capture clock stays continuous. On some loopback devices the endpoint clock trails
the packet timestamp. This makes delivery delay unavailable while packet timestamps
can still indicate continuity. Zero or reversed capture timestamps can prevent
detection. CPAL on Windows obtains the callback timestamp from the endpoint audio
clock. A delay jump alone cannot establish a CPU scheduling delay.

Delay returns count late deliveries followed immediately by a continuous packet whose
delay is within 2 ms of the earlier delay. Capture returns count forward gaps followed
immediately by a backward correction of at least 2 ms to within 2 ms of the original
schedule, allowing for the actual packet length. These subsets help identify one-packet
clock excursions. The categories overlap. None specifies how many samples went missing.

The storage charts use four measurements. History size sums logical
lengths of temporary files in the default dev cache across all instances. Reused
blocks can leave the size flat while writes continue.

Live history writes count payload bytes Windows accepted from the selected dev
process, including overwrites and successful portions of failed writes. Timeline
includes four categories. Waveform counts the binary sample pairs, Stereo Map counts
the three band arrays, and Vectorscope counts the plotted pairs. Other covers the
remaining bytes, including loudness, spatial bands, scalar readings, descriptors
and alignment within each encoded row. Spectrum counts its entire packed track.
The five categories sum to the total. The timeline subtotal overlaps four of them.
The category table shows each share of recorded writes and its hourly average.
Reads, padding reserved without writing and truncation add nothing. Clear and Stop
preserve the counters until process exit. The report shows their combined total
and average MiB per hour over the observation, including idle time. Windows caching,
filesystem metadata and internal SSD operations can change physical write volume.

Host writes use the selected
PLVS process's Windows WriteTransferCount, including pipes and unrelated files.
The cache volume's disk counter includes every application on that volume. Neither
counter measures physical SSD wear or writes attributable only to Live history.
Totals start at the first sample. Rates use elapsed time between samples and omit
gaps. An inaccessible cache or unsupported counter gives an unknown value.

The optional Oilpan estimate uses Windows virtual memory region metadata only.
It reports private committed bytes for the largest matching 32 GiB reservation
whose first private commit starts 32 MiB into either half, as observed on WebView2 159.
Samples keep each renderer's
estimate and the chart shows the largest available estimate across renderers.
Other runtime versions may have different layouts. This heuristic cannot establish
ownership or live object size. Use [Desktop Soak](release-operations.md#desktop-soak)
for controlled comparisons with a known signal and visible window.

### Rust toolchain and voice activity detection

FireRedVAD pins `ort` to 2.0.0-rc.12, which PLVS also uses for Silero. Cargo 1.100 moved
intermediate build files. The original `ort-sys` build script looked for the executable directory
at a fixed distance from those files and failed when staging native libraries.

PLVS vendors the published `ort-sys` 2.0.0-rc.12 crate with the
[upstream build-directory fix](https://github.com/pykeio/ort/commit/eed56816088613b24f8d1a5bf9ae0fd43d8d6a70)
applied to its existing download path. The ONNX Runtime 1.24.2 archives, inference bindings, and
model files retain their reviewed versions. Remove the Cargo patch once both detectors can use
an upstream release that supports the new layout. Recheck both engines and the runtime notices
when updating ONNX Runtime itself.

### Running the dev app

Desktop (Tauri):

```bash
npm run desktop:dev
```

`npm run desktop:dev` and `npm run desktop:dev-optimized` both pass `--config src-tauri/tauri.dev.conf.json --features dev-identity`, which changes the app identifier to `com.soundoer.plvs.dev`. The dev app therefore has its own application data root and WebView data, and never overwrites the settings, window position or dock state of an installed stable PLVS. The build script first builds the standalone `src-tauri/plvs-cli` workspace package with the same identity, then stages it as a Tauri external binary; host and CLI must always come as a pair. Dev-identity debug builds go to `src-tauri/target/dev-identity`, apart from the directory `cargo test` writes to, so `npm run check` can run while the dev app is open ([ADR 0024](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0024-development-identity-target-directory.md)).

In a linked worktree (for example under `.claude/worktrees/`), `npm run desktop:dev` runs a dev app that can sit beside the main checkout's and other worktrees' ([ADR 0028](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0028-parallel-worktree-dev-apps.md)). It picks a Vite port in 1430–1499 instead of 1420 and keeps its app data in the worktree's ignored `.dev-data/`, which starts as a first run; delete the directory to start over. `desktop:control`, `smoke:agent-control`, `ui:walkthrough` and `theme:gallery` run from that worktree reach only that worktree's app. An optimized build from `npm run desktop:dev-optimized` in a worktree is launched by hand with `src-tauri/target/release/plvs --plvs-test-app-data-root <worktree>/.dev-data` to get the same isolation. The main checkout is unchanged.

The three app identities are named `stable` (`com.soundoer.plvs`), `dev` (`com.soundoer.plvs.dev`) and `preview` (`com.soundoer.plvs.preview`). "Release" names only the Cargo profile and the act of publishing a version, never an identity. The archived decisions use some earlier names:

| Earlier name                                                   | Current name                                              |
| -------------------------------------------------------------- | --------------------------------------------------------- |
| `npm run desktop`                                              | `npm run desktop:dev`                                     |
| `desktop:build`                                                | `desktop:dev-optimized`                                   |
| `desktop:release-nsis`, `desktop:release-dmg`                  | `desktop:stable-nsis`, `desktop:stable-dmg`               |
| `desktop:verify-windows-installer`, `desktop:verify-macos-dmg` | `desktop:verify-stable-nsis`, `desktop:verify-stable-dmg` |
| `desktop:verify-windows-preview-installer`                     | `desktop:verify-preview-nsis`                             |
| `--identity development`, `--identity release`                 | `--identity dev`, `--identity stable`                     |
| `DEVELOPMENT_TARGET_DIRECTORY`                                 | `DEV_IDENTITY_TARGET_DIRECTORY`                           |
| Earlier stable/dev identity wording                            | stable identity, dev identity, dev app                    |

### Remote Display on macOS and Windows

All three macOS and Windows identities include a personal display host.
Run `npm run desktop:dev` or build the optimized Mac app with
`npm run desktop:dev-optimized -- --bundles app` and open PLVS Dev.
[Remote Display](user/system-settings.md#remote-display) is off until enabled in
Settings. Each Workbench stores consent and connection mode in its own local
store outside configuration export. The dev probe remains dev-only.
Use `npm run test:remote` for stable and add `-- --identity preview` or
`-- --identity dev` to exercise other identities. The wire protocol is independent
of product versions. Reject an incompatible hello before authorization. Protocol 1
clients also accept legacy welcomes with an omitted protocol field.

Workbenches share a TLS identity in the app data root. The private record
holds each credential digest, local alias, reported device name, assignment
and Preset IDs keyed by persistent Workspace ID. The legacy digest migrates
on first enable. A shared lock excludes older hosts. A short exclusive lock
orders access across processes. A change stamp invalidates cached records
before atomic replacement. Every transfer rotates the assignment identifier
so a round trip between polls still retires old publishers and claims. Windows encrypts this
record with current-user DPAPI before writing it. macOS uses private files.
Both hosts start a cable worker independent of the network listener.
USBMux uses the macOS system socket or TCP 127.0.0.1:27015 on Windows.
Before sending any request, Windows checks the server PID of the connected
socket against the Apple Mobile Device Service or the Apple Devices or
iTunes package identity. An unavailable or unrecognized provider disables
only USB. PLVS filters out network devices reported by the multiplexer.
Wi-Fi uses a private IPv4 listener and
a short-lived invitation with a direct endpoint. The certificate-derived
service label has a port suffix for concurrent listeners. Discovery uses Bonjour on macOS
or the Windows DNS-SD API. Windows also prefers the same port on restart in
case multicast is unavailable. All connections use pinned TLS.
While sharing is enabled, a background worker checks the LAN and the system
power transition count every three seconds. On Windows, prefer the routed
private IPv4 address on an active physical Ethernet or Wi-Fi interface.
Otherwise choose the eligible interface with the lowest IPv4 metric.
Bind only one address and request DNS-SD on that interface. Retry failed
registrations independently so a discovery error cannot end a working stream.
A change of address, interface or power state retires wireless peers and
invitations before rebinding. The sharing session, selected views, pairings
and independent cable worker stay alive.

The pairing code authorizes a device. Never share a
screenshot of it. Forget Device revokes only that credential. Paired clients can probe
availability over pinned TLS without creating a display or prompting for
approval. Only the assigned Workbench can open a stream. Its encrypted
welcome includes the opaque assignment ID. This allows automatic resume
after restart while retaining explicit reconnect for legacy lease changes. A host can serve
multiple authenticated cables. New USB enrollment requires one wired device.

Select **USB Only** in Settings for cable testing. To force this for a dev session, launch with
`PLVS_REMOTE_USB_ONLY=1` in its process environment. When you turn on
Remote Display the host starts only the cable worker. It skips LAN
selection, listening, discovery and QR invitations. The QR button disappears. Restart without the
variable to restore the saved setting. This setting applies only to Remote Display.

The Windows app checks the local service, registered Store packages and
loopback port before offering USB setup. Only a native user confirmation
can launch the pinned interactive WinGet install. No Apple payload ships in
PLVS. Check the x64 installer source, publisher, license, hash, administrator
prompt, cancellation and recovery on a clean PC before changing the pin in
`remote_display/setup.rs`. WinGet success alone cannot establish readiness.
The cable worker must validate the provider and read a USB inventory.
The optional `existing_windows_service_blocks_setup_on_a_prepared_pc` test
requires WinGet and AMDS. It never invokes the installer.

Only the paired publisher includes a Preset list. Its independent display reader
uses the same settings and analysis inputs as Hardware Display. A return to Follow
Desktop replaces that reader's view. Each connection needs a fresh baseline.
App pairing grants Live control on both paths. The paired feed includes the
source, effective Profile and Preset, display settings and a read-only File
Summary projection. Keep paths, reports and raw errors out of that projection.
Web Display shares labels and summary data but receives no personal Preset list or Live tickets.

Each device has its own revision, publisher, backpressure and Live tickets.
A Workbench allows one claimed Live action at a time and refuses contention.
The sharing session identifies the running Workbench. Each attachment
must acknowledge a baseline. Switching peers retires outstanding tickets. Rust
checks the session, peer, revision and single-use ticket before the Workbench
claims the request. React checks the current source, measurement, lifecycle,
cursor mode and action again before dispatch. The receipt reports dispatch
or refusal. The next desktop state supplies the actual measurement status.
Never replay commands or implement Start and Stop as a toggle.

Run `cargo test --manifest-path src-tauri/Cargo.toml --lib --features dev-identity remote_display::`
for the self-contained checks on either platform. The ignored paired-client
check needs an external Apple test client and a replay fixture.

Run `npm run test:remote` on macOS or Windows to run the self-contained
suite and verify that the automated Remote client actually ran. Use
`npm run test:remote -- --seconds 120` for a two-minute synthetic stream.
Add `--cycles 100` to exercise 300 recoveries on one pairing after the stream.
Each cycle covers offline and online transitions, a simulated wake and an
abrupt socket close. Each recovery must reject the pending Clear, retain the
Preset, deliver a baseline and a subsequent frame, and handle a new control
request. The reported interval includes test synchronization and receipts.
The client uses real TCP and TLS on loopback, a temporary pairing directory
and injected network observations. It verifies the invitation, certificate,
frame receipts, Preset selection, Live claims, interruption and recovery.
It also exercises two peers with different layouts, transfer between two
listeners sharing a directory, revocation, migration and restart.
It does not open the microphone, publish a service, exercise the React
dispatch path or require the mobile app.

Use `npm run test:remote -- --multi-seconds 7200` for a two-hour loopback
run with three paired readers. One keeps receiving 16 KiB synthetic messages
at a target of 25 Hz. A second stops reading until its queue fills. A third
disconnects, reconnects and moves between two Workbenches. Each round also
checks overlapping Live requests, stale claims and ordered delivery after
the pause. The default suite runs one short round. The reported counts cover
the fixed-size messages only. The longest gap measures the steady reader's
test loop, including local scheduling, transport and receipts.

On Windows, run the following on a trusted private IPv4 network with multicast
DNS enabled. These opt-in tests announce a temporary service and exercise a
local TLS client against an isolated Workbench host.

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib --features dev-identity remote_display:: -- --ignored --skip paired_display_client --skip cable:: --test-threads=1
```

Check the USB provider separately with an active Apple service. The first
test needs no hardware. The second requires exactly one wired iPhone or
iPad. Neither test initiates PLVS pairing.

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib --features dev-identity cable::tests::local_provider_returns_a_valid_inventory -- --ignored
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib --features dev-identity cable::tests::unique_wired_attachment -- --ignored
```

Separately check camera enrollment, rediscovery after an address change,
Live controls and revocation with a physical iPhone and iPad.

### Independent display probe

For an isolated dev Workbench launched with `--plvs-test-app-data-root`, set
`PLVS_REMOTE_PORT` to an unused TCP port and `PLVS_REMOTE_PRESET` to the exact
name of one saved Preset in the test Library. Connect a diagnostic client to
`ws://127.0.0.1:<port>/ws` with the matching HTTP origin. This read-only
loopback endpoint has no authentication. Use test data only on a trusted
machine and close the Workbench to remove the listener. It serves no pages.
Stable and preview builds omit the native probe.

The first viewer starts an independent display reader. Up to two overlapping
connections can receive the same view during handover. The last disconnect
releases the reader on the next status poll. Missing or ambiguous Presets
and blocked scene operations suppress the projection. Selection stays on
the host. This experiment provides no device enrollment or control channel.

For comparison, set `PLVS_WEB_DISPLAY_PORT` to a different port in the same
test process. Keep only Loudness open on the desktop while the saved Preset
also includes Spectrum. Check that the desktop stream excludes Spectrum,
the independent stream has changing curves, and matching measurement
timestamps carry the same input peaks. Each stream maintains its own
baselines and history cursors.

### Identities and build profiles

Two independent choices describe every build. The identity decides which app it is; the Cargo profile decides how it is compiled.

| Identity  | Window title | Identifier                  | Used for                              |
| --------- | ------------ | --------------------------- | ------------------------------------- |
| `stable`  | PLVS         | `com.soundoer.plvs`         | What users install                    |
| `dev`     | PLVS Dev     | `com.soundoer.plvs.dev`     | Local development                     |
| `preview` | PLVS Preview | `com.soundoer.plvs.preview` | Installable test packages; no updater |

Each identity has its own settings, webview data and Agent Control discovery, so all three can be installed side by side.

The dev app checks the stable update feed but never installs from it. It runs unbundled, so on Linux
it reads the `linux-x86_64-deb` manifest entry; the feed publishes no bare Linux entry.

| Cargo profile | Trade-off                                | Used for                                |
| ------------- | ---------------------------------------- | --------------------------------------- |
| `debug`       | Fast to compile, slow to run             | Daily development and tests             |
| `release`     | Slow to compile, fast to run             | Packages and performance work           |
| `harness`     | `release` plus the capture test commands | `smoke:capture` and `soak:capture` only |

| Command                                             | Identity  | Profile   | Output under `src-tauri/target/` |
| --------------------------------------------------- | --------- | --------- | -------------------------------- |
| `npm run desktop:dev`                               | `dev`     | `debug`   | `dev-identity/debug/`            |
| `npm run desktop:dev-optimized`                     | `dev`     | `release` | `release/`                       |
| `npm run desktop:preview-nsis`                      | `preview` | `release` | `release/`                       |
| `npm run desktop:stable-nsis`, `desktop:stable-dmg` | `stable`  | `release` | `release/`                       |
| `npm run rust:test` (part of `npm run check`)       | `stable`  | `debug`   | `debug/`                         |
| Capture harness build                               | `stable`  | `harness` | `harness/`                       |

`release/plvs` is whichever of the three `release`-profile commands ran last. The dev `debug` build has its own directory because `cargo test` and a running dev app would otherwise fight over `debug/plvs`; see [ADR 0024](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0024-development-identity-target-directory.md). `plvs-cli` forwards to the `plvs` beside it, so the two are always built as a pair with the same identity.

`src-tauri/target/` is ignored by Git and can be deleted at any time. Everything in it is rebuilt on demand; the first dev build afterwards takes a few minutes.

To let an agent inspect or adjust the Workspace of the running dev app, open a second terminal:

```bash
npm run desktop:control -- inspect --json
npm run desktop:control -- workspace apply layout.json --json
npm run smoke:agent-control
```

Use `npm run cli:build` to build only the CLI package without starting the GUI. With no arguments it builds the stable-identity debug CLI; `desktop:control` is what builds the dev CLI.

`desktop:control` quietly builds the standalone CLI package incrementally, always with the same `dev-identity`, then forwards the arguments directly to the flat `plvs-cli` commands; the dev app must already be running. It does not depend on Agent Control / PATH in Settings, and it never discovers or changes an installed stable PLVS. The stable CLI uses the same flat commands but talks to the installed app through the stable identity. Windows uses a current-user named pipe; macOS and Linux use a private Unix socket. Linux requires a private `$XDG_RUNTIME_DIR` and verifies peer ownership with `SO_PEERCRED`. Visual Capture screenshots and recording work on all three desktop platforms; Linux supports measured-source audio but advertises only pointer-free recording. `smoke:agent-control` requires the current dev app in a visible normal window with no open surfaces or blocking editors. It verifies capabilities, inspect, Settings navigation, a screenshot and a 3-second silent recording, and writes artifacts plus the selected instance ID to `artifacts/agent-control-smoke/`. A successful run keeps the compatibility `smoke-report.json`; success or a caught product/cleanup failure writes the shared `result.json`. Formal evidence requires a clean worktree so its source SHA identifies the code that ran. Use `npm run smoke:agent-control -- --instance <id>` or `PLVS_INSTANCE_ID` with multiple workbenches. Without either, it discovers and pins the sole instance for the whole run, including cleanup.

`smoke:agent-control` is a development check of the current source. Releases do not run it locally:
`release-package-smoke.yml` runs the same scenarios against the exact release packages on the three
home runners (see [Release operations](release-operations.md#home-capture-runners)).
Ordinary hosted CI runs the protocol and orchestration tests; it does not certify native GUI
capture. Native capture still needs validation on each desktop
platform; Linux validation must use an unlocked real GNOME Wayland session with the window visible.

### Agent Control desktop evidence

Run the **Agent Control Acceptance** workflow manually from Actions with a full commit SHA on
`main`. Each desktop runner builds the dev app for that commit, uses a temporary profile, and
checks the desktop suite, File Dialogue restart, configuration relaunch, Window, Workbench, and
Live Source reconnect. The summary lists the six scenarios individually on each platform.
The workflow uploads a JSON summary for each platform for 14 days. After a scenario fails,
the summary includes the recent command IDs and error codes from before cleanup. It uses the
machine-wide rig lease and runs independently of stable release gates.

Each runner writes the full traces, logs, screenshots, and recordings under
`artifacts/agent-control-workflow/<run-id>-<attempt>/details/`. These files can include local paths,
device and monitor names, and window pixels. The runner workspace is reused and later checkouts
may clean it. If a particular result needs long-term retention, copy its run directory to private
storage with the full commit SHA, platform, run attempt, and Actions link.

### macOS Dock lifecycle verification

On macOS, run `node scripts/macos/check-dock-policy.mjs` for the AppKit frame and visibility
rules. The macOS native CI job runs this same check, including on changes limited to the
test or its runner. It compiles and executes assertions against the policy header without
opening windows. Actual window lifecycle and Spaces behavior need a desktop session.

After macOS Dock window-lifecycle changes, build the packaged dev app with
`npm run desktop:dev-optimized -- --bundles app`, then run
`node scripts/smoke-macos-dock-lifecycle.mjs [app-executable] [evidence-directory]` in an unlocked
desktop session. It launches only its own isolated dev profile, repeatedly cancels Theme/Profile/Feedback
editors on both edges, transfers an editor through both window forms, waits through the real
one-minute Settings and toolbar/panel retirement intervals, and verifies recreation. It stops its
owned process and retains commands, native logs, build fingerprints, and results. Preview pixels,
dirty-draft behavior, focus, full-screen Spaces, and restart persistence still require native UI review.

### macOS Dock reservation diagnostics

These interactive checks use a disposable host window and write results under
`artifacts/macos-dock-reservation/`. Use a dedicated desktop session. The integration
check temporarily changes Dock settings.

- For the isolated Accessibility probe, run `node scripts/verify-macos-dock-reservation.mjs`
  with Accessibility permission already granted to PLVS Dock Probe.
- For the app path, start an undocked dev workbench with Accessibility access, set
  `PLVS_INSTANCE_ID` to its instance ID and run
  `node scripts/smoke-macos-dock-reservation.mjs <path-to-dev-cli>`. Set
  `PLVS_SECOND_INSTANCE_ID` to a second undocked dev workbench to exercise display
  ownership on both edges. Without it, that scenario remains unverified.

## Linux Dock verification

After building the dev app, run `node scripts/smoke-linux-dock.mjs [dev-executable] [output-directory]`
on an unlocked, single-monitor desktop at 1x display scale with `xprop` and `xwininfo` (`x11-utils`)
installed. A debug executable
needs its Vite server running with `TAURI_ENV_PLATFORM=linux`; `npm run desktop:dev` configures that
environment normally. The smoke launches its own isolated dev instance without a `GDK_BACKEND`
override, verifies that the default selects X11/XWayland, and
does not change an existing workbench or use the capture rig.

It captures the normal Views menu and checks top/bottom reservation, repeated height changes and screenshot dimensions, toolbar and
Settings presentation, native RGBA visuals and input-focus hints, suspension/resume, exit,
persisted restart, and abnormal process cleanup.
If the session also offers native Wayland, a second isolated instance verifies that Dock is refused.
Screenshots, command responses, executable checksum, session information and `result.json` are saved
under `artifacts/linux-dock-smoke/` by default. This is development evidence, not release acceptance.
Review screenshots as well as the report. Multi-monitor hotplug, mixed scale factors, keyboard
interaction and full-screen stacking still need native desktop review; record whether the session
is local or reached through RDP.

## Experimental Linux capture verification

Use `npm run desktop:linux` to launch the dev app with its dev identity. This
entry point requires system FFmpeg/FFprobe in `/usr/bin` (or an absolute `PLVS_FFMPEG_DIR` override)
and stages only the CLI as a sidecar. It does not produce a redistributable Linux package. In WSL,
keep a separate Linux dependency/build directory; do not share Windows `node_modules` or `target`.
The dev identity enables Agent Control by default. Verify the live Linux transport with
`npm run desktop:control -- capabilities --json` and
`npm run desktop:control -- inspect --json`. The endpoint is a mode-`0600` Unix socket under the
private `$XDG_RUNTIME_DIR`. Linux Visual Capture uses WebKitGTK snapshots for PNG screenshots and
H.264 MP4 recording with optional measured-source AAC audio; keep the real display session
unlocked and the PLVS window visible. Recording always encodes with `/usr/bin/ffmpeg` (ADR 0037),
whatever `PLVS_FFMPEG_DIR` says; set an absolute `PLVS_RECORDING_FFMPEG` to try another FFmpeg, or
a path that does not exist to see the unavailable-recording reporting. The release-package smoke
needs Ubuntu's `ffmpeg` on the Linux runner and reports its absence as a rig problem.

On a Linux development desktop with PulseAudio or `pipewire-pulse`, install `pactl`, `paplay`,
and FFmpeg/FFprobe, then build the current capture harness and run:

```sh
cargo build --manifest-path src-tauri/Cargo.toml --profile harness --bin plvs --features capture-harness,dev-identity
PLVS_FFMPEG_DIR=/usr/bin npm run smoke:capture:linux
```

The Linux smoke creates a temporary null sink, plays the asymmetric stereo fixture into it, and
compares live monitor capture with file analysis using the existing tolerances. It checks sample
rate, channel count, and dropped chunks, removes its sink afterward, and does not change the
default output. Missing tools, unsupported module loading, or stale harness binaries are rig
errors (exit 2); metric disagreement is exit 1. Passing in WSLg verifies the protocol path only;
native Linux desktop, device-switching, multichannel, and long-running soak checks are still needed.

## Hardware Display

PLVS drives a Guition ESP32-P4 7" or 10.1" LCD V2 board over USB with PLVS Firmware.
It is off until **Hardware Display** is turned on in Settings
([System Settings](user/system-settings.md#hardware-display)); Agent Control sets it as
`settings update` field `hardwareDisplay` and reports the connection under `runtime.hardwareDisplay`.
The setting (`src/hardwareDisplay/hardwareDisplay.js`) is a global preference shared by every Workbench, like
the update preferences: Rust hydrates it into each Workbench's settings and strips it from the
per-Workbench settings domain, so the dev app keeps its own in `.dev-data`. It names the Workbench that drives the display by `workspaceId`; only that
Workbench's bridge starts the link. The first selection defaults to Main. Even after retirement,
the saved ID and name stay in the shared setting until the user chooses again. This prevents
an unrelated source from appearing on a connected display. A serial port opens in one process
only. During handover the old
Workbench stops when it reads the changed setting (about a second, through the multi-instance
settings refresh), and the new one retries every second until the port is free. Each Workbench
publishes its link status in its instance `trayState` (`hardwareDisplay`), which Settings, the Tray
and Agent Control read for the Workbench driving the display.

Enumeration checks the USB VID and PID (`303a:4001`) and the exact product name
(`Guition ESP32-P4 7"` or `Guition ESP32-P4 10.1"`) without opening a port. A generic
TinyUSB device on that VID and PID is insufficient. The selected USB serial number
identifies a physical display across reconnects. While searching for a missing serial,
the link reports a sole alternative after two seconds of consistent scans. The driving
Workbench checks the saved device list, firmware lock and current USB inventory before
using the normal Settings selection path. This restores the other display's own
Workbench and view before any content is sent. The worker continues to open only
its assigned serial. The Hello model must agree with the product name. After
opening that port it lowers RTS before DTR, which leaves the display
running, and discards input received in the first 300 ms. A port held by another process (another
Workbench, or a serial monitor) reports `inUse`; serialport reports that as `NoDevice`.

To record a long run, set `PLVS_HARDWARE_DISPLAY_RECORD` to a file when starting PLVS. The link adds one JSON line every
few seconds and at each change of the connection; summarise them with:

```sh
node scripts/hardware-display-report.mjs <record.jsonl>
```

Use a fresh recording for each run on one display. The summary counts every handshake
after the first as a reconnect, including intentional reconnects and reopened ports.
It reports damaged frames, stalls, display restarts and free memory with its change per hour.
The host byte counter starts over on port open, while the display's uptime and frame
counters continue across a reconnect unless the device restarted.

For Guition performance measurements use an optimized dev app and Dev Performance
firmware. Choose a fresh file for each run. The recorder appends one `performance`
event per valid DeviceStatus sample, normally every second, independently of the
five-second status log. The JSONL file stays local at the requested path until
you delete it. Samples contain only counters, timing and numeric state identifiers.
Raw USB text is discarded. With the environment variable unset no file is written.

The report groups `performance` by connection. Check `samples`, `elapsedMs` and
`gaps` before comparing runs. Rates use the total sampled time. Compare
`redrawsPerSec` with `motion` for Spectrogram, Waveform and Loudness. A null
`longestGapMs` means there was no measurable interval. For panels that stopped
moving, also inspect the individual samples. The `msPerSec` spans can overlap.
See the [sample layout](hardware-display-protocol.md#dev-performance-sample).
Stable, Dev Normal and older unmarked firmware provide only ordinary link statistics.

`src-tauri/src/hardware_display/` owns the port, COBS framing with CRC-32, CBOR, the handshake and
heartbeats. `src/hardwareDisplay/HardwareDisplayBridge.jsx` decides what the display shows: this
Workbench's displayed readings, Profile statuses and Theme colours, in a mirror of its main
workspace layout (`layout/layout.js`), built by the same functions as the desktop panels
(`protocol/content.js`). The display's
Header buttons run through the same transport functions as the desktop Header, with each button
refused where it does not apply rather than toggled.

The wire protocol is specified in [Hardware Display protocol](hardware-display-protocol.md). Keep the application and the display protocol versions independent.

## Ubuntu Preview package

On Ubuntu 24.04 x86_64, run `npm run desktop:preview-deb`. It builds the optimized application and
CLI with `preview-identity`, packages embedded frontend assets, and writes a `.deb` under
`src-tauri/target/release/bundle/deb/`. It does not publish anything. The Preview updater is disabled;
do not add the capture-harness or dev identity features to the package.

The builder clears the inherited resource map before loading the complete Preview resource map.
Without that reset, recursive config merging maps both the stable and Preview manifests to
`plvs-agent.json`, making the installed identity depend on copy order. Keep the config order intact.

The Preview deb sets `mainBinaryName` to `plvs-preview` and ships its CLI as `plvs-preview-cli`, so
its executables, icons and desktop entry never collide with the stable deb's and the two packages
install side by side without `Conflicts` (ADR 0036). The Rust build scripts emit the same names as
`PLVS_HOST_BINARY` / `PLVS_CLI_BINARY`; keep them in step with `tauri.linux-preview-deb.conf.json`.

The deb fetches checksum-pinned FFmpeg/FFprobe and installs them below
`/usr/lib/plvs-preview/sidecars`; it never owns, replaces, or depends on Ubuntu's
`/usr/bin/ffmpeg`. Stable packages use `/usr/lib/plvs/sidecars`. See
[ADR 0033](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0033-linux-deb-bundles-private-ffmpeg-sidecars.md). Build on the stated baseline;
building on a newer distribution can silently raise the required glibc version.

`scripts/verify-linux-deb.sh <package.deb> <output-directory> <fixture-directory> [companion.deb]`
installs, checks, and removes the package. With a companion (the other identity's deb), it installs
both, launches both, removes the primary package and checks that the companion still verifies and
launches; `preview-build.yml` passes a stable deb built from the same commit. It requires root **inside a disposable Ubuntu 24.04 system** with the marker file
`/etc/plvs-disposable-package-rig`; never run it against a personal desktop. Provision the test
tools `python3`, `xvfb`, `xauth`, `dbus-x11`, `pulseaudio`, and `desktop-file-utils` there first.
The script refuses an existing PLVS installation and any system FFmpeg executable. It checks the
private package-owned sidecars and identity, decodes representative codecs, starts the installed GUI as an unprivileged
user under Xvfb with a private PulseAudio null sink, and checks CLI instance discovery. Its logs,
package inventory, checksum, and JSON diagnostics go to the output directory. Uninstallation must
remove PLVS binaries, desktop integration, and private sidecars while preserving user data.

This package smoke does not validate the GUI file-picker interaction, physical devices, accelerated
rendering, or native Wayland/X11 desktop integration. Run `npm run smoke:file-analysis` against the
fetched sidecars separately and retain the native desktop/soak milestones.

For an automated fresh-system check, install `debootstrap` on the Ubuntu build host and run
`sudo bash scripts/verify-linux-deb-clean.sh <package.deb> <output-directory> <fixture-directory>`.
It bootstraps a
temporary Ubuntu userspace, runs the package verifier in private mount/PID namespaces, preserves
the logs, and removes the temporary root. Pass the fixture directory generated by
`scripts/generate-sidecar-fixtures.mjs` as the third argument. It never installs the package on the
build host.

The manually dispatched `preview-build.yml` accepts `platform=linux` or `platform=windows`
(default). Supply an explicit full commit SHA and unique request ID. It runs the full repository
gate, builds only the selected platform, runs real file-analysis and package tests, and promotes
the exact tested artifacts through a Draft Pre-release. Linux publishes one commit-labelled deb;
Windows publishes its installer and Portable ZIP. Official versions, updater metadata, and website
deployment are separate. Follow `.agents/skills/plvs-preview-build/SKILL.md` for dispatch and verification.
