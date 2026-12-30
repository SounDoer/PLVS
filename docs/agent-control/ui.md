# UI Navigation

UI Navigation opens, locates, focuses, inspects, and safely closes temporary PLVS surfaces through
their existing React behavior. It expresses user intent; it is not a general click API and exposes
no DOM selectors, coordinates, form setters, or generic confirmation operation.

Command syntax and arguments are in [`generated/commands.md`](generated/commands.md).

## Inspection and targets

`ui inspect` reports transient presentation state for one running workbench: its process-local
`uiGeneration`, window form and visibility, active blocking-editor IDs, and a privacy-minimal list
of registered surfaces. Each surface has an opaque `surfaceId`, semantic kind and target, origin,
supported close/cancel actions, and only the state needed to navigate it safely. Draft field values,
feedback text, diagnostics, DOM details, geometry, and other authored content are never returned.

`status` lists the conditions behind the toolbar status entry, in the order it shows them, by
`id` (`panel-placement`, `notice`, `configuration-restart`, `audio-drop`, `audio-interruption`, `mix-capture`, `channel-layout`, `channel-layout-inferred`,
`update`) and `kind`.
Where available, entries also
include `helpTopic`, `helpTarget`, `action`, and `actionTarget`. Notice wording and details stay
out. A change in this list does not advance `uiGeneration`, so action IDs encode the current help
topic or action and are checked again immediately before dispatch.

This is intentionally separate from `app.inspect`. The application snapshot owns durable product
state and the global `revision`; `ui inspect` owns temporary presentation state. Callers normally
retain both tokens before navigation.

Development status walkthroughs register a read-only `status` event marker with the named fixture
phase. Open its toolbar menu with `ui show toolbar-menu --menu status` as for a real notice. The
private fixture reset token restores the real status presentation.

The public `show` targets are:

- `settings` opens Settings and selects one of `behavior`, `shortcuts`, `appearance`, `analysis`,
  `transfer`, `agent-control`, or `about`. The `about` target focuses the version and update area;
- `panel-settings` opens the settings surface for the exact `panelId` in the selected workbench;
- `theme-editor` starts or focuses `create`, `edit`, `customize`, or `duplicate` authoring and may
  select the `core`, `palettes`, or `advanced` page;
- `loudness-profile-editor` starts or focuses `create` or `edit` authoring;
- `feedback` opens or focuses a blank, unsent Feedback draft;
- `toolbar-menu` opens one toolbar menu: `sources`, `loudness-profile`, `panels`, `views`,
  `presets`, or `status`;
- `dock-toolbar` reveals the Dock toolbar;
- `panel-help` pins a panel's gesture reference, as clicking its question mark does;
- `panel-fullscreen` shows one panel in Fullscreen, as its header's Fullscreen button does;
- `add-panel` opens the Panels menu's Add Panel list;
- `source-group` expands the Sources menu's `channels`, `mixes`, `output`, `input` or
  `applications` group;
- `dropdown` opens a named dropdown in Settings, Panel Settings, Sources or Views.

A toolbar menu opens through the same path as a click on its button, so Sources refreshes its
source list and Auto-hide Controls keeps the toolbar shown while the menu is open. Opening one menu
replaces another. In the normal window and Fullscreen the surface is a `toolbarMenu` with target
`{ menu, presentation: "window" }`; while Settings is open the request fails with `uiConflict`. In
Dock the request first reveals the Dock toolbar, then opens the same editor beside the strip that
the button opens, anchored to that button, with `presentation: "dock"`. Sources is
`uiTargetNotVisible` in File source or when there is no source to choose, and Status is
`uiTargetNotVisible` while there are no conditions. `ui close` closes the menu as a click outside
does. Select sources, presets, and profiles through their owning families when available.

In a normal window, the Panels menu's `reset-layout` choice opens the same warning dialog as
its header icon. Use the confirmation surface's `cancel` or `confirm` choice. The Views menu's
`reset-view-settings` choice arms its inline confirmation. Use `cancel-reset` or `confirm-reset`
on the same menu, with the updated UI generation. It resets the current window's display settings
and preserves Dock settings and position. The initial reset choices are disabled at defaults.

In Dock, Panels exposes the same `reset-layout` choice and opens the Dock layout confirmation.
Dock Views exposes the same three reset choices. Confirming restores Dock's axis labels and
surface opacity and preserves its position, space reservation, and full-screen policy.

