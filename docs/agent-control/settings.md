# Settings Control

Settings Control exposes persistent application preferences from GUI Settings, the File toolbar
and the File summary bar.
It does not treat every value stored in the settings persistence domain as a public setting.

## Commands

Command syntax and arguments are in [`generated/commands.md`](generated/commands.md).

- `describe` reports the public schema, defaults, options, current effective values, and dynamic
  availability.
- `inspect` reports current effective public values without schema metadata.
- `update` applies an atomic direct-field patch with expected revision, dry-run, no-op,
  boolean changed status, warnings, and durable persistence settlement.

There is no generic `settings reset`. Individual GUI resets and a destructive whole-configuration
reset do not share one semantic boundary, and explicit updates can restore ordinary defaults.
Portable whole-configuration export and import are implemented by
[Configuration Transfer](config.md); `config reset` uses the same restart handshake as import.

## Public scope

Fields, types, defaults and options are generated from the schema:
[`generated/settings.md`](generated/settings.md). Current values and dynamic availability are
runtime state, reported by `settings inspect` rather than documented here.

The public fields correspond to Open at Login, Close Behavior, the configurable keyboard shortcuts,
Interface Size, History Length, Live Dialogue Detection, Dialogue Detector, the File toolbar's Dialogue Detection
switch, File Summary Metrics, channel-role labels, Hardware Display, Auto Check and Auto Download Updates,
and the Ask to Send Crash Reports.

The following are intentionally outside Settings Control:

- Appearance selection and Theme library authoring; these belong exclusively to
  [Theme Control](themes.md). Sharing a Theme between machines is Library Transfer's
  ([`libraries.md`](libraries.md)).
- Loudness Profile library editing and selection; these belong to
  [Loudness Profile Control](loudness-profiles.md). Sharing a Loudness Profile is Library
  Transfer's ([`libraries.md`](libraries.md)).
- Workspace, panels, and axes.
- Focus View, surface opacity, glass, window geometry, and Dock; these are working-scene state captured
  by Presets rather than ordinary global Settings.
- Portable configuration export and import, which belong to
  [Configuration Transfer](config.md), and whole-configuration reset.
- Fixed, non-configurable keyboard shortcuts.

`settings update` is atomic. If any included field is invalid or unavailable, no other field in the
patch may change. `appearance` is an unknown control rather than a compatibility alias.

## Behavior

`openAtLogin` accepts only a JSON boolean. Inspection reports it as null with
`availability.openAtLogin.reason: autostartUnavailable` when the operating-system integration is
not ready or cannot be queried; it must not present the hook's temporary false initialization as a
real value. Mutation waits for operating-system confirmation, and unavailable mutation fails with
`controlUnavailable`. Dry-run checks availability without registering or unregistering autostart,
and a no-op does not call the operating system. The Agent Control setter must expose errors currently
swallowed by the GUI-oriented hook.

`closeBehavior` accepts exactly `ask`, `tray`, or `quit`, with `ask` as the default. It changes only
what a future close request does and never immediately hides or quits the app. Both fields remain
available while a draft editor is open.

## Hardware Display

`hardwareDisplay` is `{ enabled, displayId, workbenchId, preset }` and is shared by every Workbench. `displayId` is the
display's USB serial number. With a null selection, PLVS lists candidates without opening a serial
port. `workbenchId` is the `workspaceId` of the Workbench the
display shows. Use `instances` to find running Workbenches. First enable defaults to Main,
and re-enabling preserves an existing choice. A closed Workbench stays selected and the
runtime reports `unavailable` with no driver. Select a running Workbench to resume. A write
that selects a newly retired ID can conflict with retirement even at the expected revision.

Set `hardwareDisplay.preset` to `"follow"` or `"preset:<id>"` using a saved Preset ID
from `preset list`. The schema lists the available values. Select a USB serial before
choosing a Preset or include both in one patch. Switching devices restores the
remembered Workbench and view unless the patch overrides them. An open blocking
editor prevents a Preset change. Deletion leaves the current layout in place
with the read-only value `"detached"`. The device never applies a Desktop scene.

