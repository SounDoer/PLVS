# PLVS CLI

PLVS installs `plvs-cli` for diagnosis and automation of the running desktop app. Commands are
organized directly by the product resource or operation they address:

Linux builds support the live Agent Control command surface, using the same identity directory as
the GUI under `$XDG_DATA_HOME` or `~/.local/share`. Linux Visual Capture supports PNG screenshots
and H.264 MP4 recording of the visible PLVS WebView, with optional AAC audio from the measured Live
source; it does not capture the system pointer. The Ubuntu deb packages use checksum-verified
FFmpeg/FFprobe copies under `/usr/lib/plvs/sidecars` (stable) or `/usr/lib/plvs-preview/sidecars`
(Preview) for file analysis; they neither replace nor depend on `/usr/bin/ffmpeg`. Those copies
contain no video encoder, so Linux recording needs Ubuntu's own FFmpeg: install it with
`sudo apt install ffmpeg`, then restart PLVS. Without it, screenshots still work and
`visual describe` reports recording as unavailable with that remedy. Linux development file
analysis uses system FFmpeg/FFprobe selected by the development launcher.

```text
plvs-cli doctor
plvs-cli instances --json
plvs-cli schema list --json
plvs-cli schema get app.inspect --json
plvs-cli inspect
plvs-cli panel ...
plvs-cli transport ...
plvs-cli device ...
```

`doctor`, `instances`, and `schema list/get` work when PLVS is closed or Agent Control is disabled.
`instances` lists the live workbenches belonging to the same Dev, Preview, or Stable
identity, including their Source-derived display names and runtime status. Every
running-app command controls or inspects the same state visible in an already-running PLVS window.
Without a selector, a running-app command keeps the existing behavior when exactly one workbench is
running. With several workbenches it returns `instanceSelectionRequired` plus the candidates rather
than guessing; older CLIs can still reach the coordinator compatibility endpoint. To choose a
workbench, copy its `instanceId` from `instances` and add
`--instance <instance-id>` before or after the command name:

```powershell
plvs-cli instances --format text
plvs-cli inspect --instance <instance-id> --json
plvs-cli --instance <instance-id> transport stop --json
```

For several commands in one automation process, set `PLVS_INSTANCE_ID` once instead. An explicit
`--instance` on a command takes precedence over the environment variable.

When a current CLI is placed beside an older, pre-multi-instance PLVS application, `instances`
represents its one running window with the synthetic ID `legacy`. Commands may target that ID with
`--instance legacy`; the CLI removes the selector before forwarding the otherwise unchanged command
to the older application. If that application is not available to Agent Control, the list is empty.

Those commands require Agent Control to be enabled in Settings and are available on Windows,
macOS, and Linux. Individual native capabilities may still be
platform-specific. The CLI never starts PLVS implicitly or edits its store behind the running app.

## Install Location

Installed builds place the CLI next to the desktop binary.

Windows:

```powershell
& "$env:LOCALAPPDATA\PLVS\plvs-cli.exe" --help
```

macOS:

```bash
/Applications/PLVS.app/Contents/MacOS/plvs-cli
~/Applications/PLVS.app/Contents/MacOS/plvs-cli
```

Ubuntu Preview:

```bash
/usr/bin/plvs-preview-cli
```

When Agent Control is enabled in Settings on Windows or macOS, a fresh terminal can run:

```powershell
plvs-cli --help
```

Portable builds may require the executable's full path.

On Windows, Agent Control adds the install folder to the user `PATH`. On macOS it links the bundled
CLI as `/usr/local/bin/plvs-cli` (`plvs-preview-cli` for Preview) and asks for administrator
authorization if needed. When another installation owns that name, PLVS leaves it in place.
Turning Agent Control off removes only its own link. PLVS does not edit shell startup files.
Full-path invocation always works, and the dev identity installs no link.
The Ubuntu stable package installs `plvs-cli` directly in `/usr/bin`; the Preview package installs
`plvs-preview-cli` there so that both packages can be installed side by side.

## Agent Discovery

Do not assume `plvs-cli` is on `PATH`. Use this order:

1. Try `plvs-cli` from `PATH`.
2. On Windows, read the installed CLI record:

```powershell
$plvs = Get-ItemProperty HKCU:\Software\SounDoer\PLVS -ErrorAction SilentlyContinue
& $plvs.CliPath doctor --json
```

3. On Windows, try the default install path:

```powershell
& "$env:LOCALAPPDATA\PLVS\plvs-cli.exe" doctor --json
```

4. On macOS, inspect the app-bundle manifest and run its CLI:

```bash
cat /Applications/PLVS.app/Contents/Resources/plvs-agent.json
/Applications/PLVS.app/Contents/MacOS/plvs-cli doctor --json
```

5. On macOS, try the user Applications folder:

```bash
~/Applications/PLVS.app/Contents/MacOS/plvs-cli doctor --json
```

6. On Linux, try the Ubuntu package path:

```bash
/usr/bin/plvs-cli doctor --json
```

A PLVS Preview installation uses `PLVS Preview.app` on macOS and `/usr/bin/plvs-preview-cli` on
Linux; its discovery manifest names its own identifier and CLI path.

Run `doctor --json` first to verify the installed runtime and bundled sidecars.

## Commands

```powershell
plvs-cli doctor [--json] [--out <file>]
plvs-cli instances <--json|--format text>
plvs-cli schema list --json
plvs-cli schema get <command-id> --json
plvs-cli completion <powershell|bash|zsh>
plvs-cli mcp
plvs-cli [--instance <instance-id>] <command> [options]
plvs-cli --help
plvs-cli --version
```

Use `plvs-cli --help` for the command families. The generated
[command catalog](../agent-control/generated/commands.md) is the complete static reference for CLI
paths, options, policies, and top-level wire parameters. The current families are:

- `inspect`, `capabilities`, `measurement`, `view`, `window`, `pointer`, `ui`, `visual`, and `wait`;
- `module`, `workspace`, `panel`, and `axis`;
- `preset` and `settings`;
- `theme` and `loudness-profile`;
- `config` and `update`;
- `transport`, `device`, `display`, and `dock`.

`workspace apply` accepts a file or stdin containing JSON `null` to remove all Workspace panels.
This is the layout value returned by `inspect` when the Workspace is empty.

`workspace reset` and `dock layout reset` are the Reset Layout actions of the Panels menu and the
Dock Panels editor. The Workspace reset preview includes the default panel controls, pins,
panel axes, and shared axis ranges.

The command catalog marks sharing, pairing, private invitations, firmware installation, destructive actions and operations that end the
connection as `risky`. Other changes are `ordinary`. The CLI treats both alike.

### Display sharing and status

Select the intended Workbench with `--instance`. Run `plvs-cli display inspect --json` to read
its revision, Web and Remote sessions, pending USB request and Hardware Display status.
On Windows and macOS, `remote.devices` lists each paired device's name, assignment,
current route in this Workbench and opaque `device` selector. When sharing is off you can still inspect, rename
and forget devices. Assignments require sharing. Each Workbench remembers
`remote.enabled` and `remote.connection` across launches. Check `remote.running` to see whether
the host started. If `remote.available` is false but `remote.enabled` is true, you can still
use the returned session to stop sharing. The command returns no invitation, link or QR code.

Every action below takes `--expected-revision <n> --json`. Use only a session or request from
the same Workbench. Inspect again after a refusal. Changes to a connection can occur between
reads without a revision change.