In File mode, open the Files menu with `ui show dropdown --control file-history:files`.
Its `choose-track:<item-id>` and `export-statistics` choices open the corresponding pickers.
`clear-all` and `cancel-batch` open the application's warnings and leave the decision to their
confirmation surfaces. The track and batch choices appear only while their controls are shown.
Settings exposes `reset-configuration` in Transfer to open the same reset warning as its button.
The Saved Items exporter exposes one `libraryExport` surface in the `pick` phase.
On that surface, `presets`, `themes` and `loudness` toggle group disclosure.
Use `all:<type>` to select or clear a category and `toggle:<type>:<index>` for a visible
item. Inspect the current choices and generation again after each change. Collapsed
groups retain their selections. The `export` choice opens the native file or folder
picker. Its response acknowledges the request to open the picker. Inspect again after
the user finishes. The picker keeps the surface busy until the operation settles.
The dedicated library export commands still write one pack at a time.
The Theme Editor's `open-preview` and `close-preview` choices show and dismiss Theme Preview
without changing the draft.

Where Mixes are supported, Sources declares Mix choices through `ui inspect` in both the main
window and Dock. Use its `add-mix`, `edit:<mix-id>`, or `select:<mix-id>` choice with
`ui decide`. The `sourceMixEditor` surface exposes `group:input` and `group:applications`
to expand or collapse a group. In Dock, capture the editor with `visual screenshot --target
dock-settings`. In Input,
`input:<device-id>` expands a device and exposes its `input-toggle:<index>` checkbox choices
with zero-based indices. Input selections accumulate across devices. Applications exposes `toggle:<application-id>`. Save requires at least one
checked application, input channel, or mapped playback device. Use `group:output` and
`output:<device-id>` to choose one whole device. A draft with both an output and applications
disables Save. `format:<key>` sets the Mix format. Hyphens replace dots in choice IDs, for
example `format:5-1`. The Follow Output choice includes the resolved format. For visual
inspection, use the `mix-format:select` dropdown target. An unavailable Mix member with replacement candidates
exposes `mix-replace:<source-id>` when its row is expanded. Use the Mix draft operation
`replaceSource` to choose the new member. Selected rows expose
`mix-routing:<source-id>` dropdown targets, with a
`:<lane>` suffix for an individual channel dropdown. Open or hide a multi-channel source's
per-channel settings with `routing:<source-id>`. The open rows offer
`route:to:<lane>:<role>`, `route:auto:<lane>`, `route:off:<lane>`, and eligible
`route:pair:<left>:<right>` choices. Use **Editor Draft Control** for all sources, including
individual physical input channels.
An invalid custom route disables Save.
Use the latest surface ID, revision and UI generation for each decision. These choices run the
same handlers as the editor controls. Use [Editor Draft Control](editor-drafts.md#mix-drafts)
to inspect or patch the full draft, including the name and channel destinations.

`add-panel` and `source-group` act inside an open menu: open the Panels or Sources menu first, or
the request is `surfaceUnavailable`. These commands work in the normal window and Dock.
`dropdown` takes a target id from `ui targets`, such as
`setting:appearance.interfaceSize` or `panel-control:<panelId>:<control>`; its surface closes as a
click outside does. Opening a dropdown only shows its options, for a screenshot or a tutorial
recording; there is deliberately no command that picks one. Change the value through the mutation
the target's `binding` names, such as `settings update`, `panel update`, or `dock panel update`, which applies the
app's validation and persistence. `panel-help` is available for the rendered tab of a normal or fullscreen panel.
A hover preview of the gesture reference, opened by the pointer resting on the question mark, is
the same surface.

Popovers, toolbar menus and dropdowns normally close when the PLVS window loses focus, as native
menus close when the user switches apps. An agent drives PLVS while another app keeps keyboard
focus, so a surface `show` opened ignores window blur: it stays until
`ui close`, Escape, or a click elsewhere in PLVS closes it. The user's first pointer or key input
in the window restores the normal behaviour.

`panel-fullscreen` accepts the rendered tab of a Workspace panel; a tab behind another tab in its
slot, or any panel in Dock, is `surfaceUnavailable`. The result is a `panelFullscreen` surface with
target `{ panelId }`. Fullscreen is transient presentation, like the button: it advances
`uiGeneration`, not the revision, and is never restored on the next launch. Showing another panel
replaces the current one. `ui close` exits Fullscreen as the header's exit button and Escape do.

`dock-toolbar` reveals the toolbar as the strip's arrow button does and is `surfaceUnavailable`
outside Dock. Its `dockToolbar` surface closes through the arrow's Hide intent, which also closes
any open Dock menu. While an error holds the toolbar open it offers no close action.

Settings, Theme/Profile authoring, and Feedback follow the current form. In Dock, their shared
content uses Settings or its separate authoring host, and navigation settles after that window is ready and the
requested content is visible. Nested dropdowns and draft decisions remain registered with the same
main-owned UI and Draft Control registries. Shared Theme/Profile/Feedback and Mix editors support
Dock entry with their drafts, subject to pending writes. Other blocking editors and preset operations retain their
existing refusals. `visual screenshot --target dock-settings` captures whichever settings/authoring
host presents the current flow. Panel Settings follows the current form instead of changing
it: in a normal window it may activate the containing Workspace tab through the existing Workspace
business operation, in Fullscreen it accepts only the currently rendered Panel, and in Dock it
accepts only a Dock Panel ID and opens the existing Dock editor accessory. A normal Workspace Panel
ID is never treated as a Dock Panel ID, or the reverse.

Close confirmation and Library conflict decisions also use the Dock authoring window. The same
decision choices are available through `ui inspect` in both forms.

Every CLI request is scoped to one Agent Control instance. With several workbenches running, use
`instances` and the global `--instance <instance-id>` option. Surface IDs and UI generations belong
only to that selected instance and must not be reused with another workbench.

## Status actions, fixed help destinations, and MCP Setup

Use `ui inspect` to read the current Status entries, then open the Status toolbar menu.
Run `ui action --target <id>` with the revision and UI generation returned by the open
command. Pass the entry's `helpTarget` for Troubleshooting or `actionTarget` for its in-app
action. A closed Status menu or a target that no longer applies is refused. Use `ui locate`
with `helpTarget` to find the rendered Troubleshooting control in the main window or Dock.
The pointer target for an in-app Status action remains `status-action:<id>`.
The **Restart Required** notice uses `status-action:configuration-restart:restart-configuration`
for `ui action`. PLVS starts the restart after the response is delivered.
Warnings for dropped audio, an interruption or an incomplete Mix can publish a `dismissTarget`.
Use it with the Status menu open. The identifier includes the specific warning occurrence.
A replacement, a repeated dismissal or an active Mix outage cannot be dismissed with that
target. A dismissed entry remains marked `dismissed` while other notices keep Status open.
The action never invokes Clear Measurement. Firmware entries report their phase and offer
the current details or retry action. Installation requires the dedicated reviewed target or the install button.

Panel placement reports the warning kind and keeps the pending unpin confirmation in the window.

Fixed help destinations are `help:docs`, `help:releases`, `help:sharesets`, and
`help:dialogue-detector`. The last uses the current Dialogue Detection setting. They
can be opened directly. A successful external action returns the URL accepted by the
system opener. Browser rendering and scrolling are outside the command result.

To copy the full **MCP Setup** prompt and JSON, first open `ui show settings --section agent-control`.
Use `ui action --target setting:agentControl.copyMcpSetup` with the current revision and UI
generation. This runs the Settings copy button in either window form, writes to the system clipboard,
and returns `copied: true` on success. The action requires **MCP Setup** to be available in the
active section. The revision and UI generation stay the same. If the clipboard write fails, the
command reports `uiActionUnavailable` with a clipboard error message.

## Two concurrency tokens

`revision` and `uiGeneration` protect different facts:

- `expectedRevision` protects the durable state used to resolve the target, such as Panel identity,
  tab membership, and window form;
- `expectedUiGeneration` protects temporary intent, such as which dialog or editor is currently
  open.

`uiGeneration` is an unsigned process-local counter that resets when PLVS restarts. It advances
once when a public UI surface mounts or unmounts, its semantic target changes, or another
low-frequency navigation fact changes. It does not advance for typing, hover, pointer movement,
animation frames, raw scroll position, tooltips, measurement frames, or update progress ticks.
Transient UI changes do not advance the global revision.

`ui show`, `ui close`, `ui cancel`, and `ui decide` require both expected tokens. A mismatch fails before the requested
transition. If revealing Panel Settings activates another Workspace tab, that durable Workspace
change follows the existing business path and advances the global revision normally; the resulting
UI transition also advances `uiGeneration`.

## Show, settlement, and idempotency

`show` may activate a supported Panel tab through its existing business function, mount or
retarget the requested surface, and focus its semantic section inside the selected workbench. It
neither moves the PLVS window nor takes keyboard focus from the user's current app, on every
platform; the surface settles even while PLVS is covered, minimized, or hidden. A later
[visual capture](visual.md#background-windows) reveals the window without focus only if it needs
pixels the window cannot draw. Use `window show` to put PLVS in front of the user deliberately. It never invokes Save, Send, Confirm, Delete, Reset, Import, Export, Install,
Restart, or Apply, and it accepts no form values.

A successful command waits for the requested component to mount and commit its semantic target,
then for stable non-zero bounds across the render barrier. It returns `changed`, `action`, the
current `revision` and `uiGeneration`, the exact `surface`, and compact UI state. A bounded failure
is `uiNotSettled`; inspect before deciding whether to retry.

Repeating an exact settled target is idempotent: it returns `changed: false` and advances neither
token. Selecting another Settings section or
Panel is a real presentation change and advances `uiGeneration` once.

The `settings` surface's `section` is the section on screen. It stays the requested section until
the user scrolls Settings; it then follows the section whose top has reached the top of the scroll
area, advancing `uiGeneration` when that changes. Settings opens again at `behavior`.

An existing blocking editor is never discarded to satisfy navigation. A matching target may be a
no-op; otherwise the request fails without closing or replacing the editor. Event-driven or nested
decision surfaces likewise remain authoritative and can block navigation. The Quick Tour card is
the exception: it steps aside for whatever opens and returns afterwards, so it never blocks `show`.

For authoring, identity includes the mode and source Theme/Profile ID; Theme identity also includes
the requested page. Create/customize/duplicate may create a transient draft and preview, but no
library item exists and no persistence occurs until the user chooses Save or the exact editor is committed by `editor-draft save`. A different
authoring identity fails with `editorActive` and leaves the current draft untouched. Editors and
Feedback block scene replacement immediately when open, before they become dirty.

## Exact close and cancel

`ui close <surface-id>` requires the opaque ID returned by `ui inspect` or `ui show`. It operates
only on that mounted surface and invokes the same Close or Escape intent as the component. It does
not fall back to the topmost surface after a race, bypass draft handling, or call a lower-level
state setter. If the surface disappeared, the result is `uiSurfaceNotFound`; cleanup tools may
inspect and treat absence of the surface they opened as already clean.

`ui cancel <surface-id>` invokes the exact surface's current Cancel or Escape intent. Clean editors
close normally. Dirty editors open their real discard confirmation and keep the draft until the
user chooses what to do. The linked `editor-draft discard` command also checks the original
draft generation. Feedback Cancel closes the unsent draft without reading diagnostics or sending
a request.

## Answer a dialog

Read the top surface in `ui inspect` and pass its exact surface ID and an enabled choice ID
to [`ui decide`](generated/commands.md#uidecide).

Choices follow the mounted dialog's buttons and state. A different, covered, or busy dialog
cannot consume the choice. Actions that can close or restart PLVS are accepted for execution
after the CLI receives its response. Inspect again to observe the outcome.

The audio track picker exposes one `track:<index>` choice for each track the probe found. The
existing path-based commands can still select a track before opening a picker. For Feedback,
inspect and fill the draft with [Editor Draft Control](editor-drafts.md). Its `send` choice supports
`--dry-run`, which returns the submission payload in `result.preview` without posting it. A real
Feedback or crash report Send transmits data to the service. Crash report `later` dismisses the
prompt without transmitting or deleting the saved report.

The Quick Tour card is observed the same way. While its invitation or a step is on screen it is a
`quickTour` event surface with target `{ phase, step }`: `phase` is `invitation` or `tour`, and
`step` counts from 1 (null on the invitation). Its card text is not reported. `ui close` is the
card's own close intent: the tour is recorded as dismissed and does not return on the next launch,
exactly as when the user closes it.

`ui quick-tour start`, `next` and `back` press the tour's own buttons. `start` is Start Tour on the
invitation, or the Settings footer's Quick Tour link when no tour is on screen; it is
`surfaceUnavailable` outside the normal Live window and `uiConflict` while Settings or a blocking
editor is open. `next` is Next, or Finish on the last step, which records the tour as completed and
removes the surface. `back` is Back and is `uiActionUnavailable` on the first step. Each settles on
the tour's next state. While paused, Next, Back and Finish fail before changing the step.
Return to the normal Live window and dismiss any covering surface before navigating.
There is no command to jump to a step or to show the card by itself.

## Scrolling and revealing controls

Components declare named scroll containers with `data-ui-target="scroll:<name>"`.
`ui targets` includes mounted, rendered scroll containers with their owning surface and
`scroll.axes`. Check `maxLeft` and `maxTop` for actual overflow. A container may fit all
its content at the current window size. Stats uses `scroll:stats:<panelId>` in both window
forms and exposes each rendered metric as `stat:<panelId>:<metricId>`. The Dock strip
declares `scroll:dock-strip` and its panels declare `dock-panel:<panelId>`.

`ui.scroll` moves the nearest scroll container on the requested axis, starting at the named
target itself. Choose exactly one of `to`, `by` (signed integer CSS pixels) or `percent`
(integer percentage of the range). Left and right imply x, top and bottom imply y, and
relative or percentage moves default to y. Conflicting axes are invalid. Offsets clamp to
the range. A missing container returns `uiActionUnavailable`.

`ui.reveal` scrolls the ancestors of a mounted target on both axes, from inner to outer.
Callers may use a known offscreen ID even when it is absent from `ui targets`. Neither
action opens surfaces, changes focus or injects input. Both use the navigation queue and
tokens. They move immediately by default or animate for `durationMs`. Scrolling Settings
can change the active section and advance the UI generation. Each animation frame checks
that the document is visible and the target is rendered outside hidden or inert subtrees.
Hidden documents reject even a no-op with `uiTargetNotVisible`. The same check runs
after each of the two frames used to settle a move.

The main WebView resolves its own targets first. For other targets it queries visible Dock
accessories and sends the action only to the owning WebView. After registering the reply
listener, it rechecks both tokens and the owner's visibility immediately before dispatch.
Live accessory lookups take precedence over cached pointer reports, including when no
window finds the target. Ambiguous or incomplete lookups fail before motion. The same code measures and
scrolls in the owning document. Measurements stay in local CSS pixels.

Results include `changed`, `target`, `surface` and `scroll`. The latter reports `axes`,
`top`, `maxTop`, `clientHeight`, `percent` (vertical), `left`, `maxLeft`, `clientWidth`
and `percentX`, or null without a container. `ui.locate` reports the nearest container
including for mounted controls outside its viewport.

## Targets and locate

`ui targets` lists the named pointer targets currently on screen, and `ui locate --target <id>`
reports whether one is visible and its rectangle clipped to the viewport and enclosing
scroll areas in CSS pixels relative to the owning WebView,
together with the viewport size. Names are declared by the components that render them; see
[Pointer Control](pointer.md) for the vocabulary. An undeclared name is `uiTargetNotFound`.

Visible main-window targets include `state` when the rendered element exposes an applicable
native or ARIA state. Fields are `pressed`, `expanded`, `selected`, `checked`, and `disabled`.
Values are booleans, with `"mixed"` also possible for `pressed` and `checked`. For example,
`toolbar:dialogue-detection` reports the pressed state of the rendered File toolbar button.

A target whose value an Agent Control mutation owns carries `binding`: the `command` that changes
it and the field it changes, because target names follow the stored control keys rather than the
public fields. A Panel Settings row reports `{ command: "panel update", panelId, path }`, a linked
range row `{ command: "axis panel update", panelId, axis }`, and a Settings row
`{ command: "settings update", path }`. For example `panel-control:spectrum:spectrumGrid` is
`panel update spectrum` with `{ "grid": ... }`. Buttons, tabs and actions have no binding. Supported toolbar menu buttons carry
`navigation { command, args }` pointing to their opening command. Open named Select controls
expose read-only `options` with value, label, selection, and disabled state.

In File mode, `toolbar:dialogue-detection` identifies the Dialogue Detection switch. Set its value
through [Settings Control](settings.md#file-dialogue-detection). When present, the summary's
`file-summary:details` and `file-summary:warning` targets also accept
`ui show dropdown --control <target-id>` with the current revision and UI generation.

## Errors

Stable UI Navigation errors are:

- `uiGenerationConflict` for a stale UI token;
- `uiSurfaceNotFound`, `uiTargetNotFound`, and `uiTargetNotVisible` for exact surface or semantic
  target failures;
- `surfaceUnavailable` when the current build, platform, or window form cannot host the target;
- `uiActionUnavailable` when a surface does not expose the requested close/cancel intent;
- `uiConflict` for an active blocking editor or decision surface;
- `uiBusy` for a real non-dismissible phase;
- `uiNotSettled` when the bounded component-owned render barrier is not observed.

Existing `revisionConflict` and Panel errors retain their normal meanings. A failure never silently
closes a surface, discards a draft, or retries with newer tokens.

## Screenshot orchestration

Screenshots optionally accept `--expected-ui-generation`. It is checked with optional
`--expected-revision` after render settlement and before capture allocation. A stale token creates
no artifact. This supports deterministic UI review without external UI automation:

```powershell
$ui = plvs-cli ui inspect --json | ConvertFrom-Json
$shown = plvs-cli ui show settings --section appearance `
  --expected-revision $ui.result.revision `
  --expected-ui-generation $ui.result.uiGeneration --json | ConvertFrom-Json

plvs-cli visual screenshot --target main `
  --expected-revision $shown.result.revision `
  --expected-ui-generation $shown.result.uiGeneration `
  --out .\settings-appearance.png --json

plvs-cli ui close $shown.result.surface.surfaceId `
  --expected-revision $shown.result.revision `
  --expected-ui-generation $shown.result.uiGeneration --json
```

Scenario tools should restore durable state through the owning Agent Control families, close only
the exact surfaces they opened, and verify final state with both `inspect` and `ui inspect`.

## Visual walkthrough tooling

The repository's ordinary product-surface walkthrough uses only `plvs-cli`:

```powershell
npm run ui:walkthrough -- --manifest scripts/ui-walkthrough/product-surfaces.example.json --out-dir artifacts/ui-walkthrough
```

Copy the example and replace its explicit workbench instance ID. The checked manifest accepts one
semantic UI target per scenario, contained screenshot outputs, optional bounded Settings/View
patches, and an exact declaration of every durable field touched. The runner refuses a pre-existing
surface, blocking editor, event decision, missing capability, undeclared field, arbitrary command,
shell string, selector, generic confirmation, or output path escape. It writes temporary mutation
documents in a private directory, dismisses only the surface it opened, restores and verifies each
scenario before preparing the next, and records success or bounded failure evidence in `run.json`
and `report.json`. The checked product manifest also
analyzes a deterministic stereo WAV through Transport Control, captures the populated File-analysis
workspace, removes the temporary session, and verifies that the original source lifecycle was
restored.

The repository tool also supports `--plan`, `--status <run.json>`, and `--recover <run.json>`.
Planning validates capabilities without mutation. Status reads the bounded private journal without
connecting to PLVS. Recovery targets only its recorded workbench and reconciles fields by exact
before/applied values and transient resources by opaque identity. It may rebase cleanup across an
unrelated global revision only after the touched fields are inspected again. Divergent fields,
replacement resources, uncertain drafts, changed Manifests, and instance mismatches are preserved;
there is no force recovery. These are developer-tool modes, not public `plvs-cli` transaction or
rollback commands, and they do not appear in public capabilities or generated CLI documentation.

Settings, normal or Dock Panel Settings, toolbar menus, clean Theme/Profile drafts, blank Feedback, and ordinary
Workspace/Dock captures belong on this path. Event-only Update, Crash Report, Close Confirmation,
and Library Conflict screenshots use the dev-identity event-fixture protocol described in
the implementation contract. A fixture establishes only the legal production scene; inspection,
capture, and dismissible recovery still use this public UI Navigation contract. Library Conflict is
non-dismissible and therefore uses an exact private reset token.

The fixture protocol is deliberately not a public `ui show` family and is absent from public
capabilities, help, completion, schema, and packaged CLIs. See `docs/desktop-development.md` for the real desktop
and exact pixel-comparison workflow. Other exceptional states need a new closed, owner-backed
fixture and contract tests; they must not introduce selectors, arbitrary input, or React/store
mutation. The isolated sharesets-preview renderer may continue to use Playwright because it renders
a browser preview application, not the running PLVS workbench.

## Targeted desktop actions

The [desktop commands](../user/cli.md#desktop-actions) bind close choices to the active
dialog and revalidate after response delivery. The QR actions require the current
Settings surface, UI generation and sharing session. Dock Settings forwards only the Web
session handle and requested visibility. Never serialize the invitation on this channel.