While the driving Workbench is running, a missing selection can
[switch automatically](../user/hardware-display.md#switch-between-displays)
to the sole remembered USB display. This changes the shared setting and
revision. Inspect again before sending a patch after a USB swap.

The connection is read-only runtime state, not a setting, and does not advance the revision:
`runtime.hardwareDisplay` reports `status` (`off`, `starting`, `searching`, `connecting`,
`connected`, `reconnecting`, `chooseDisplay`, `notFound`, `inUse`, `updateFirmware`, `updatePlvs`
or `unavailable`), the `detail` line Settings shows, while connected the `display`'s `id`,
`model`, `firmware` and `resolution`, and `workbenchId`, the Workbench driving the display. It is
the same in every Workbench: each publishes its link's status with its instance state, so another
Workbench's change arrives within about two seconds. The possible displays connected are not listed; with
`chooseDisplay`, choose one in Settings.

`runtime.hardwareDisplay.screenOn` reports the display's backlight state when available.
It is `null` while disconnected or when the firmware does not report it.

Hardware Display starts disabled and is available in stable, dev and preview.
Use the `hardware-display` section of Settings to select a device. Check
`availability.hardwareDisplay` before making changes. An installation blocks
conflicting changes even from a different Workbench. Status can open update
details. Installing PLVS Firmware requires confirmation in the driving Workbench
through the dialog or a [targeted risky action](../user/cli.md#hardware-display-firmware). Desktop update commands do not install firmware.

`display.inspect` reports the driving Workspace ID in `hardware.owner` and the current
connection's `hardware.firmware` summary when available. It includes offer, check, download,
busy and failure flags, phase and optional progress in percent. A connection mismatch yields
null. The dedicated `firmware.inspect` projection uses the local controller and omits serials,
native errors and package IDs. Bind a connection handle to the device and a target handle
to each controller state object. Reinspect after checking, staging, review and failure.
Use the same native reservation, official package verification and reconnect checks as
the install button. A detached failure cannot confirm the current device.
Inspecting a display does not check for new releases or initiate a transfer.

## Updates and crash reports

`updates` is `{ autoCheck, autoDownload }` in the workbench that updates this app identity, the one
whose Settings shows the switches, and null elsewhere: in another workbench, whose coordinator owns
the preferences, and in identities that do not update themselves, such as the dev app. Writing it
there fails with `controlUnavailable` and `reason: updatesUnavailable`. The rules are the
switches': turning `autoCheck` off also turns `autoDownload` off, `autoDownload: true` without
`autoCheck` is an `invalidCombination` issue, and turning `autoDownload` on in a copy that cannot
stage updates (`availability.updates.autoDownloadWritable` false, such as a Portable copy) fails
with `reason: updateInstallationUnsupported`. A change is saved before the command returns, records
the update choice as made, and takes effect as a switch change does: turning `autoDownload` on
checks now, and turning either off cancels and removes a staged automatic download.

`askToSendCrashReports` corresponds to **Ask to Send Crash Reports**. It decides whether PLVS asks before sending
a saved report after a crash; it never sends one. A pending prompt is answered through UI
Navigation, not here.

## Keyboard shortcuts

`keyboardShortcuts` is a merge-patched object keyed by `toggleLiveCapture`,
`toggleLiveSnapshot`, and `clear`. Each action contains `accelerator` and `global`; omitted actions
and members retain their current values. The respective default accelerators are
`CmdOrCtrl+1`, `CmdOrCtrl+2`, and `CmdOrCtrl+3`, with Global off. An accelerator may
be null to remove the binding, which also forces Global off. Other accelerator values use the same
canonical, cross-platform Tauri form produced and validated by the GUI: at least one modifier plus
exactly one non-modifier key. The app normalizes modifier order before detecting conflicts and
saving the binding. Display-form strings, bare modifiers, invalid chords, fixed PLVS
conflicts, duplicate configurable accelerators, unknown actions, and unknown members are rejected
atomically.

Inspection separates requested configuration from runtime registration.
Each action's runtime `globalRegistration` is `active`, `notRequested`, or `unavailable`. A global
registration failure is a command failure, not a warning. Replacing active global chords and
multi-action swaps are one public update; failure preserves the old configuration and registrations.
Dry-run cannot reserve a chord and therefore cannot guarantee that another application will not
claim it before real execution. A no-op performs no registration work.

While the GUI is displaying `Press a combo...`, only patches containing `keyboardShortcuts` are
temporarily unavailable; the recorder is not a global blocking editor. Loudness Profile and Theme
editors do not block this field.

## Interface size

`interfaceSize` accepts exactly `small`, `default`, `large`, or `extra-large`, with `default` as the
default. It immediately changes text in normal and Dock surfaces, plus related icon sizing in the
normal UI. Dock accessory windows retain compact geometry and icons. It is global Settings state, is not captured by Presets, does not dirty a Preset, has no dynamic
availability, and remains writable while either current draft editor is open. A no-op does not
reapply document sizing, and successful mutation waits for persistence.

## History length

`historyRetentionSec` accepts only the numeric enum `0`, `600`, `1800`, `3600`, `7200`, or `14400`.
New workspaces default to `600`. Older workspaces with an omitted value retain `3600`.
Zero means Off. Live charts retain a one-minute display window. New Live Snapshot requests
return `historyUnavailable` until recording resumes and measurements are available. Numeric
strings and values outside the enum are rejected.

In Live or File, switching to or from zero requires `--allow-measurement-restart` and reports
`measurementRestart`. Clear exits Snapshot and resets elapsed time and cumulative readings
without stopping capture. In File mode, the Live reset is deferred until returning to Live.
File results and selections are unaffected. Switching between positive durations preserves
the Live measurement and any open Snapshot. Extending the window cannot recover expired rows.

The field is global, is not captured by Presets, does not dirty them, and is unaffected by draft
editors. A reduction also reports
`historyRetentionReduced` with the previous and target values in both real and dry-run results.
A dry run performs no reset. A no-op needs no confirmation.

## Dialogue Detection engine

`dialogueVadEngine` accepts exactly `firered` or `silero`, with `firered` as the default.
The boolean `liveDialogueDetection` defaults to true. The File toolbar has its own switch.
Stats visibility only controls display. Inspection separates the configured setting from Live
runtime `dialogueDetection.requested`, `active`, and effective `engine`.

Changing `liveDialogueDetection` resets the whole Live measurement. Changing
`dialogueVadEngine` does the same only when Live detection is enabled. While File is displayed,
any required Live reset is deferred until the return to Live. The Live switch never invalidates
a File result. In both modes a patch that needs a reset follows the confirmation contract below.
In File, `liveResetOnReturn` warns about the deferred reset. MCP routes a non-dry-run
`settings.update` that sets `allowMeasurementRestart` to true through `plvs_change_risky`.
Dry runs and ordinary changes use `plvs_change`.
The new detector and the reset take effect together at the Live engine's measurement boundary.
A real mutation in that state requires `--allow-measurement-restart`; without it the side-effect-free
command fails with `confirmationRequired`. Dry-run needs no flag and reports both
`effects: ["measurementRestart"]` and the required flag. A successful confirmed result reports the
same effect and waits for Settings persistence and either the Live reset or its deferred registration. A no-op needs
no confirmation. The field is not captured by Presets and is unaffected by draft editors.

## File Dialogue Detection

`fileDialogueDetection` controls the File toolbar's Dialogue Detection switch. It can be read or
updated in either source mode. File imports and reanalysis snapshot it when they start and use
`dialogueVadEngine` when it is enabled. The switch does not affect Live detection,
restart measurement, or change an in-progress File attempt. If a successful File result exists,
changing the switch returns `fileReanalysisRequired`. Use `transport file reanalyze` to apply the
current preference to an existing result. History restoration uses the original analysis settings.

## File Summary Metrics

`fileSummaryMetrics` controls metric order and visibility in the File summary bar. Patch either
`order` or `visible` with an array of distinct metric IDs from `settings describe`. Omitted fields
keep their current values. A partial order puts the supplied IDs first and appends the remaining
metrics in default order. The returned visibility list follows the effective order. An empty
`visible` array hides all metrics. Changes apply immediately and persist across restarts.

## Channel labels

The Live **Sources → Channels** controls are stored per channel count rather than per device.
Inspection reports the current `channelCount`, `mode` (`auto` or `custom`), `layout`, and the
complete effective `roles` array. With no active
channels, the count is zero, roles are empty, and mutation is unavailable with `noChannels`.
In File mode, mutation is unavailable with `liveOnly`. For a Mix, mutation is unavailable with
`mixFormatControlsLayout`. Use the Mix editor to change that source's format.

A custom update must include the current channel count and either a compatible `layout` ID from
`settings describe` or one complete `roles` array of that exact length. Returning to automatic
labels uses the same count with `mode: auto` and omits both fields. A count
that no longer matches fails atomically with `channelConfigurationChanged`; there is no positional
partial patch. Roles accept the GUI vocabulary `generic`, `M`, `L`, `R`, `C`, `LFE`, `Ls`, `Rs`,
`Lb`, `Rb`, `Cs`, `Ltf`, `Rtf`, `Ltr`, and `Rtr`; duplicates remain valid, matching the GUI.

When a live change alters the derived BS.1770 weight vector, it resets loudness accumulation and
requires `--allow-measurement-restart`; success reports `loudnessMeasurementRestart`. A label-only
change between roles with identical weights needs no confirmation. File analysis uses the selected
track's reported layout or a count-based fallback. The field is not captured by Presets and successful Live
mutation waits for backend weight synchronization and Settings persistence.

## Revision, results, and dry run

Settings uses the application's single process-local revision. GUI and Agent Control changes to
public Settings increment it once per command, regardless of how many fields change.
No-op, dry-run, validation/refusal failure, channel-count changes, and analysis-runtime demand
changes do not increment it. These Settings do not increment a second counter.

Mutation requires `--expected-revision`. Success and dry-run return boolean `changed`, top-level
`revision`, `effects`, `warnings`, and the complete effective or predicted public Settings snapshot
under `state.settings`, with related runtime and availability in `state`. A no-op returns
`changed: false`. Dry-run leaves the real revision unchanged, performs no React, backend,
operating-system, or persistence mutation, and reports any confirmation flag a real execution
would require.

Successful real mutation waits for all relevant backend/OS acknowledgement and durable persistence.
A persistence failure after commit reports `persistenceFailed`, `stateCommitted: true`, and the
resulting revision; the caller must inspect again before continuing.

## Validation

Settings update uses strict write validation rather than the fallback normalization used while
loading old persisted data. Unknown fields, wrong types, invalid enum values, inconsistent nested
objects, and attempts to write read-only fields fail; values are never coerced, clamped, rounded,
or silently replaced by defaults. All statically determinable issues are returned together under
`invalidSettings.details.issues`, with stable code, public path, and message.

Top-level fields are direct patches and supported nested objects use merge semantics, but the final
object must still be self-consistent. An empty object is a successful no-op. Null means reset only
where a field explicitly admits null; it is not a general defaulting operator.

Processing order is request-shape and static validation, expected revision, dynamic
availability and editor guards, effective-diff/effect/confirmation computation, then dry-run or
execution. Editor refusal precedes no-op detection. Measurement-restart confirmation is required
only when the effective change actually causes that effect.

## Execution failure and compensation

Settings atomicity guarantees that predictable request, validation, revision, availability, editor,
and confirmation failures have no side effects. Execution-time failures across operating-system and
audio-backend integrations use best-effort compensation rather than an impossible absolute-atomicity
claim.

Execution first completes every fallible but reversible system/backend transition, then commits
React and durable Settings state, and leaves explicitly authorized irreversible effects until the
latest safe point. Autostart, global-shortcut, VAD-engine, and loudness-weight transitions record
compensating actions. If a later stage fails and compensation restores the original public state,
the error reports `applicationFailed`, `partial: false`, `rollback: completed`,
`error.details.changed: []`, and an unchanged revision.

If compensation fails, the error reports `partial: true`, `rollback: failed`, the observed changed
paths under `error.details.changed`, and the current revision. This string array is distinct from
the boolean `result.changed` on success. History truncation and measurement restarts cannot be
restored; a failure after either reports `rollback: notPossible` and the effects already performed.
Every partial outcome requires a fresh Settings inspection before another mutation.

## Describe, inspect, and global inspection

`settings.describe` returns the top-level revision and the compact PLVS schema used by Panel Control:
type, default, options, unit where relevant, current effective value, dynamic availability, and
unavailable reason. Channel Role options are generated from the current catalog; Dialogue Detection
options may include their existing official links. It exposes no persistence keys, component names,
IPC commands, Appearance state, or Theme documents.

`settings.inspect` omits schema metadata and returns revision, effective `settings`, `runtime`, and
`availability`. `settings.update` returns the same complete focused snapshot plus mutation metadata.
The global `app.inspect` also includes the compact Settings snapshot and top-level `revision`, while
the focused command avoids returning Workspace and panel state. Public CLI consumers discover
Settings support through `app.capabilities` result fields `methods` and `features`; current values
and dynamic option lists are not capability data. The frontend/RPC `methods` list may remain as
internal compatibility data, but public consumers must not use it for capability selection.

- First-launch update consent, package downloads, and installation. Consent is the first-run setup
  dialog's; installation belongs to [Update Control](update.md). Configuration import does not grant
  update consent.
