# Agent Control

This directory is the source of truth for what each Agent Control command family does, and for how
to extend the surface without letting it drift from the app. Every family documented here is
implemented; a family that is not implemented does not belong on these pages.

Three places divide the work, and nothing is said in two of them:

- [`../user/cli.md`](../user/cli.md) owns the public contract every family shares: the JSON envelope, global
  revision, dry run, the success result, shared error codes, exit codes, and the development
  wrapper.
- [`generated/`](generated/commands.md) is the reference for command IDs, CLI paths, arguments,
  fields, types, defaults and bounds. It is rendered from the schema builders and never edited by
  hand.
- The pages below carry what neither can state: each family's semantics, atomicity, warnings,
  availability rules, and concurrency.

## Families

| Family                   | Page                                           |
| ------------------------ | ---------------------------------------------- |
| Module discovery         | [`modules.md`](modules.md)                     |
| Panel Control            | [`panels.md`](panels.md)                       |
| Axis Control             | [`axes.md`](axes.md)                           |
| Presets                  | [`presets.md`](presets.md)                     |
| Theme Control            | [`themes.md`](themes.md)                       |
| Loudness Profile Control | [`loudness-profiles.md`](loudness-profiles.md) |
| Mix Control              | [`mixes.md`](mixes.md)                         |
| Settings Control         | [`settings.md`](settings.md)                   |
| View Control             | [`view.md`](view.md)                           |
| Dock Control             | [`dock.md`](dock.md)                           |
| Window Control           | [`window.md`](window.md)                       |
| Tray Control             | [`tray.md`](tray.md)                           |
| Workbench Control        | [`workbench.md`](workbench.md)                 |
| Update Control           | [`update.md`](update.md)                       |
| Pointer Control          | [`pointer.md`](pointer.md)                     |
| Device Control           | [`devices.md`](devices.md)                     |
| Transport Control        | [`transport.md`](transport.md)                 |
| Measurement Control      | [`measurements.md`](measurements.md)           |
| Measurement Wait         | [`measurement-wait.md`](measurement-wait.md)   |
| Revision Wait            | [`wait.md`](wait.md)                           |
| Visual Capture           | [`visual.md`](visual.md)                       |
| UI Navigation            | [`ui.md`](ui.md)                               |
| Editor Draft Control     | [`editor-drafts.md`](editor-drafts.md)         |
| Library Transfer         | [`libraries.md`](libraries.md)                 |
| Configuration Transfer   | [`config.md`](config.md)                       |

## Keeping this contract in step with the app

Panel Control is three hand-written lists of the same fields -- the schema, the read mapping and the
patch planner -- layered on one flat control record. Nothing in the app makes them agree, and a
control added to `src/lib/panelControls.js` and rendered in Panel Settings needs no Agent Control
change to look finished. These guards detect omissions in the control and command contracts.