| Command                                                | Effect                                                                                                                                                                 |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `display start-web`                                    | Share the Workbench with invited read-only browsers on the private network.                                                                                            |
| `display stop-web --session <session>`                 | Disconnect this audience and invalidate its invitation.                                                                                                                |
| `display start-remote`                                 | Enable sharing using the saved connection mode.                                                                                                                        |
| `display stop-remote --session <session>`              | Disconnect this Workbench’s devices and keep their pairings.                                                                                                           |
| `display allow --request <request>`                    | Accept this pending cable request. The paired device can view the Workbench and control Live, including Clear, over USB and Wi-Fi. Inspect again to verify connection. |
| `display deny --request <request>`                     | Decline this pending cable request. Generic UI cancellation cannot decide a cable request.                                                                             |
| `display forget --session <session> --device <device>` | Revoke this device on this computer. Other devices keep their pairings.                                                                                                |

To manage a paired device, pass `--session <session> --device <device>` from the same
inspection and the expected revision. These actions use the Remote Display controls in Settings.

| Command                        | Effect                                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------------------- |
| `display assign`               | Move the device to this Workbench. Repeating the current assignment keeps the connection. |
| `display unassign`             | Disconnect the device from this Workbench and retain the pairing.                         |
| `display rename --name <name>` | Set a local name across Workbenches, up to 64 UTF-16 code units.                          |
| `display reset-name`           | Clear the local name and use the reported name.                                           |

An assignment or name change invalidates the old selector. This includes renumbering when
another device with the same name is renamed or forgotten. Restoring a previous name or
number does not reactivate an old selector. Inspect again before editing or forgetting the device.

Use `display remote-connection --session <session> --mode <auto|usbOnly>` with
`--expected-revision <n> --json` even while stopped. USB Only disconnects wireless
clients and cancels invitations. Check `connectionLocked` for the dev override.
Remote actions, including USB decisions, require Windows or macOS.
Check `capabilities` for available methods. Starting a service does not approve future devices.
In MCP use `plvs_query` for `display.inspect` and
`plvs_change_risky` for sharing and pairing.

### Invitations and screen power

Use `display inspect` for the Web viewer count, Remote invitation lifetime in seconds and
the opaque hardware connection handle. Each action requires `--expected-revision <n> --json`.
Invitation actions use the risky MCP tool. Open Settings in the main window before showing
or closing a code. Include `--expected-ui-generation <n>` from `ui inspect` for these four actions.
Showing a Remote code opens the Remote Display dialog if needed. Inspect again for the new
UI generation before closing the code. Closing the code leaves the dialog open.

To open the dialog without creating an invitation, use the Settings surface ID and its
`remote-display` choice with `ui decide` when offered. Close the nested `remoteDisplay`
surface with `ui close` to return to Settings before using Web QR actions.

| Command                                                                  | Effect                                                                                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `display show-web-qr` or `close-web-qr` with `--session <session>`       | Show or hide the existing Web code. Hiding it keeps the link valid.                                                      |
| `display show-remote-qr` or `close-remote-qr` with `--session <session>` | Show or dismiss a two-minute pairing code. Closing it cancels the pending invitation.                                    |
| `display copy-web-link --session <session>`                              | Write the current private link to the system clipboard.                                                                  |
| `display web-link --session <session>`                                   | Return the private URL including the fragment.                                                                           |
| `display rotate-web --session <session>`                                 | Disconnect existing viewers and replace the link. Inspect again for the new session.                                     |
| `display issue-remote --session <session>`                               | Return a fresh single-use pairing invitation and an independent cancellation ID. An existing valid code blocks issuance. |
| `display revoke-remote --invitation-id <id>`                             | Cancel that command-issued invitation before pairing finishes. To revoke a paired device use `display forget`.           |
| `display screen-power --connection <id> --power <on\|off>`               | Set the backlight from the driving Workbench using `hardware.connection`.                                                |

Anyone holding a valid invitation with network access can join within its scope. Remote
pairing allows Live control. Keep explicit results private. Terminal output, chat history,
clipboard managers and screenshots can retain them. A QR action acknowledges a request to
open the popover. Verify pairing separately using `display inspect`. If a scan
disconnects before confirmation, PLVS retires that invitation on disconnect
or timeout. Use `display issue-remote` to request a fresh one.

### Desktop actions

Pass `--expected-revision <n> --json` to each command. Use `desktop show-missing` to fill in
missing Loudness Profile metrics across Workspace and Dock Stats. Use `desktop copy-prompt`
to copy the Prompt Starter or `desktop retry-autostart` to retry a failed Open at Login
initialization. Inspect Settings again to verify the outcome.

`panel add --module-id <module-id>` uses the same automatic placement as Add Panel in
the undocked Workspace. If pins prevent placement, inspect `workspace.placement` for the
affected panels. Use `panel confirm-placement --placement <id>` only for that notice.
A layout change can invalidate it or require a fresh decision.

For an open close dialog, also supply `--surface-id <surface-id>` and
`--expected-ui-generation <n>` from `ui inspect`. Use
`desktop close-choice --choice <quit|tray> --remember <no|yes>` or
`desktop save-and-quit --name <name>`. Retiring one of several Workbenches removes
its local settings. This choice cannot be remembered. Save and Quit creates a Preset
first. These commands acknowledge the request before closing. Inspect again if the window
remains open. In either the desktop or Dock dialog, cancel an unfinished name entry
before submitting a new choice, even if switching to Tray has hidden the field.

### Hardware Display firmware

On the driving Workbench, run `firmware inspect --json` before each action. It reports the
current model, version, offer, minimum desktop version when applicable, notes, transfer
phase, progress, failure stage and opaque handles. All actions require
`--expected-revision <n> --json`. Use the current handle even when the version is unchanged.

1. Run `firmware check --connection <id>`. This respects existing automatic download preferences.
2. Optionally run `firmware stage --target <id>` to download and verify the offered package.
3. Run `firmware review --target <id>` to open the existing details. Wait for the review to be visible and on top, including in Dock. Inspect again and wait for
   `reviewing: true` with a current target. Hiding the window, opening another dialog over
   the review or reopening the offer invalidates the previous confirmation target.
4. Confirm the exact offer with `firmware install --target <id> --version <version>`.
   Keep the display connected and the computer awake. Poll inspection through reboot.
   Acceptance means the request started. Check the returned version before reporting success.
5. After failure use `firmware retry --target <id> --version <version>` only for the current
   attached review. Use `firmware dismiss --target <id>` to dismiss an idle review or failure.
   A disconnected failure can only be dismissed. Inspect after any interruption.