| Guard                                              | Fails when                                                                                                                                                              |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/agentControl/guiActionInventory.test.js`      | A GUI declaration has no owner, uses a missing command or handler, or leaves a stale classification.                                                                    |
| `src/agentControl/panelControlCoverage.test.js`    | A panel control is neither exposed by Panel or Axis Control nor listed as deliberately internal.                                                                        |
| `src/agentControl/panelControlContract.test.js`    | A module in `MODULE_CATALOG` has no branch in describe / read / patch / reset, or the three field lists disagree.                                                       |
| `src/agentControl/settingsControlContract.test.js` | Settings read / describe / patch disagree, or an option list stops matching the app's own.                                                                              |
| `src/agentControl/viewControl.test.js`             | View schema, strict planning, platform availability, reset, or Dock warning behavior changes.                                                                           |
| `src/agentControl/libraryTransferContract.test.js` | A library has a pack format but no command family, or the reverse.                                                                                                      |
| `src/agentControl/publicSurfaceDocs.test.js`       | `generated/` no longer matches the schema builders.                                                                                                                     |
| `src/agentControl/handlers/coverage.test.js`       | A wire method in the command manifest has no handler, a handler serves a method the manifest does not list, or a handler waits on a settlement slot no domain provides. |

`publicSurfaceDocs` fails as a snapshot mismatch; `npm run docs:agent-control` rewrites the pages.

A new wire method is registered in the family's file under `src/agentControl/handlers/`, with
`lane: "direct"` if it must answer outside the serialized queue. A newly observed area of app state
is a new entry in `src/agentControl/bridge/domains.js`: the entry is what gives the area its
revision watcher, its settlement slot and its place in the unmount cleanup, so none of the three can
be added without the others.

`src/agentControl/settingsSurfaceCatalog.js` tracks ownership for every user-operable Settings
control, the Sources channel controls, and File toolbar preferences. Each entry is owned by Settings
Control, another Agent Control family, an external destination, or an explicit user-only boundary.
`PUBLIC_FIELDS` is derived from that catalogue, so
adding a Settings-owned control without exposing it cannot silently create a second field list.
Settings Control also imports option lists and defaults from `src/settings/defaults.js` and
`src/lib/dialogueVadEngines.js`; a value the GUI offers cannot drift from `settings describe`.

`generated/` holds the reference half of this directory: every field's type, unit, default and
bounds, rendered from the schema builders. It is not editable by hand. The pages beside it carry
what a schema cannot state -- atomicity, warning semantics, availability rules, analysis identity --
and no longer restate numbers the generated tables own.

Deciding that a control stays out of Agent Control is a normal outcome; record it by adding the key to
`INTERNAL_ONLY_CONTROLS` in the coverage test, with the reason. What the guards forbid is leaving
the question unanswered.

Every event or nested `useUiSurface` registration also declares `choices` as a list of
dialog response IDs and callbacks, or `{ none: "<reason>" }`. The surface coverage test checks
the declaration alongside the development fixture. Route callbacks through the same owner as
the corresponding button. Keep UI observation serializable and advertise disabled choices as
unavailable.

## MCP adapter

`plvs-cli mcp` (`src-tauri/src/cli_mcp.rs`) serves the same running-app commands to desktop chat
apps as a local stdio MCP server, built on the pinned `rmcp` crate. It adds no command semantics:
tool input is a command's manifest `wireParams`, sent through the CLI's own client
(`call_wire_method`), so the Agent Control switch, identity matching, instance selection,
revisions, dry runs and every app-side refusal are the CLI's.

It offers nine fixed tools, and which one serves a command is derived from the manifest:
`app.capabilities`, `app.inspect`/`ui.inspect` and `visual.screenshot` have their own tools; other
queries go to `plvs_query` except Statistics CSV, which goes to `plvs_export`. Waits to `plvs_wait`, and mutations and actions to `plvs_change` or
`plvs_change_risky` by their `risk` tier. A host remembers "always allow" per tool, so the separate
risky tool lets a host confirm sharing, pairing, destructive changes and operations that end
the connection. `plvs_export` is the only tool that publishes files to a user destination. Offline commands are either answered by a tool (`instances.list`, `doctor`,
`schema.*`) or excluded with a reason (`completion`, `mcp`).

What this means when the surface changes:

- A new mutation or action needs a `risk` tier in the manifest; both manifest validators refuse an
  untiered change, and the MCP route follows the tier with no adapter edit.
- A new offline command needs a route in `route()`; the adapter's tests refuse an unrouted one.
- A new `file|-` document argument becomes readable through the tool's `files` argument
  automatically; a new exported document, report or file artifact needs an entry in
  `cli_mcp/files.rs` so it can be saved through `plvs_export`.
- A new wait method must resume safely when called again after a 45-second segment, and the
  broker's wait budget list must include it.

Measured host limits (Claude's chat bridge stops a tool call at 80 seconds and sends no progress
token) set the 45-second wait segment; see [Agent Control](../user/agent-control.md#connect-an-ai-client-with-mcp) for the user-facing
behaviour and the MCP usage report below for the Settings status line.

## Application-wide methods

### Private development controls

Dev-identity builds have a private `dev.fixture.establish` / `dev.fixture.reset` wire path
for deterministic review of event-only interfaces. Rust accepts the corresponding hidden CLI
grammar only when built with `dev-identity`; the methods are intentionally absent from the public
manifest, capability list, generated reference, help, completion, and packaged CLI parser.

The frontend protocol accepts a closed fixture name plus exact global revision and UI generation.
Each adapter delegates establishment and reset to the production state owner, carries an opaque
fixture ID separately from component props, and waits for the ordinary UI Navigation surface to
settle. Existing blocking editors, real event surfaces, non-matching resets, stale tokens, or unsafe
busy states are refusals. A failed post-establishment wait reports the committed fixture ID and
leaves the scene intact. Result actions such as Save, Send, Confirm, Update, Reload, Copy, and Delete
remain ordinary user actions and are never fixture operations. The one exception is the follow-up
action on a fixture Import Complete (Use Theme, Apply Preset, Use Profile): the fixture never wrote
its sample item, so that action is refused without effect.

Every `useUiSurface` registration with `origin: "event"` or `origin: "nested"` declares
`developmentFixture`: the fixture name that shows it, `{ none: "<reason>" }`, or `TABLE[key]` for a
module-level `const TABLE = { ... }` holding those forms when one registration serves several kinds.
`scripts/developmentFixtureCoverage.test.js` fails when such a surface omits the declaration, names
an unknown fixture or one without an adapter, or when the fixture names in the frontend protocol,
the dev CLI parser, and the walkthrough validator differ. A new event or nested surface therefore
cannot ship without a screenshot path or a stated reason.

`tutorial.update-available` exists for tutorial recording rather than screenshot review. Unlike
`update.available`, whose `99.0.0-development-fixture` sample keeps developer screenshots
unmistakable, it reports the next patch of the running version with neutral notes as an ordinary
update candidate. The real status entry shows it, and View Update Details opens the real dialog,
which treats it as a fixture: no download, Release link or installation. It opens no surface, so
it settles on the `update` status item; reset removes the candidate and any details it opened.

Packaged updater acceptance has a separate hidden `dev.update.*` wire path. It is admitted only
when the running identifier is the SHA-derived `com.soundoer.plvs.updatetest.h*` identity and the
debug CLI exposes its private `dev` grammar. Its fixed actions save update preferences, open the
real details surface, confirm the exact visible update surface, or request a normal full-app quit.
Every action requires current revision and UI-generation tokens; surface actions also require the
exact opaque surface ID. Stable, dev and Preview identities cannot use these controls, and the
methods stay absent from capabilities, generated reference, help and completion.

The same private boundary has fixed `dev.performance.inspect` and `dev.performance.stall` methods
for desktop-performance acceptance. Inspect combines the production native UI-frame diagnostics
with a continuously maintained renderer animation-frame snapshot; it never waits for a new frame.
When the browser supplies valid heap estimates, `renderer.capabilities.jsHeap` is true and
`renderer.jsHeap` includes `usedBytes` and `totalBytes`. Otherwise the heap object is omitted.
Dev builds report `native.historyFileBytes` as the logical length of the currently published Live
history file. A busy index, missing publication or unavailable file metadata yields `null`. The
diagnostic reads no payload and exposes no path. Logical length differs from cumulative writes
and physical disk allocation.
Windows dev builds also return `native.memory` with `rustLiveBytes`, `heapAllocatedBytes`,
`heapCommittedBytes`, `timelineBufferBytes` and `spectrumBufferBytes`. Unavailable heap or
history buffer counters are null. On Windows, dev builds also expose `native.historyWrites`
with process-lifetime `timelineBytes` and `spectrumBytes` for successful Live history file writes.
The timeline subtotal equals `waveformBytes` + `stereoMapBytes` + `vectorscopeBytes` + `otherBytes`.
The same builds expose `native.inputTiming` with process totals for `startupXruns`,
`runtimeXruns`, `lateDeliveries`, `delayReturns`, `captureGaps`, `captureReturns`,
`invalidTimestamps` and `possibleInterruptions`.
See [desktop monitoring](../desktop-development.md#observe-a-running-windows-dev-app)
for scope and interpretation. This private diagnostic has no public capability or mutation.
For Mix capture, `native.mixDrops` reports `invalidTimestamps`, `ingressQueueRejected`,
`timelineOverflow`, `lateFrames`, and `analysisQueueRejected` separately. The first three count
source packets, `lateFrames` counts source frames that missed the timeline deadline, and
`analysisQueueRejected` counts mixed blocks rejected by the meter delivery path, including
unavailable PCM buffers. Counters can be inspected after Stop and reset on each native Live start.
Stall accepts only an integer from 100 through 10,000 milliseconds and blocks the renderer main
thread for that bounded interval. Neither method accepts source text or arbitrary evaluation, and
both remain unavailable outside the dev identity.

### MCP usage report

`plvs-cli mcp` sends a private `mcp.clientSeen` method, at most every 30 seconds while a chat app
uses it, with one parameter: `client`, the chat app's own name from the MCP handshake (1 to 80
printable characters). Unlike the `dev.*` methods it is served in every identity, because the
adapter ships in every build; like them it is absent from the public manifest, capabilities and
generated reference. The frontend keeps only the last client and time, in memory, for the status
line under MCP Setup in Settings. It touches no observed domain, so it never advances `revision`,
and it is never persisted or sent anywhere. The adapter sends it in the background and ignores its
outcome, so an older app that answers `methodNotFound` changes nothing.

### `app.capabilities`

The frontend JSON-RPC method and the public CLI result deliberately differ. The frontend returns
`revision`, `appVersion`, `protocolVersion`, `features`, `runtime`, `methods`, and `modules`, but no
`cliVersion`; Rust adapts that payload for `plvs-cli capabilities --json` and injects the installed
CLI version itself. `runtime` and `modules` may remain as compatible extra fields, but consumers
discover wire methods and features only from `methods` and `features`. Capabilities reports no live
panel instances and no mutable state beyond the current revision.

### `app.inspect`

This is a snapshot of the running application's mutable state. It reports the Workspace, panel
instances, each panel's complete public controls, compact Preset,
Settings, and View state, Dock state, Transport state, Device selection state, and the current top-level
`revision`. It reports values, not control schemas.

The snapshot also includes compact Appearance and Loudness Profile selection state as
`appearance { mode, selectedThemeId, resolvedThemeId }` and `loudnessProfile { activeId }`. Theme
documents and Loudness Profile rules remain in their dedicated command families.

Panels use the shape described in [`panels.md`](panels.md). The top-level `runtime` summarizes
channel topology and shared analysis such as Dialogue Detection and Spectral Waveform.

Inspection deliberately omits measurement frames and history, canvas data, hover and temporary
surface state, raw internal controls, React-only values, and field schemas. Transient window form,
visibility, dialogs, editors, and sheets belong to [`ui inspect`](ui.md). Preset state is only the
compact `activeId`/`dirty` relationship; the library itself belongs to
[`presets.md`](presets.md).

## Transport

Windows carries requests over a current-user named pipe. macOS and Linux carry the same
authenticated, bounded protocol over a mode-`0600` Unix-domain socket. Linux places the endpoint
under the current user's private `$XDG_RUNTIME_DIR` and verifies both client and server ownership
with `SO_PEERCRED`; macOS verifies ownership with `getpeereid`. All native transports use the
shared framing and authentication implementation; only endpoint creation, peer validation, and
delivery acknowledgement remain platform-specific. The public CLI contract is transport-neutral;
callers use runtime capabilities to discover native features. Linux Visual Capture uses the
app-owned WebKitGTK snapshot path rather than desktop capture and records with the distribution
FFmpeg, whose encoder availability it reports. Silent recording is H.264-only;
measured-source recording adds the same fixed-shape AAC timeline and gap accounting used on Windows
and macOS. Linux does not advertise system-pointer capture.

## Failures below the application

A request can also fail before it reaches the application at all: Agent Control is disabled
(`agentControlDisabled`), the on-disk descriptor exists but could not be read (`discoveryFailed`),
its protocol version is incompatible (`protocolMismatch`), the frontend is not ready yet, the
broker's pending limit is full, the frontend did not answer in time, or the envelope was
unreadable.
The thin CLI companion also refuses to invoke an adjacent application binary built for another app
identity (`cliHostIdentityMismatch`), before that host can discover or contact a running app.
Inside the internal JSON-RPC error data, failures from this layer carry `"layer": "transport"`
alongside an internal `reason`, because they are not valid app results and must not be read as one.
The public CLI maps that internal distinction to its documented exit class and always emits the
common `{ schemaVersion, ok: false, error: { code, message, details? } }` envelope. A long wait
refused by the shared concurrency limit is instead an application error with public code
`waitLimitReached`.

## Display control and GUI coverage

[Display commands](../user/cli.md#display-sharing-and-status) reuse the Settings services.
Windows and macOS register the native Remote service for all three app identities. Gate discovery and execution
together for both wireless and USB. The current USB request identifies one pending
decision. The native service consumes it under its state lock.
Approval acknowledges the decision, and pairing completes separately.
Keep both approval and denial out of generic navigation, including cancellation.
Windows USB setup is a separate local user action. Agent Control cannot
launch the installer or answer its native confirmation. Setup never
approves a device or issues a pairing code.
Check session identity under the service lock before stopping or forgetting. Project each
device's assignment generation, alias, label and numbered display name as one opaque selector.
Recompute the name under the pairing lock when validating an edit. Assignment, local naming
and revocation use the same session and generation checks as Settings under the shared
pairing transaction. Repeating an existing assignment preserves its reader. Only its owning
Workbench can unassign a device. Log the fixed operation name without the alias or selector. A stale selector
must fail even if the device has returned to its previous Workbench. Keep service objects,
persistent device IDs, raw native errors and credentials out of normal responses.
Only `display.webLink` and `display.issueRemote` return private invitation material. Validate
sessions under the service lock and bind cancellation to a separate opaque ID. The session
log records a fixed action name and frontend outcome for sharing, pairing, credential access,
installation, retry, close decisions, unpinning, login retry, configuration import and reset.
An accepted transfer or closing request does not prove completion.
Dry runs are excluded. An absent outcome cannot establish success after an interrupted request.

Run `npm run acceptance:agent-control -- --scenario panel-title` with the dev binaries built
for the same checkout. It uses an isolated profile, exercises CLI and MCP across restarts,
checks refusals with sharing off and dismisses a synthetic Status warning. Verify positive
pairing and cable handover separately with an authorized device.

### Classify GUI operations

Run `npx vitest run src/agentControl/gui src/hooks/useTray.test.js src/uiNavigation/uiNavigationModel.test.js`.
These checks also run in the normal test suite. They need no paired device or native tray.

1. `guiActionInventory.test.js` scans desktop JSX and tray item declarations before consulting
   the manifest. For each new signature in `guiActionOwners.js`, identify the outcome and list
   the required command IDs joined by `+`, or bind a specific exception with a reason.
   Classify shared controls at the caller. Keep a separate row or repeated key for each occurrence.
   Review changed signatures even if only a label or callback changed. Unclassified actions,
   stale rows, unknown or unused exceptions and missing command handlers fail the suite.
2. Extend discovery for new control wrappers, spread-only interactions or menu construction
   patterns. Add a mounted case for new conditional states. `guiCoverage.test.jsx` exercises
   Settings, USB approval, Workspace and Dock panel menus and close decisions.
   `useTray.test.js` checks dynamic menu identities on simulated platforms.
3. `uiNavigationModel.test.js` compares literal Status IDs and their decisions with the public
   projection, including firmware and update producers. Classify each ID and action pair,
   check its dispatch branch and exercise the decision. Extend the scan for new construction patterns.

A signature describes a declaration. It cannot establish callback semantics, enumerate every
data-driven option or verify native behavior. Exercise the owning command and record unavailable
platform or device acceptance separately.

## Hardware Display updates

Hardware Display is available in all desktop identities and starts disabled.
The setting remains `hardwareDisplay` and the runtime projection remains
`runtime.hardwareDisplay`. The desktop update command family targets PLVS.
Status may also show a firmware offer. Opening its details does not authorize
writing a display. The dedicated risky install and retry actions require a fresh reviewed
target and exact version. Tie the review handle to the controller state, visible presentation
and UI generation. In Dock require both native visibility and an acknowledgement from the
accessory for this presentation, even when the offer ID repeats.
Keep generic dialog decisions disabled for firmware. Reject device changes before mutating settings while an
installation owns the USB connection.