Install and retry require the risky MCP tool. The official update path verifies the package,
model and connection. These commands accept no file, arbitrary version or download address.
See [Hardware Display](hardware-display.md#update-plvs-firmware) for recovery and device checks.

### MCP server

`plvs-cli mcp` serves the same running-app commands to an AI client as a local MCP server over
standard input and output. The client starts it. See
[Connect an AI Client with MCP](agent-control.md#connect-an-ai-client-with-mcp) for setup.
The date-based MCP protocol version is negotiated with the client during initialization.
The server advertises only the `tools` capability. Listing resources or prompts returns JSON-RPC
`-32601` (method not found).
The `protocolVersion` field in `plvs_capabilities` reports the PLVS Agent Control protocol
used between the adapter and the running app.

The tools cover capabilities, inspection, command discovery, queries, waits, screenshots, exports,
ordinary changes, and risky changes. Call `plvs_describe` with no arguments for command families,
with `family` for that family's commands, or with `command` for one command's wire parameters.
Revisions, dry runs, refusals, and app errors follow the CLI contract. Successful changes can return
a new revision and updated state for the next edit. A wait returns `stillWaiting` after at most
45 seconds and is called again, so a `measurement wait-until` hold can be at most 45 seconds
through MCP and restarts in each call. Screenshots come back as images.

Paths given to the MCP server must be absolute. A leading `~` is expanded. A JSON document parameter
can be read from a local file through the tool's `files` argument. Query results are returned inline.
Use `plvs_export` to create a file from a supported document, File report, Statistics CSV, or
completed recording. Pass the same query parameters described by `plvs_describe`. For a recording,
use command `visual.recording.inspect` with its `recordingId`. The tool saves a new file to Downloads
by default. Use `saveTo` to select a file or existing folder under your home or Downloads folder.
Files already at the destination are preserved. The result includes the path as `out`, or
`recording.artifact.out` for a recording.

## Shell Completion

`completion` works offline and prints a script generated from the same checked command manifest as
the parser and command catalog. PLVS does not modify shell profiles. Load the output from your own
profile, for example:

```powershell
plvs-cli completion powershell | Out-String | Invoke-Expression
```

```bash
source <(plvs-cli completion bash)
```

```zsh
source <(plvs-cli completion zsh)
```

Completion is intentionally static: it covers command paths, options, and declared enum values,
but does not contact the running app to suggest live IDs.

### Offline command schema

`schema list` returns a compact ordered catalog; `schema get` returns one full manifest entry:

```powershell
plvs-cli schema list --json
plvs-cli schema get visual.recording.start --json
```

These commands describe the installed CLI and never contact PLVS, so they work with PLVS closed,
Agent Control disabled, a different running app version, and on platforms without live-control
transport. An unknown command ID or option returns `invalidArguments` and exit `3`.

Static schema, runtime capabilities, and dynamic descriptions answer different questions:

1. `schema` reports syntax and structural input known by the installed CLI.
2. `capabilities` reports methods and feature availability accepted by the running app.
3. Family `describe` commands report current resources, choices, limits, and effective state.

`appVersion` and `cliVersion` in capabilities are independent build identities and may differ.

The library families share one shape:

```powershell
plvs-cli <preset|theme|loudness-profile> list --json
plvs-cli <preset|theme|loudness-profile> export <--all|--ids <id,...>> --json [--out <file>]
plvs-cli <preset|theme|loudness-profile> import <file|-> --json --expected-revision <n> [--dry-run]
```

Measurement Control reads the latest unscrumbed LIVE semantic sample:

```powershell
plvs-cli measurement describe --json
plvs-cli measurement inspect --json
plvs-cli measurement spectrum --panel-id <id> [--resolution <octave|third|sixth|twelfth|full>] --json
plvs-cli measurement wait --after-generation <n> [--after-sequence <n>] [--timeout-ms <n>] --json
plvs-cli measurement wait-until <file|-> [--timeout-ms <n>] --json
plvs-cli measurement reset-hold --panel-id <id> --expected-revision <n> --json
plvs-cli measurement reset-true-peak-max --panel-id <id> --expected-revision <n> --json
plvs-cli panel hold-slow --panel-id <id> --duration-ms <100..10000> --expected-revision <n> --json
plvs-cli panel rename --panel-id <id> --title <title> --expected-revision <n> --json
plvs-cli panel reset-title --panel-id <id> --expected-revision <n> --json
plvs-cli panel pin --panel-id <id> --expected-revision <n> --json
plvs-cli panel unpin --panel-id <id> --expected-revision <n> --json
```

Spectrum, Stereo Map, Polar Level and Level Meter use the same `maxHold` panel setting.
Use `off`, `decay` or `hold`. For Spectrum, Stereo Map and Polar Level, inspection keeps
the configured `decay` value in Snapshot and File. The chart treats it as `off`.
In File, selecting `hold` includes recorded peaks from the start through the latest
analyzed position or the selected Snapshot time. Switching it off and on restores
those peaks. `measurement reset-hold` is unavailable in File and Snapshot.

Replace Spectrum's `maxMode` with `maxHold`, map the old
`maxHold` boolean to `off` or `hold`, and rename Level Meter's `peakHold` to `maxHold`. Replace `3s` and `infinite` with
`decay` and `hold` respectively. Use `samplePeakMax` for the Level Meter readout in `readoutByMode.peak`
and `peakMarkers` for Spectrum’s former `peakLabels` toggle. The CLI rejects the old fields and values.

In Peak mode the readout and line are independent. During Live measurement, use
`measurement reset-sample-peak-max --panel-id <id>` from the Sample Peak Max readout
or Hold line, and `measurement reset-true-peak-max --panel-id <id>` from the True Peak Max
readout or marker. Each command resets one metric across all channels and Level Meters
in the current measurement. `measurement reset-hold` on a Hold line also resets shared
Sample Peak Max. On a Decay line it clears only that panel. All require
`--expected-revision <n> --json` and leave Playback Max unchanged.

Axis updates, panel updates and Snapshot selection also accept `--steps <2..60>` and
`--duration-ms <0..10000>`, which apply the change as evenly spaced steps so a recording shows a
zoom, pan or scrub as motion; see [Axis Control](../agent-control/axes.md#paced-changes).

Use `panel rename` for a nonblank custom title and `panel reset-title` to restore automatic naming.
Both keep the existing panel, placement, controls, axes and pin. `panel reset` resets controls.

Exit panel fullscreen before using `panel pin` or `panel unpin` to change the pin state.

The two resets and Slow Trace reproduce chart clicks and press-and-hold on a panel; see
[Measurement Control](../agent-control/measurements.md#chart-gesture-resets).

`measurement spectrum` returns the band levels behind one Spectrum panel's curve, read from what
that panel last drew in Live, Live history, or File mode, with its Max curve and most prominent peaks. See
[Measurement Control](../agent-control/measurements.md#spectrum-readout).

Live results can include a `precisionLimited` list of metric paths. A listed number is an estimate.
A listed null value is too uncertain to display. Profile comparisons use the displayed precision.

The aggregate reads and waits measure Live capture. Use the `displaySource` field of
`measurement inspect` to see what is on screen. Use `transport file report` for whole-file results. See
[Measurement Control](../agent-control/measurements.md) for freshness, null reasons, profile
evaluation, and revision behavior, and
[Measurement Wait](../agent-control/measurement-wait.md) for identity waits, bounded predicates, hold
durations, and timeout semantics.

View Control reads and changes the persistent working-view scene:

```powershell
plvs-cli view describe --json
plvs-cli view inspect --json
plvs-cli view update <file|-> --expected-revision <n> --json [--dry-run]
plvs-cli view reset --expected-revision <n> --json [--dry-run]
```

It covers Always on Top (`pinned`), Focus View, surface opacity for the window and the Dock, and macOS
Glass. See
[View Control](../agent-control/view.md) for strict patch validation, platform availability, Dock
suspension, and native rollback behavior.

Window Control reads the main window and its monitors, sets its inner size or its position on a
monitor in CSS pixels, maximizes, restores or minimizes it, and hides and shows it as the tray does:

```powershell
plvs-cli window inspect --json
plvs-cli window resize --width <css-px> --height <css-px> --expected-revision <n> --json
plvs-cli window move --monitor <monitor-id> --x <css-px> --y <css-px> --expected-revision <n> --json
plvs-cli window hide --expected-revision <n> --json
plvs-cli window show --expected-revision <n> --json
plvs-cli window locate --expected-revision <n> --json
plvs-cli window maximize --expected-revision <n> --json
plvs-cli window unmaximize --expected-revision <n> --json
plvs-cli window minimize --expected-revision <n> --json
```

A size that does not fit the current monitor fails instead of being shrunk. On native Wayland,
`capabilities` omits `window move` and `window minimize`, whose results cannot be verified on
that backend. Hide, Show, and Locate remain available. Locate brings the target Workbench forward
and briefly highlights it in its Accent color. See
[Window Control](../agent-control/window.md).

Workbench Control opens another workbench as a second launch does, and quits one workbench or all
of them as the Tray's Quit Workbench and Quit PLVS do:

```powershell
plvs-cli workbench open --expected-revision <n> --json
plvs-cli workbench quit --expected-revision <n> --json
plvs-cli workbench quit-all --expected-revision <n> --json
```

`open` returns the new workbench's `instanceId`; with several Workbenches open, `quit` requests
confirmation in the selected window. Check `ui inspect` and the instance list before assuming exit. See
[Workbench Control](../agent-control/workbench.md).

Tray Control inspects the menu on Windows, macOS, and Linux. On Windows and macOS it can also open
the panel at a Workbench or picker, activate an enabled choice, dismiss the panel, and capture it
with `visual screenshot --target tray`.

```powershell
plvs-cli tray inspect --json
plvs-cli tray open [--item <item-id>] --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli tray activate --item <item-id> --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli tray close --expected-revision <n> --expected-ui-generation <n> --json
```

Select the Workbench that advertises `features.tray` in `capabilities`. Use the revision and UI
generation from `tray inspect`. On Linux the desktop owns the popup, so use the individual command
families to act on the items it reports. See [Tray Control](../agent-control/tray.md).

Update Control reads the update state, runs Check for Updates once, opens update details, and installs a named update
as About's Install does; Auto Check and Auto Download are ordinary `settings update` fields:

```powershell
plvs-cli update inspect --json
plvs-cli update check --expected-revision <n> --json
plvs-cli update show-details --version <version> --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli update install --version <version> --expected-revision <n> --json
```

See [Update Control](../agent-control/update.md).

On macOS, pointer targets align with the actual client area in framed windows and Dock accessories.
Pointer Control moves the system pointer onto a named control for unattended tutorial recording,
without pressing anything; the operation itself is a separate command:

```powershell
plvs-cli pointer move --target <target-id> [--duration-ms <0..3000>] --expected-revision <n> --json
```

For a partially clipped target, `ui locate` reports the visible rectangle and
`pointer move` aims at its center. See [Pointer Control](../agent-control/pointer.md).

UI Navigation inspects and opens temporary application surfaces without exposing clicks, DOM
selectors, or confirmation actions:

```powershell
plvs-cli ui inspect <--json|--format text>
plvs-cli ui show settings --section <behavior|shortcuts|appearance|analysis|transfer|agent-control|hardware-display|about> --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui show panel-settings --panel-id <id> --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui show theme-editor --mode <create|edit|customize|duplicate> [--theme-id <id>] [--page <core|palettes|advanced>] --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui show loudness-profile-editor --mode <create|edit> [--profile-id <id>] --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui show feedback --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui show toolbar-menu --menu <sources|loudness-profile|panels|views|presets|status> --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui show dock-toolbar --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui show panel-help --panel-id <id> --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui show panel-fullscreen --panel-id <id> --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui show add-panel --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui show source-group --group <channels|mixes|output|input|applications> --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui show dropdown --control <target-id> --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui quick-tour <start|next|back> --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui scroll --target <target-id> [--axis <x|y>] (--to <top|bottom|left|right> | --by <px> | --percent <0..100>) [--duration-ms <0..3000>] --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui reveal --target <target-id> [--duration-ms <0..3000>] --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui targets --json
plvs-cli ui locate --target <target-id> --json
plvs-cli ui decide --surface-id <surface-id> --choice <id> --expected-revision <n> --expected-ui-generation <n> --json [--dry-run]
plvs-cli ui close <surface-id> --expected-revision <n> --expected-ui-generation <n> --json
plvs-cli ui cancel <surface-id> --expected-revision <n> --expected-ui-generation <n> --json
```

For an eligible Status warning, open the Status toolbar menu, then use `ui action` with
the current `dismissTarget`, revision and UI generation. Dismissal preserves the measurement.
A repeat or a target for an earlier warning is refused.

Use `--section hardware-display` to open Hardware Display settings in the main window
or Dock. Opening this section leaves the switch unchanged. Confirm a firmware installation
in the dialog or with the dedicated [firmware command](#hardware-display-firmware).

Run `ui targets --json` and look for entries with `kind: "scroll"`. Each reports the
window, supported axes and current range. Common targets include `scroll:settings`,
`scroll:panel-settings:<panelId>`, `scroll:stats:<panelId>` and `scroll:dock-strip`.
The same commands work in the main window and visible Dock accessories.

Choose one destination for `ui scroll`. For example, `--by -200` moves up 200 CSS pixels,
`--percent 50` moves halfway down, and `--to bottom` reaches the end. For horizontal
scrolling use `--axis x --by 200`, `--to left` or `--to right`. Read the actual position
with `ui locate --target scroll:settings --json`. A zero `maxLeft` or `maxTop` means the
content already fits along that axis.

Use `ui reveal` with a mounted target such as `setting:appearance.interfaceSize`,
`stat:<panelId>:<metricId>` or `dock-panel:<panelId>` to bring it into view without
focusing it. This can scroll nested areas in both directions. Both commands require
the latest revision and UI generation. Add `--duration-ms 350` for a smooth transition.
Use the returned tokens for the next command because scrolling Settings can change the
active section. If the window is hidden or the target becomes hidden or inert, scrolling
stops at its current position and the command reports `uiTargetNotVisible`. A hidden
window also returns this error when the target is already in position or the last
scroll update is still settling.

`app.inspect` remains the durable-state snapshot; `ui inspect` reports the selected workbench's
transient window, blocking editors, mounted surfaces, status conditions, and process-local
`uiGeneration`. `show` only opens, locates, or focuses and is idempotent for an exact target. A
toolbar menu opens as its toolbar button opens it, in the normal window or Dock. Settings uses its
Dock Settings window; Theme/Profile authoring uses a separate draggable window while Dock stays active. Open
shared editors and their drafts survive switching between Dock and the normal window. The Quick Tour card
is inspectable and closable; `ui quick-tour` starts it or moves between its steps. `close` and `cancel` invoke only
the exact surface's existing behavior. Dirty Theme and Loudness Profile cancellation opens the visible discard decision;
only the exact linked `editor-draft discard` command can confirm that decision. Event-driven
decisions are inspectable but cannot be fabricated. See [UI Navigation](../agent-control/ui.md) for
two-token concurrency, Panel behavior in normal/Fullscreen/Dock forms, multi-workbench selection,
safety, and errors.

Use `ui targets` to find a toolbar menu's `navigation` command and an open Select's read-only
`options`. Read `choices` in `ui inspect` before answering an open dialog with `ui decide`. Use
`editor-draft describe feedback` to discover operations for the Feedback draft, then use
`ui decide --choice send --dry-run` with its surface ID and the current UI tokens to preview the
payload. Send without `--dry-run` submits Feedback from any app identity. When a crash-report
prompt is open, its Send choice submits the saved report. Issue either Send command only when
you intend to transmit that data.

Editor Draft Control operates on an open Theme, Loudness Profile, Mix, Feedback, or
Welcome draft. For Mixes, open **Sources** and use its `add-mix` or `edit:<mix-id>` choice.
For Welcome, use the `update` surface with phase `preferences`. Inspect and patch the draft, then
use `ui decide --choice save` with fresh tokens to press Continue.

```powershell
plvs-cli editor-draft describe <theme|loudness-profile|feedback|welcome|mix> --json
plvs-cli editor-draft inspect <theme|loudness-profile|feedback|welcome|mix> <surface-id> --json
plvs-cli editor-draft patch <theme|loudness-profile|feedback|welcome|mix> <surface-id> <file|-> --expected-revision <n> --expected-ui-generation <n> --expected-draft-generation <n> --json
plvs-cli editor-draft undo theme <surface-id> --expected-revision <n> --expected-ui-generation <n> --expected-draft-generation <n> --json
plvs-cli editor-draft redo theme <surface-id> --expected-revision <n> --expected-ui-generation <n> --expected-draft-generation <n> --json
plvs-cli editor-draft discard <theme|loudness-profile> <surface-id> --decision-surface-id <surface-id> --expected-revision <n> --expected-ui-generation <n> --expected-draft-generation <n> --json
```

To save the exact reviewed draft, use:

```powershell
plvs-cli editor-draft save <theme|loudness-profile|mix> <surface-id> --expected-revision <n> --expected-ui-generation <n> --expected-draft-generation <n> --json
```

Save uses the editor's existing validation and save behavior, waits for persistence and editor
closure, and returns `savedId` plus the saved document. It rejects stale sources and all stale
tokens without discarding the draft, and accepts no dry-run or force option. After a persistence or
settlement error, inspect the saved resource and UI before any retry.
Saving a Mix also selects it as the current Workbench's Source.

Patch uses closed editor-specific operations and never Saves. `revision` protects durable state,
`uiGeneration` protects the surface stack, and `draftGeneration` protects the exact authoring
document. See [Editor Draft Control](../agent-control/editor-drafts.md) for atomicity, stale drafts,
Theme-only history, and the Cancel/discard workflow.

Visual Capture saves the actual rendered pixels of the running app. To crop a visible main-window
control or region, use
`visual screenshot --target-id <id> --out <file> --json` with an ID from `ui targets`.

To capture a Hardware Display, run `plvs-cli visual describe --json` on the Workbench
driving it. When `runtime.availableScreenshotTargets` includes `hardwareDisplay`, run
`plvs-cli visual screenshot --target hardware-display --out board.png --json`.
This saves one frame over the existing link as a lossless PNG in the display’s viewing
orientation. Supported sizes are 1024 × 600 on Guition ESP32-P4 7"
and 1280 × 800 on Guition ESP32-P4 10.1".
The same target is available through MCP with `params.target.kind` set to `hardwareDisplay`.

Hardware Display is available in all desktop builds and starts off. With no compatible
connection or older firmware, the command returns `targetUnavailable`. It never opens a
port or changes the display selection. Capture `--target workspace` separately for
comparison. Live may advance between captures. A still image cannot measure physical
brightness or motion quality.

Dock accessory screenshots capture the complete visible client area, including when the screen
constrains the editor's size.
Agent Control never takes keyboard focus from the app you are using. When PLVS is covered, or
minimized on macOS, a window screenshot raises it into view without activating it; a recording restores a
minimized window wherever the system allows it (not under Wayland). A hidden window reports `windowHidden` until `window show`. If you cover
or minimize PLVS during a main-window or workspace recording, PLVS leaves the window in place.
The recording repeats the last frame until new frames arrive. The agent can find the pause and
recovery in the recording's `renderStalled` and `renderResumed` events. See
[Background windows](../agent-control/visual.md#background-windows).
Screenshots and recording are available on Windows, macOS, and Linux. The recording-only `dock`
target is available on Windows and macOS and includes the strip, toolbar, open editor, and any
desktop visible behind transparent surfaces:

```powershell
plvs-cli visual describe --json
plvs-cli visual screenshot <--target <main|workspace|panel|dock-header|dock-editor|dock-update|dock-import|dock-settings|tray|hardware-display> | --target-id <target-id>> [--panel-id <id>] [--expected-revision <n>] [--expected-ui-generation <n>] --out <file.png> --json
plvs-cli visual recording start --target <main|workspace|dock> [--audio <none|measured-source>] [--cursor <none|visible>] [--indicator <visible|hidden>] [--fps <15|30|60>] [--max-duration-seconds <1..1800>] [--expected-revision <n>] --json
plvs-cli visual recording inspect <recording-id> --json
plvs-cli visual recording wait <recording-id> [--timeout-ms <100..300000>] [--out <file.mp4>] --json
plvs-cli visual recording stop <recording-id> [--out <file.mp4>] --json
```

Windows recordings keep video and measured-source audio on the same monotonic timeline,
including startup and encoding delays. A short black lead may appear before the first captured
picture is available; it preserves elapsed time rather than advancing later pictures.

The recording indicator defaults to visible. For guide videos, pass `--indicator hidden` to hide
the PLVS recording dot for that recording only, including normal, Fullscreen, and Dock views.
This does not change recording status or stop/wait control; the next recording defaults to visible.
Inspecting a past recording leaves the current recording's indicator alone. A Dock recording
follows the toolbar side of the strip when it moves between the top and bottom edges.

Live recordings default to the measured source; File recordings default to `none`, and an explicit
File `measured-source` request fails. Linux advertises only `--cursor none`; its measured-source
recording uses the same PCM, fixed AAC shape, and gap accounting as Windows and macOS. On Linux,
recording encodes with `/usr/bin/ffmpeg`; when that lacks the libx264 encoder, `visual describe`
reports `recording.available: false` with `recording.unavailable`, and `visual recording start`
fails with `recordingEncoderUnavailable`, naming the missing encoders and the remedy
`sudo apt install ffmpeg`. `plvs-cli doctor` shows the same result as its
`visual-recording-encoder` check. Recording
output is finalized by `wait` or `stop`, not `start`. See
[Visual Capture](../agent-control/visual.md) for target meaning, revision correlation, audio gaps,
lifecycle, limits, retention, output-file behavior, and stable errors.

`preset list` predates them and belongs to Preset Control; `preset export` and `preset import` are
Library Transfer. Loudness Profile Control additionally provides:

```powershell
plvs-cli loudness-profile describe <id> --json
plvs-cli loudness-profile select <id|off> --expected-revision <n> --json [--dry-run]
plvs-cli loudness-profile create <file|-> --expected-revision <n> --json [--dry-run]
plvs-cli loudness-profile update <id> <file|-> --expected-revision <n> --json [--dry-run]
plvs-cli loudness-profile rename <id> <name> --expected-revision <n> --json [--dry-run]
plvs-cli loudness-profile delete <id> --expected-revision <n> --json [--dry-run]
plvs-cli loudness-profile reorder <file|-> --expected-revision <n> --json [--dry-run]
```

See [Loudness Profile Control](../agent-control/loudness-profiles.md) for its document schema, mutation
semantics, and errors. Theme Control provides Appearance and authoring commands:

```powershell
plvs-cli theme inspect --json
plvs-cli theme describe <id> --json
plvs-cli theme select <id> --expected-revision <n> --json [--dry-run]
plvs-cli theme follow-system --expected-revision <n> --json [--dry-run]
plvs-cli theme create <file|-> --expected-revision <n> --json [--dry-run]
plvs-cli theme update <id> <file|-> --expected-revision <n> --json [--dry-run]
plvs-cli theme rename <id> <name> --expected-revision <n> --json [--dry-run]
plvs-cli theme duplicate <id> <name> --expected-revision <n> --json [--dry-run]
plvs-cli theme delete <id> --expected-revision <n> --json [--dry-run]
plvs-cli theme reorder <file|-> --expected-revision <n> --json [--dry-run]
```

See [Theme Control](../agent-control/themes.md) for Theme authoring, built-in permissions, selection
and fallback semantics, revision behavior, and editor blocking.

Mix Control lists, renames, and deletes saved Mixes. Use Device Control to select one.

```powershell
plvs-cli mix list --json
plvs-cli mix rename <mix-id> <name> --expected-revision <n> --json [--dry-run]
plvs-cli mix delete <mix-id> --expected-revision <n> --json [--dry-run]
```

See [Mix Control](../agent-control/mixes.md) and [Mix drafts](../agent-control/editor-drafts.md#mix-drafts).

**Complete Setup** exports the same `.plvsconfig` document as Settings. It includes saved Mixes
and their device and application identifiers. Use `--dry-run` to review the normalized backup.
The real command confirms replacement without a dialog. Version 3 replaces saved Mixes even when
the list is empty. Older files leave saved Mixes in place. Reset clears them.

```powershell
plvs-cli config export --json [--out <file>]
plvs-cli config import <file|-> --expected-revision <n> --json [--dry-run]
plvs-cli config reset --expected-revision <n> --json [--dry-run]
```

Configuration import validates or replaces the complete setup. A real import relaunches PLVS only
after the CLI has received its successful response; rediscover the new app session before issuing
another command.

Device Control uses the running app's same device-selection owner:

```powershell
plvs-cli device list --json
plvs-cli device inspect --json
plvs-cli device select <device-id|default> --expected-revision <n> --expected-generation <n> --json [--allow-measurement-restart] [--dry-run]
```

Selection accepts only `default` or an exact device or application ID returned by `device list`,
which also lists the running applications that Sources offers. Inventory changes use a
separate generation token and do not advance the global revision. A running Live switch requires
`--allow-measurement-restart`. See [Device Control](../agent-control/devices.md) for inventory fields,
Automatic semantics, dry-run, persistence/restart settlement, and copyable workflows.

### History Length

Set `historyRetentionSec` in a Settings update. In Live or File, switching between Off (`0`) and a
positive duration requires `--allow-measurement-restart`. This clears Live and exits Snapshot, deferred until return in File mode.
Switching between positive durations preserves both. See [History length](../agent-control/settings.md#history-length).

### Live Dialogue Detection

Use the boolean `liveDialogueDetection` in a Settings update to enable or disable Live detection.
It defaults to on. In either mode, changing it requires `--allow-measurement-restart` and starts a
fresh Live measurement. The File toolbar setting is independent. A change to the detector
while Live detection is on requires the same flag. In File, dry-run warns with
`liveResetOnReturn`. In MCP, use `plvs_change_risky` for a settings change with
`allowMeasurementRestart: true` and `plvs_change` for its dry run.

### File analysis automation

To enable Dialogue Detection for subsequent File analysis, read the current revision with
`settings inspect --json`, then send a Settings patch. For example, in PowerShell:

```powershell
'{"fileDialogueDetection":true}' | plvs-cli settings update - --expected-revision <n> --json
```

Use `false` to turn it off. Existing results keep their original analysis settings until reanalyzed.
[File Dialogue Detection settings](../agent-control/settings.md#file-dialogue-detection)

For the desktop batch queue, switch to File Mode and use `transport file batch enqueue` with a JSON
array of 1 to 128 paths. Pass the JSON file as the argument, or use `-` to read the array from stdin.
Relative paths resolve from the CLI's working directory. A later enqueue appends to the same queue.
Use `transport file batch inspect` to get the current revision, item IDs and available track indices.
Use those IDs with `choose-track` or `stop`. `cancel` and `resume` apply to the batch as a whole.

After `transport file analyze` or `transport file reanalyze` accepts a new run, pass its returned
`sessionId` and `runId` to `transport file wait <session-id> --run-id <n> --json` before reading
the report. Check for `outcome: "complete"`. [Waiting for a File run](../agent-control/transport.md#waiting-for-a-file-run)

To export selected File results as one Statistics CSV, pass their session IDs from
`transport inspect --json`. For example, in PowerShell:

```powershell
'{"sessionIds":["<first-id>","<second-id>"]}' | plvs-cli transport file export-statistics - --out statistics.csv --json
```

To configure the File summary bar, use a Settings patch such as
`{"fileSummaryMetrics":{"visible":["integrated","truePeak"]}}`.

Detailed payloads and behavior are documented in [Agent Control](../agent-control/README.md).

## JSON Contract

`doctor` defaults to concise human-readable output. Running-app mutations, actions, waits, and
queries that write files require `--json`; help does not. Other running-app queries accept either
`--json` or explicit `--format text`. Text mode uses grouped fields and tables for flat collections,
with no ANSI color. It rounds fractions to three decimals and writes units as PLVS shows them
(`LUFS`, `dBFS`, `dBTP`, `LU`); JSON keeps raw precision. In JSON mode, stdout contains exactly one UTF-8 JSON document followed by a
newline, with no banners, progress text, or ANSI escapes.

Every successful JSON response has:

```json
{
  "schemaVersion": 1,
  "ok": true,
  "result": {}
}
```

Every failed JSON response has:

```json
{
  "schemaVersion": 1,
  "ok": false,
  "error": {
    "code": "agentControlDisabled",
    "message": "Agent Control is disabled."
  }
}
```

Exactly one of `result` and `error` is present. `error.code` is stable machine-readable lower camel
case; `error.message` is for people and must not be parsed. `error.details` may provide structured
context. Consumers must ignore unknown fields. A conceptually present but unavailable value is
`null`; an optional concept that does not apply is omitted. Timestamps are UTC RFC 3339 strings,
and identifiers are opaque strings whose spelling carries no type or chronology.

The canonical v1 examples live in
[`shared/cli-v1-envelope-fixtures.json`](../../shared/cli-v1-envelope-fixtures.json).

### Doctor

`doctor --json` returns its diagnostic report under `result.report`:

```json
{
  "schemaVersion": 1,
  "ok": true,
  "result": {
    "report": {
      "status": "warning",
      "summary": { "ok": 8, "warning": 1, "error": 0, "skipped": 0 },
      "checks": []
    }
  }
}
```

A completed report is a successful command even when it diagnoses an unhealthy installation. A
report with a required check in `error` state therefore keeps `ok: true` and exits `1`.
A failed `--out` write can also leave a complete response on stdout, as described under
[Output Files](#output-files).

### Running-app queries and global revision

Every running-app query returns one global `revision`:

```json
{
  "schemaVersion": 1,
  "ok": true,
  "result": {
    "revision": 44,
    "workspace": {}
  }
}
```

The revision advances when observable Workspace, Preset, Settings, View, requested Device selection,
Transport, or Dock control state changes. It is optimistic concurrency protection for one running
PLVS process, not a durable document version: it resets when PLVS restarts, so inspect again after
connecting to a new process. Device inventory generations, meter frames, and other continuously
changing measurements do not advance it. Queries never accept `--expected-revision`.

User and agent mutations follow the same rule. One atomic operation advances the revision once,
however many fields it changes, and changes that settle together as one observable operation
produce one increment. Dry runs, no-ops, validation failures, revision conflicts, live
measurements, capture state, and transient UI state never advance it.

UI Navigation has a separate `uiGeneration` for low-frequency transient facts such as a dialog
mounting, closing, or changing semantic target. It resets with the process and deliberately ignores
typing, hover, animation, and measurement frames. UI show/close commands require both concurrency
tokens: the global revision protects durable target resolution, while `uiGeneration` prevents an
agent from acting on a surface that changed after inspection. Screenshots may optionally check the
same UI token. See [UI Navigation](../agent-control/ui.md).

### State mutations

Every state mutation requires `--expected-revision <n>` and supports `--dry-run`. A successful
result includes:

```json
{
  "schemaVersion": 1,
  "ok": true,
  "result": {
    "dryRun": false,
    "changed": true,
    "revision": 45,
    "warnings": [],
    "state": {}
  }
}
```

A successful non-dry-run mutation has already been validated, revision-checked, committed to the
running application, and flushed to persistence when the command returns. There is therefore no
`persisted` field: success implies durable persistence, and a persistence failure fails the
command.

- `changed` is a boolean. A no-op returns `changed: false` and the unchanged `state`, and does not
  advance the revision, write persistence, or mark the active Preset dirty.
- `warnings` describe valid but noteworthy results and never represent failure. A family page
  documents the warnings it can produce.
- `state` is the complete resulting public state of the target, in the same shape its `inspect` or
  `describe` reports.

A dry run performs the same validation, revision check, final-state calculation, warning analysis,
and diff as a real mutation, and returns the same result shape. It does not change application
state, advance the revision, mark a Preset dirty, persist anything, make a native call, or create
an analysis request or history slab. `revision` remains the current real revision, while `changed`
and `state` describe what a real execution would produce.

The CLI never retries a `revisionConflict`. Inspect again, reconcile the user's intervening change,
and issue a new explicit mutation.

### Failures

Validation is atomic: if any submitted field is invalid, nothing is committed. Where a family
validates a document or patch, the response lists every independently discoverable problem at once
under `error.details.issues`, so a caller can correct them together. Each issue has a stable machine
`code`, a `path` into the caller's submitted JSON, and a human-readable `message`.

A name that does not exist is answered with the closest existing names. An `unknownControl` issue in
a Panel, Settings or View patch can carry `suggestions`, and its message says when the patch still
wraps its fields in the `controls`, `settings` or `view` object that inspection shows. A
`panelNotFound` error carries `details.suggestions` and `details.availablePanelIds`, and a
`uiTargetNotFound` error can carry `details.suggestions`. An unknown command names the closest
commands in its message, for example `measurement wait-until` for `wait-until`.

Error codes shared by every mutating family:

- `revisionConflict` — `details` carries `expectedRevision` and `currentRevision`.
- `persistenceFailed` — the state was committed in the running app but durable saving failed.
  `details.stateCommitted` is `true` and `details.revision` is the committed revision, which is not
  rolled back.
- `commitNotObserved` — the state was written but the app was not observed to render it in time.
  `stateCommitted: true` describes memory only; `details.persisted` separately reports whether the
  change also reached disk, and when it did not, the message names the persistence error.
- `requestNotSettled` — a queued command did not finish within the app's backstop, which stays below
  the broker timeout. It may still complete later, so inspect before retrying.
- `commandFailed` — an unexpected commit failure.

After a revision conflict or any failure that reports `stateCommitted`, inspect current state rather
than retry blindly.

Success `result.changed` and failure `error.details.changed` deliberately have different types. The
former is always a boolean; the latter, present only when a failure must identify a partial outcome,
is an array of public path strings.

### Actions

Transport start/stop and file analyze/reanalyze/restore/stop are actions rather than state mutations.
Actions require `--expected-revision`, do not accept `--dry-run`, and return `action`, `status`, the
latest revision, and final state:

```json
{
  "schemaVersion": 1,
  "ok": true,
  "result": {
    "action": "transport.live.start",
    "status": "completed",
    "revision": 45,
    "state": { "transport": {} }
  }
}
```

Transport source live/file, live clear, snapshot select/clear, and file select/remove/clear are
state mutations. They require `--expected-revision` and support `--dry-run`. Snapshot selection
uses `--offset-sec <seconds>` as the distance back from the newest retained loudness sample.
File offsets can reach media time zero, including the interval before the first measurement.
A Live chart cursor can extend beyond that sample and still report offset zero. Selecting an
offset explicitly replaces the chart cursor, even when the reported offset is unchanged.
The command fails when
the requested point is outside retained history instead of silently clamping; clearing returns to
the LIVE edge or current FILE result.

### Waiting for change

Use the broad snapshot and global revision as a control loop:

```powershell
plvs-cli inspect --json
plvs-cli wait --after-revision 44 --timeout-ms 30000 --json
```

`--after-revision` is required. `--timeout-ms` defaults to `30000` and accepts `100` through
`300000`. Wait is a query: it accepts neither `--expected-revision` nor `--dry-run`.

A change returns `outcome: "changed"`, `matchedImmediately`, and the latest `revision`. Timeout is
an error with code `timeout` and exit `5`, not a successful unchanged result.

## Exit Codes

| Code | Class                               | Examples                                                                                |
| ---: | ----------------------------------- | --------------------------------------------------------------------------------------- |
|  `0` | Success                             | Query or mutation completed; healthy or warning-only doctor report                      |
|  `1` | Runtime or system failure           | Native operation failed; output write failed; doctor found a required error             |
|  `2` | App unavailable for control         | App not running; Agent Control disabled; frontend not ready; CLI/host identity mismatch |
|  `3` | Invalid command input               | Unknown command; invalid argument; required revision omitted                            |
|  `4` | Current state refuses the operation | Revision conflict; blocking editor; wait limit reached                                  |
|  `5` | Wait did not complete               | Timeout or cancellation                                                                 |

Under `--json`, every failure that reaches the CLI parser emits the error envelope as well as its
nonzero process exit code. A thin-forwarder failure before the host starts can only report on
stderr and exits `2`.

## Output Files

One flag, two semantics. `doctor --out <file>` **tees**: stdout remains intact and the file receives
the exact same bytes. `<library> export --out <file>`, `config export --out <file>`, and
`transport file report <session-id> --out <file>` **move**: the file receives the pretty-printed
exported document, and `result.pack`, `result.configuration`, or `result.report` is replaced by
`result.out` in the envelope, so stdout does not carry a duplicate. The document and
`out` fields never appear together. With `--report-format markdown`, `transport file report`
moves `result.markdown` instead, and the file receives the Markdown text verbatim rather than
pretty-printed JSON. Visual screenshots and recording wait/stop also accept `--out`, writing
binary PNG/MP4 artifacts with metadata in the JSON response; see [Visual Capture](../agent-control/visual.md).
Library and configuration exports, File Statistics and reports, and visual artifacts replace an
existing destination only after the new output is ready. An interrupted write leaves the old file
intact. When the destination is a symbolic link to an existing file, the export replaces the target.
For commands without `--out`, capture their clean JSON stdout programmatically.

If `doctor --out` cannot replace its destination, the previous file is preserved. The full report
still goes to stdout, the write error goes to stderr, and the command exits `1`.

If an exported document cannot be written, the CLI prints one line on stderr and exits `1` while
stdout still carries the full `ok: true` envelope, including `result.pack`,
`result.configuration`, `result.report`, or `result.markdown` — the swap happens only after the bytes are on disk, so the export is
recoverable from stdout without re-running the command.

In Windows PowerShell 5.1, use `cmd` for byte-preserving redirection because PowerShell's `>`
transcodes native output to UTF-16LE:

```powershell
plvs-cli doctor --json --out doctor.json
plvs-cli theme export --all --json --out themes.plvstheme
plvs-cli config export --json --out plvs-configuration.plvsconfig
plvs-cli transport file report <session-id> --json --out mix-report.json
plvs-cli transport file report <session-id> --json --report-format markdown --out mix-report.md
cmd /d /s /c "plvs-cli inspect --json > inspect.json"
```

## Agent Workflow

1. Discover the installed binary and run `doctor --json`.
2. Ensure PLVS is running and Agent Control is enabled.
3. Run `capabilities --json` and use its stable `methods` and `features` fields.
4. Run `inspect --json` and retain its global revision.
5. Dry-run a state mutation with that revision when a preview is useful.
6. Apply the mutation with the same revision.
7. On `revisionConflict`, inspect and reconcile; never retry blindly.
8. Use `wait` instead of polling when waiting for another visible state change.

## Development

Use two terminals:

```powershell
# Terminal A
npm run desktop:dev

# Terminal B
npm run desktop:control -- inspect --json
npm run desktop:control -- capabilities --json
npm run desktop:control -- measurement inspect --json
npm run desktop:control -- measurement wait --after-generation 0 --timeout-ms 30000 --json
npm run desktop:control -- view inspect --json
npm run desktop:control -- module list --json
npm run desktop:control -- module describe spectrum --json
npm run desktop:control -- workspace apply layout.json --json --expected-revision 4
```

`desktop:control` quietly rebuilds only the independent `src-tauri/plvs-cli` workspace package,
selects the dev identity, and forwards the supplied flat CLI command. It controls only
an already-running dev app. Dev-identity debug builds have their own Cargo target directory,
`src-tauri/target/dev-identity`. If the thin CLI companion still finds a host binary built for
another identity beside it, it fails with `cliHostIdentityMismatch` before parsing or executing the
requested command.

`npm run` prints its own banner, so use `--silent` or call the wrapper directly when stdout must be
parseable JSON:

```powershell
cmd /d /s /c "npm run --silent desktop:control -- inspect --json > inspect.json"
cmd /d /s /c "node scripts/run-desktop-control.mjs inspect --json > inspect.json"
```

The repository's release smoke and soak checks use a feature-gated internal capture harness. That
harness is not installed, advertised, or part of the public CLI.

Both internal `analyze` and `capture` accept `--layout <id>` to interpret the source with an
explicit channel layout instead of detecting it by channel count. Supported ids are `mono`,
`stereo`, `lcr`, `quad`, `5.0`, `5.1`, `7.0`, `7.1`, `7.1-wide`, `5.1.2`, `5.1.4`, `7.1.2`, `7.1.4`, and
`9.1.6`. A channel-count mismatch is an error, never a fallback.

When dialogue analysis is enabled, the internal `analyze` report identifies the detector and
method and returns Dialogue Loudness, Loudness-to-Dialogue Ratio (LDR), Dialogue Coverage, and the
PLVS auxiliary Dialogue Range. Its JSON report schema is version 3; unavailable dialogue results
are `null`, not zero.

For installed Windows validation:

```powershell
npm run desktop:stable-nsis
npm run desktop:verify-stable-nsis
```

Desktop build commands use `scripts/build-plvs-cli.mjs` to build the matching identity and stage a
target-triple-named Tauri external binary. Tauri installs it beside the host under the stable public
name `plvs-cli.exe` on Windows, `Contents/MacOS/plvs-cli` on macOS, or `/usr/bin/plvs-cli` in the
Ubuntu deb (`/usr/bin/plvs-preview-cli` in the Preview deb, which installs beside stable). The installer and package smoke checks execute the installed CLI rather than relying on an unrelated artifact in Cargo's target
directory.

### Desktop regression checks

`npm run smoke:agent-control -- --instance <instance-id>` checks the current dev app,
including Settings navigation, a PNG screenshot and a short silent MP4 recording. Without an
explicit selector it uses `PLVS_INSTANCE_ID`, or discovers and pins the sole dev app instance.
It refuses multiple unselected instances, existing UI surfaces or blocking editors, and hidden or
non-normal windows before navigation. It closes only the Settings surface it created.

Reports are saved under `artifacts/agent-control-smoke/`.

`npm run acceptance:agent-control -- --instance <instance-id>` is the broader cross-platform
desktop acceptance. It verifies the installed command schemas and completions, runs the base smoke,
enumerates the live read surfaces and libraries, walks visible Settings, panel, Theme, Loudness
Profile and feedback surfaces with deterministic file analysis, and verifies the platform's Dock
contract, guarded dialog choices and concurrent revision waits. It restores every owned surface,
draft, file session and durable setting before writing
shared acceptance evidence under `artifacts/agent-control-acceptance/`. The report lists catalogue
scenarios that this run did not execute. Capture-rig commands remain owned by `smoke:capture`.

`npm run acceptance:agent-control -- --scenario configuration-relaunch` starts a dev app with
a temporary profile. It verifies the reset and import dry-runs, confirms that both operations
start a new instance, and reads settings back through the relaunched app.

`npm run acceptance:agent-control -- --scenario window-platform-contract` uses a temporary
profile to exercise window resize, move, maximize, restore, minimize, hide, and show. It checks
the observed state, revision guards, and idempotent operations. Use a visible desktop session
with a connected monitor.

`npm run acceptance:agent-control -- --scenario workbench-platform-contract` uses a temporary
profile to open two workbenches, verify instance selection, quit one, then open another and verify
that Quit All removes both instances. Each scenario writes its own JSON trace in the evidence
directory.

`npm run acceptance:agent-control -- --scenario file-dialogue-restart` runs the File Dialogue
Detection regression on its own dev processes and temporary app profile. It checks the toolbar,
reanalyzes the same session, restarts the app, and verifies that the new process uses the saved
preference. The run writes a JSON trace, app log, and screenshots to its evidence directory.

`npm run acceptance:agent-control -- --scenario live-source-reconnect` runs the Live Source
disconnect and reconnect case on a configured capture rig. It verifies that capture stops when
the selected Source disappears and resumes only after the operator selects Start. The case uses
an isolated dev profile and shares the machine-wide capture lease with other audio checks.

Dock monitor discovery and entry, and Preset application, read the current monitor inventory on
each request, including dry-run. Hot-plugging a monitor does not require restarting PLVS. A failed
inventory read refuses the request without mutation; the next request retries the read.

The internal offline `analyze` summary also includes `channelPeaks`, ordered by zero-based
`channelIndex`, with per-channel `samplePeakMaxDb` and `truePeakMaxDbtp`. Its global peak fields
cover every decoded channel. Text output labels channels Ch1, Ch2, etc.; unavailable values are
JSON `null` or a dash in text. See [File Mode reports](file-mode.md#reports) for compatibility fields.

Offline `analyze` schema version 3 omits `source.path` in both success and error documents. Success
uses `source.fileName`, `source.version` and selected track metadata for identity and records
decoded duration separately from the declared container estimate. `unavailableReasons` explains
missing measurements. Offline analysis retains its explicit CLI quality-control thresholds;
`transport file report` uses the running app's effective Loudness Profile.

Offline `analyze` also preserves File Mode [maximum locations](file-mode.md#maximum-locations)
in its JSON summary and text report, including the channel for each global peak. Live `capture`
and Measurement Control do not enable or expose this position tracking.
