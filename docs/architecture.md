# PLVS — Architecture

> **Purpose**: the technical map of PLVS — stack, directory layout, audio pipeline, frontend/backend communication, theme system.  
> **Audience**: the project author and AI agents. The **implementation on `main`** is authoritative; when this document and the code disagree, the code wins.  
> See [product scope](prd.md), [Design System](design-system/README.md), and the [documentation index](README.md).

---

## 1. Tech stack

**Tauri 2 + Rust (backend) + React 19 / Vite (frontend)**

| Layer         | Technology                        | Responsibility                                            |
| ------------- | --------------------------------- | --------------------------------------------------------- |
| Desktop shell | Tauri 2                           | System WebView, process management, platform API bridging |
| Audio engine  | Rust + cpal / Core Audio          | PCM capture, DSP (peak / LUFS / FFT / vectorscope)        |
| Frontend UI   | React 19 + Vite + Tailwind CSS v4 | Panel rendering, layout, settings                         |
| Components    | shadcn/ui (Radix)                 | Shell and settings controls                               |
| Tests         | Vitest                            | Frontend unit tests (next to the source, `*.test.js/jsx`) |

Rust lets the audio engine avoid garbage collection on the realtime callback thread. Tauri uses the
system WebView, which keeps the desktop package smaller and lets the same React UI run across platforms.

---

## 2. System architecture

```
┌─────────────────────────────────────────────┐
│              Tauri Application               │
│                                              │
│  ┌──────────────┐       ┌─────────────────┐  │
│  │   Frontend   │◄──────│   Rust Backend  │  │
│  │ React + Vite │Channel│                 │  │
│  │              │ ~60Hz │  Audio Engine   │  │
│  │  • Panels    │       │  ┌───────────┐  │  │
│  │  • Controls  │◄──────│  │ cpal /    │  │  │
│  │  • Settings  │ Event │  │ Core Audio│  │  │
│  │              │ ~2Hz  │  └─────┬─────┘  │  │
│  │              │──────►│        ▼        │  │
│  │              │invoke │  DSP Pipeline   │  │
│  └──────────────┘       └─────────────────┘  │
└─────────────────────────────────────────────┘
         ▲
         │ WASAPI Loopback (Windows) / Core Audio Tap (macOS 14.2+)
    System Audio
```

**Data flow:**

1. **Capture**: Rust obtains PCM through cpal (Windows WASAPI Loopback + physical inputs) or the macOS Core Audio Tap.
2. **DSP**: the audio thread computes Peak / True Peak / LUFS / FFT spectrum / correlation in parallel.
3. **Push**: high-rate metrics (~60 Hz) → Tauri Channel; low-rate state (~2 Hz) → Tauri Event.
4. **Render**: React subscribes to the data and updates the panels.
5. **Control**: frontend actions (START/STOP/device switch) → `invoke` a Rust command.

The desktop app also has a low-rate semantic control path: `plvs-cli` Agent Control commands find the
running instance with the same identity through a named pipe with a current-user ACL on Windows and
a private Unix socket on macOS and Linux. The Rust broker only handles authentication, rate
limiting, timeouts and request correlation, then routes the request to the main WebView. Workspace
validation, revision, one-shot replacement and persistence completion remain owned by the React
frontend; the broker does not duplicate business state and does not broadcast requests to accessory
WebViews.

Transient editor authoring uses a separate mounted-draft registry in the React workbench. Each
adapter is bound to the UI Navigation surface ID for one Theme/Profile editor lifetime and exposes
only owner-provided snapshot, atomic document transaction, history, linked-discard, and explicit Save
functions. Save rechecks the source, uses the normal owner commit, and awaits observed library/editor
state plus durable persistence; other draft actions remain transient.
Its `draftGeneration` is local to that lifetime; it never advances or substitutes for the durable
Agent Control revision. Closing or replacing the editor unregisters the adapter, so an old command
cannot resolve to a later draft.

### Multi-workbench runtime

Each metering workbench is one Tauri process with its own Rust audio engine, React runtime, native
window and single-writer Workspace file. A shared SQLite database in WAL mode owns Library items,
ordering, revisions, global preferences and the ordered restore set. Item and collection writes use
expected revisions; Workspace state never shares a writer and measurement history is never
persisted. Boot migrates the legacy `plvs-settings.json` when needed, then hydrates the Workspace
and shared data before the frontend first reads them.

A fresh Workbench gets a random UUID-based Workspace ID. Cold launch opens the first Workspace
in the saved restore set and the coordinator opens the rest. Legacy Workspace IDs are kept on
upgrade. An individual quit retires a Workspace only at native exit and only while another live
Workspace remains in the restore set. Retirement commits the restore-set removal and queues
disk cleanup together. The Workspace lifecycle lock serializes startup registration with
retirement and cleanup. A peer must have published its running Workbench state before it
qualifies for retirement. Native exit records deferred retirement if the Library cannot write;
startup retries it and any pending disk cleanup. Pre-existing untracked directories stay
outside this queue. Restore launches are tied to their coordinator generation, and Quit PLVS
holds the identity-wide operation lock until exit to keep startup retries from reopening peers.

On macOS, LaunchServices sends a reopen event to the running application instead of starting a
second process. A reopen with a visible workbench spawns an ordinary additional process; when all
windows are hidden it only shows the existing workbench.

An identity-scoped file lock elects one coordinator generation. The coordinator owns the Tray,
global shortcut, Open at Login registration and updater. Every process publishes a heartbeat
descriptor containing its random instance ID, Workspace ID, Source-derived label, capture state,
visibility and focus sequence. Agent Control uses a unique authenticated pipe/socket for each
instance; the identity-wide compatibility endpoint follows the coordinator. Dev, Preview
and Stable application identifiers therefore produce separate data, lock, registry and endpoint
namespaces.

The heartbeat descriptor also carries a frontend-owned Tray snapshot: source choices and selection,
preset labels and selection, and availability guards. Only the internal Tray inventory includes
this presentation data; public CLI instance summaries retain their existing shape. With multiple
workbenches the Tray builds the same complete control group for each instance. Windows opens an
app-owned accessory directly on right-click. It uses the same menu definitions and action guards
and receives the owner's active Theme publication and Interface Size. It measures its content in
CSS pixels, then the native host sizes and positions it using the WebView scale. Workbench actions
expand in place. Source and Preset share a scrollable side menu within the same WebView. The native
window region follows the two surfaces so the gap and uncovered area do not intercept input.
The main menu fits the monitor bounds so a Dock reservation cannot move it away from the Tray.
Without an icon anchor, it centers within the available work area. Locate and Show hold the accessory
open during target activation, then return keyboard focus to the menu. Other platforms attach a
native menu for the Tray's lifetime.
Keyed reconciliation updates labels, checks, enabled state and
child membership while retaining surviving item handles and their action channels. Callbacks read
the latest workbench state. Replacing the attached menu can detach the Windows command handler
while an older popup is still open; see [ADR 0041](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0041-retain-native-tray-menu-handles.md).
Targeted hide, Settings, source selection and preset actions use the existing instance mailbox with
an optional selection ID; the receiving React runtime calls its own window, source or preset
business function. Native coordination relays these actions without mutating frontend stores.

Configurable keyboard shortcuts are defined by one action catalogue shared by Settings, focused
window matching, portable configuration profiles, and Agent Control. The identity-wide
`keyboardShortcuts` global preference stores every known action in one revisioned object. Only the
coordinator owns native registrations; a global press routes the action ID to the most recently
focused workbench, where it uses the same source business action as a focused-window key press.
Legacy Clear preference keys are read only to synthesize this object when the new preference is
absent.

Complete Setup v3 stores the shared `sourceMix` collection alongside Presets, Themes and Loudness
Profiles in one Library transaction. The selected Source belongs to the importing Workspace.
A v1 or v2 file omits Mixes by design, so its normalized form keeps the older version through
validation and import. Only an explicit empty v3 list or Reset clears all Mixes. This distinction
prevents older backups from erasing a collection they could never restore. Device availability
does not determine backup validity. An explicit replacement in the Mix draft moves the channel
overrides to a compatible source before the existing Save path publishes the change.

Commands that affect the complete process set use disk-backed, instance-targeted mailboxes. Update,
configuration replacement and full-app quit have a prepare phase in which every process checks its
blocking editors, stops capture and flushes persistence. Only unanimous acknowledgements allow the
commit phase to close peers; timeout or refusal aborts. A debug-only absolute app-data override
allows real multi-process desktop tests to keep persistence, restore metadata, artifacts and logs
inside a disposable root; packaged builds reject it.

Lifecycle readiness reads explicitly commit pending React updates with `flushSync` and a local
coordination revision before checking editors or measurement activity. A native stop acknowledgement
can resolve before React publishes the stopped state; conversely, a new start can be queued while
retirement or an acknowledgement is awaiting IPC. Checking only the last committed snapshot either
refuses a completed stop or misses that restart. A commit barrier covers Live, File cancellation and
editor state together without maintaining a second readiness model or relying on a timed delay.
These reads belong to business operations outside render and effects. Peer quit performs its final
readiness checks before one native command publishes the mailbox completion and commits process exit.
There is no frontend continuation that can veto exit after that completion. A failed acknowledgement
leaves the process open and its preparation available for recovery. Recovery and update relaunch use
the same current-state boundary.

Update preferences belong to the identity-wide settings domain, independently of imported
workspaces/configuration profiles. The Hardware Display setting is identity-wide the same way, and
configuration profiles leave it out because it names this computer's display and Workbench. Fresh initialization leaves consent unresolved; migration of
existing data enables checking only. The React update controller owns the scheduled/manual reason,
frozen details target, progress, and presentation; Rust owns distribution eligibility, transfer
leases, verified installation-scoped cache, and installer handoff. Native automatic requests recheck
persisted preferences, including after download. Cancellation generations reject late completion.
Packages are checked against the trusted updater key and signed version on staging and again before
installation. Manifest notes are display data, not authenticated authority.

A fresh-session probe and installation entry gate use file leases, not process-local flags. After
explicit confirmation a helper verifies cached bytes and acquires the entry gate before the
workbench save barrier. Windows runs a copied executable so the installed binary can be replaced;
macOS copies the complete signed application bundle because a detached Mach-O fails Developer ID
validation. Startup confirmations inspect peers without stopping them; in-session manual
updates use the existing global prepare/commit protocol. The helper waits up to five minutes for the
old processes to exit, records the attempt with its own process identity, waits for Windows NSIS,
macOS replacement, or the Linux Polkit/APT installer to return, then releases the gate and
relaunches the application.
While the recorded helper or installer is alive, a new workspace cannot start. Once neither is alive,
an unfinished attempt is recorded as failed and the installed version starts. A completed or failed
attempt is not automatically retried. A fresh session removes previous helper artifacts. Updater
commands are not exposed to webviews; only the native update commands can install. The offline adapter and its trust boundary are described in
[ADR 0030](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0030-verify-cached-updates-through-updater-adapter.md).

Dock update/setup presentation is an independent `dock-update` accessory with event permissions
only. It loads `dock-update.html`, so its WebView starts without loading the workspace entry point.
Like the toolbar and editor accessories it is not created at startup: its WebView renderer
costs about 50 MB, and most sessions never show it. While docked, the main window creates it as soon
as an update, details or first-launch setup exists, so it is normally ready before a click; Preview
never creates it. It consumes the main owner's serialized state and semantic actions; it has no updater
authority or settings store writer. The same setup and changelog content renders in normal form.
The selected target and setup draft survive host changes. Dock toolbar/editor windows remain
independent, and update detail visibility never changes strip geometry.

Dev-identity builds also enable a closed Agent Control event-fixture layer for deterministic
screenshots of interfaces normally opened by updater, crash, close, or persistence-conflict events.
The layer is not part of the public CLI: it asks the same React owner that handles the real event to
establish or exactly reset a tagged scene, while UI Navigation remains the authority for blocking,
surface identity, inspection, and safe dismissal. Fixture provenance stays outside component props
and is never persisted.

Visual Capture keeps the same semantic boundary: React chooses the capture target, waits for a stable
paint and supplies CSS geometry; Rust owns the private artifacts, concurrency and lifecycle. Windows
screenshots use WebView2 and macOS screenshots use the WKWebView snapshot; both capture only the PLVS
WebView content. Linux uses the corresponding WebKitGTK visible-WebView snapshot, so Wayland needs
no desktop-capture portal. Windows recording uses Windows Graphics Capture and Media Foundation,
macOS recording uses ScreenCaptureKit and AVAssetWriter, and Linux sends WebKitGTK frames to the
distribution FFmpeg at `/usr/bin/ffmpeg`, never the audio-only sidecar, after checking that it has
the libx264 and AAC encoders ([ADR 0037](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0037-linux-recording-uses-distribution-ffmpeg.md)).
All three reuse Rust's measured-source PCM timeline and encode
H.264/AAC MP4 when audio is requested; explicit silent recordings contain only H.264 video. Linux
does not advertise system-pointer capture. The timeline places each buffer at the time it arrived
from the device, stamped when the capture backend queues it, not when the meter thread later
publishes it; a meter thread delayed by earlier work therefore cannot turn continuous audio into
recorded silence.

### Frontend state ownership

Application state in the main window is owned by React context providers, one per domain, nested in
`App` (`src/App.jsx`) in dependency order. A provider reads the providers that enclose it and
never one it encloses. The reasons are in
[ADR 0022](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0022-ordered-providers-own-frontend-state.md).

| Owner (outermost first) | Owns                                                                                                    | Read through                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Workspace               | Split tree, panels, panel controls, shared axis viewports                                               | `useWorkspaceStore`                                                  |
| MeterRuntime            | Source mode, live and file lifecycle, notices and scrub position, the per-frame assembly                | `useMeterRuntime`, `useMeterDisplayState`, `useMeterRuntimeAssembly` |
| BlockingEditors         | Which draft-style editors are open                                                                      | `useBlockingEditors`                                                 |
| UiNavigation            | Transient navigation intent and the mounted-surface registry                                            | `useUiNavigation`                                                    |
| LoudnessProfile         | Profile library, selection and draft                                                                    | `useLoudnessProfile`                                                 |
| Settings                | Every stored preference, including the view values and the pin                                          | `useAppSettings`                                                     |
| SceneGuard              | The composed rule that refuses scene operations                                                         | `useSceneGuard`                                                      |
| Dock                    | Dock mode, strip layout, enter and exit transitions                                                     | `useDock`                                                            |
| WindowChrome            | Applying pin, decorations, shadow and glass to the window; the view setters                             | `useWindowChrome`                                                    |
| Presets                 | Preset library and the Dock hand-off on apply                                                           | `usePresetLibrary`                                                   |
| Source                  | Device inventory, selected source and its labels                                                        | `useSource`                                                          |
| SourceActions           | Start, stop, clear, shortcut dispatch and the file actions                                              | `useSourceActions`                                                   |
| ShortcutSettings        | Configured bindings and coordinator-owned global registrations                                          | `useAppSettings` in the workbench                                    |
| AppLifecycle            | Window visibility, tray, updates, close dialog, crash reports, global shortcuts                         | `useAppLifecycle`                                                    |
| DisplaySnapshot         | What the panels and the transport pill show now, live or at the scrub position; changes per meter frame | `useDisplaySnapshot`, `useDisplaySummary`, `useDisplayChannels`      |
| AnalysisSession         | Channel count and labels, analysis requests, their sync to the engine, panel-control clamps             | `useAnalysisSession`                                                 |
| DockAccessories         | When each Dock accessory window is shown, the state published to them, what their actions do            | `useDockAccessories`                                                 |
| AgentControlState       | Whether Agent Control is enabled, platform capture capabilities, the recording state                    | `useAgentControlState`                                               |

`useMeterRuntimeAssembly` and `useDisplaySnapshot` change on every meter frame; only a component
that works per frame should read them. Notices and the scrub position come from
`useMeterDisplayState`. Source actions read the current intake and File request inputs through
stable runtime references at the time of the action. Analysis configuration subscribes to
`useDisplayChannels` for the displayed channel count, ordered automatic roles and layout
availability. Neither provider subscribes to level changes. Reordering channels or changing
layout availability still updates analysis configuration even if the count stays the same.

`AppContent`, Dock accessories and Agent Control read `useDisplaySummary`. It pairs transport
state with history availability and the displayed scalar history. Its version changes even when
the ring is full and its length stays constant. The summary and panel readings come from the
same `useSnapshot` result, so selecting history and returning to Live need no second clock or
independent cache.

`AppContent` assembles the shell as children of `RuntimePanelDataProvider`. Only the provider
reads `usePanelRuntimeData` to publish frame, history, metrics and chrome data. A meter update
can reach subscribed panels while React reuses the shell children. The ShareSets preview supplies
its fixture through the same `PanelDataProviders` without mounting the desktop runtime.

The Desktop adapter keeps channel metadata writes, File selection, guarded operations and
the performance harness in `usePanelRuntimeData`. The presentation hook `useDisplayData`
accepts resolved input and optional operations. The read-only path can instead adapt an
`openLiveReader` publication through `displayReaderInputs`. The reader owns its delivery
and history, while a follower can supply the host's instrument state separately. Attaching a
new reader cannot reconstruct an older Hold from the current frame alone.

`WorkspaceSurface` applies the same Live Snapshot palette on Desktop and Web.
`WorkspaceLayout` owns the split root, empty state and Escape handling.
Desktop splits, desktop fullscreen and `DisplayWorkspace` share `usePanelView`
and `PanelView` for panel controls, axes, fit, visibility, history scope,
`PanelFrame` and the nine renderers. The frame controls header placement
and visibility. The header renders the same tabs and accepts actions from its owner.
Only Desktop imports the editing controls, registers Agent Control targets and
supplies drag and close handlers. Web keeps the Workspace presentation when the
host enters Dock and can reveal a hidden header without resizing the plot.
Both entry points initialize keyboard navigation without sharing a settings store.

Only Desktop supplies the draggable divider and editable leaf. The CSS layout
and the pixel solver share split sizing rules. `displayLayout` converts pins to
proportions using the last measured normal workspace. Dock and File history
notices replace that surface, so the host suspends measurement and observes
the replacement on return. Without a measurement the viewer uses stored split
proportions. A Dock strip cannot supply the dimensions of the full workspace.
File history notices share the desktop message and omit the restore action.

The projection keeps all shared tabs. Selection and enlargement belong to each viewer. They leave analysis demand,
Preset comparison and the Workbench cursor alone. The display data objects contain local
functions and history indexes. They are not a network payload or an access control boundary.

The opt-in Web Display listener serves a separate browser entry. While viewers
follow a running Live measurement, `webDisplay/followLive.js` opens one shared
reader on that Workbench. It follows the existing analysis demand with its own
delivery queue and acknowledgements. The host compares native measurement
times within the same stream and reset because each reader numbers its own
frames. File, Snapshot and stopped views use the prepared desktop view.
The host releases the extra reader when the Workbench leaves live monitoring
or the last viewer disconnects.
The Workbench still owns history, Hold, layout and measurement. The browser
never boots the desktop app or a persistence backend.
The host projects open tabs and resolved presentation inputs in
`webDisplay/projectView.js`. Each time axis grants its visible range, including inactive
tabs. The projection and the panels share the Loudness left boundary, Spectrogram
paint window, Snapshot options and peak release calculation. Viewers rebase the
host clock locally. Disjoint ranges do not grant intervening rows. Each Spectrogram channel marker
carries its measurement time so gaps remain visible even without a Loudness track
to supply row timestamps. With History Length Off, only
the unrecorded Live buffer supplies chart pages. Check the scalar source identity
and bind the spectrum lookup to the same buffer so a setting change cannot expose
the outgoing archive through the Off view. The host sends the Live scroll
bound by window width so the browser need not search timestamps outside those ranges. Workbench totals and panel Hold
remain authoritative even when their contributing readings precede those ranges.
Custom colors use a viewer-local theme name and ID. Palette library IDs stay on Desktop.
The Live feed includes a Vectorscope path only when an open Lissajous tab uses that pair.
Spectrum and Stereo Map frequency grids and per-channel maxima travel separately
from changing values. Each viewer gets them on join and whenever their wire values
change. An empty maxima section clears previously available readings. Short channel
vectors can use Float64 to preserve JSON number precision. A spectrum vector can use
centi-dB codes only when every value round-trips to the same Float32 as before.
Spectrum gap repair copies the validated packed rows into reader-owned chunks
without expanding them to floats. Web can serialize those rows directly. A missing
secondary bin is NaN, so its curve keeps the Float32 fallback. The same code
on the primary curve represents silence.

Display row revisions in `lib/displayRows.js` are local to a JS runtime.
The FrameWire consumer marks delivered grids and read-only Live analysis rows.
Cumulative Spectrum Hold advances its revision on in-place changes. Desktop
and USB reuse matching grid calculations. Web caches one encoding per eligible
section in the current baseline and still compares against each viewer's
accepted state. Unmarked rows, including mutable Decay, always take the full
encoding path. Revisions never replace measurement IDs or delivery sequences.

Dock reconciliation publishes only changed native state. Republishing an identical
state can invalidate the display configuration and restart each viewer's history.

`webDisplay/publisher.js` keeps the latest pending view and sends current readings
alongside bounded history pages. Live delivery can schedule publication between
React commits. The host still runs in the Workbench WebView. Rust checks the
sharing session before discovery and publication. When Live goes quiet, it
checks reader progress and meter responsiveness before renewing a reading.
If Rust rejects a stale reading, the host waits for a newer measurement
before resuming publication. Reattaching after a lost acknowledgement
preserves a valid reading and keeps any existing freshness check in force.

The publisher encodes all viewer groups before awaiting the first
IPC call because Live history can roll over and shift row indices during that wait.
Live viewers and new baselines go first. During simultaneous recovery the first
older page rotates among groups. After a soft 2 ms budget for preparing group
packets, the remaining groups still receive fresh readings and the new tail.
Deferred older rows and cold retries keep their place for the next publication.
When a Live tail fills a page, keep the accepted overlap. Track larger jumps
as missing sequence intervals within the visible window and fill the newest
gaps first. The browser indexes received visual rows in contiguous runs so a
timestamp search can cross a missing interval without reading an absent row.
A new measurement, source, frozen view or configuration replaces the baseline.

Within one baseline, `webDisplay/receiveView.js` preserves each unchanged
history view across new readings. Spectrogram views depend on every contributing
track for a key. Waveform overlays belong to individual panels. Scalar history
also depends on the retained origin, length, timestamps, markers and scroll
bounds. A repair can change a row without changing the length. Copying touched
row chunks keeps previously published views intact while React finishes drawing
them. A new baseline clears all three caches.

Only the running Web Live receiver marks immutable Spectrogram levels for
reuse. The Web Display entry supplies one [raster budget](../src/webDisplay/spectrogramRaster.js)
per document. Desktop, File, Snapshot and unmarked sources keep the existing
painter. Each panel owns its pixels. Every new view resolves each span or
dense sample by the same timestamps as a direct repaint, including gaps,
repaired rows and the original strip grid. A projection, palette, floor,
orientation or source change invalidates reuse.

For up to four times the backing width in rows and 1 MiB of steps per
generation, the renderer retains two weak generations of vertical color
steps. Pause new allocations for one batch if fewer than one third of the
previous batch's lookups reused a row. Weak markers allow recovery.
Larger overlapping windows map immutable arrays to their previous columns
and retain evicted columns as one-byte color steps. Alpha holds that same
step. A sample of up to twelve rows can veto reuse. A sample match never
establishes pixel identity. On resize, seed a fresh plan even if releasing
the old image also dropped its history references.

The optional typed storage allowance is 4 MiB per page and up to 2 MiB
per panel, excluding the existing image, canvas and object metadata.
Reserve small caches first. Divide the remainder among admitted large
views in descending backing area. A panel without space draws directly.
Release on unmount, disable, empty input or projection change.

The guest build compiles [pixel operations](../scripts/spectrogram-kernel.mjs)
with the development-only WABT package and embeds the bytes in the guest JS.
The first eligible large view compiles the module once per page. Each
admitted panel uses fixed memory shared with its own ImageData. Save
evicted steps before moving pixels, order moves to preserve donors and
use a row copy for mixed directions. For large misses (at least
65,536 pixels), the guest can also paint the newly exposed spans from
the original levels. Pack the shared projection and one column of levels
only if they fit within the same allowance. Match the JS painter's f64
interpolation, peak selection, tilt, floor and palette rounding. Smaller
repairs and views without scratch space use the direct loop.

On enlargement, a guest can split large batches of missing spans across
MessageChannel tasks. Check elapsed time every eight columns, yielding
around 8 ms. Allow up to 16 ms on the first task when more than half
the work is already done. These are scheduling targets, not time limits
on individual spans, memory operations or canvas upload. Only the first
two passes of a growing plan may yield. This covers the empty image and
a second batch of misses when the Live grid moves, without indefinitely
postponing submission under continuous input.

Keep the previous canvas until a complete replacement is ready. While a
job owns the working bitmap, suppress hover reads from that bitmap and
retain only the latest panel request. The next panel frame checks source,
projection and view again. If Live advanced, use completed columns as
donors and resolve the latest timestamps before submission. A resize,
mode switch, settings change, disable or unmount retires obsolete work.
No extra image or history queue is allocated for deferred rendering.

A fault disables Wasm for the page. A failed span requires a direct
repaint of the entire affected range. For the row remapping pass,
the kernel marks each row after saving its spills and before modifying it.
On a valid marker the painter regenerates that row from its owners and
finishes the remaining rows in JS. Without a trusted marker it redraws
the entire affected range before submission. No new network request,
CSP permission, history format or host computation is required.

Each binary message contains a complete UTF-8 document. Decode it with a
fresh decoder so a long session cannot exhaust WebKit's cumulative input
limit and carry the failed decoder across reconnects.

Each socket queues at most two messages behind the active write. A publication
normally returns the connected viewer IDs. If any queue is full, it returns
`{ clients, deferred }` with the connected IDs and the subset that declined
this packet. The publisher advances only the accepted cursors. It retries
deferred viewers separately after 32, 64 and then at most 100 ms, even if the
input goes quiet. It uses the latest input and the last accepted history and
section state. Evicting a queued delta would invalidate its successors. A source
change also invalidates waiting cursors. A failed socket write or a packet over
the size limit still ends that connection.

Reconnect checks the listener session
to avoid following another Workbench on the same port. This identifier is for continuity
only. Turning on Web Display in Settings binds one private IPv4 address. The link contains a
fresh invitation in its fragment. The browser sends it during the WebSocket upgrade and
the host checks the invitation, Host and Origin before adding a viewer. Only the protocol
name is echoed. No viewer operation is routed to a Workbench command. Stopping drops the
listener, all clients and the invitation. HTTP and WebSocket traffic is unencrypted. The
dev diagnostic port is loopback-only and has no invitation requirement.

All desktop identities run `npm run build`. Vite clears `dist/` for the
desktop first, then the separate browser build writes `dist/web-display/`.
After invitation and origin checks, a full audience receives a WebSocket Close
with code 4005 before admission. It receives no session or readings. On a deliberate
stop the writer sends 4004 when possible. Only confirmed termination ends retry.
The guest retires a silent socket after 12 seconds without a usable view and
clears the display without waiting for the close handshake. Fragment changes
start a new invitation and discard local choices.
Opening Settings reads the current status without starting a listener.
Stable and Preview compile without the diagnostic startup listener and
the native page report parser. In the dev app, the loopback test listener
requests statistics. The invited listener requests them only with
`PLVS_WEB_DISPLAY_STATS=1` at host startup. Only an accepted socket with
`pageStats: true` in its hello starts a sampler. Visibility changes discard
partial intervals. A rejoin starts a fresh interval after the new hello.
A pending socket send skips a report.

Each five-second foreground report contains numeric counts and timings.
The reader accepts at most one report per connection every four seconds,
limits size and fields, and logs a connection ordinal scoped to this
listener. The host's queue and deferral totals are cumulative for that
socket. Browser counters cover the reported window. Browser data is advisory
and never affects scheduling or the Workbench. Arrival gaps measure time
between message callbacks, including event loop delays. Processing covers
decoding and view assembly. The browser counts animation callbacks and
callbacks following at least one committed React view separately. Neither
confirms physical presentation. A gap crossing windows is counted on the
next event. Interpret gaps in the context of Live, silence or Snapshot.

For each admitted socket the desktop log records one `Web Display disconnect` line.
The first removal owns the reason so later shutdown errors cannot mask it.
The writer reports socket lifetime, deferred update count, completed binary writes
and longest binary write in milliseconds, including an interrupted attempt. These are host
observations and cannot establish delivery or paint time. The browser may signal
inactivity (4001), an update failure (4002) or pagehide (4003) in a WebSocket
Close frame. Treat these signals as advisory. The disconnect record excludes
close text, invitations, addresses, viewer IDs and measurement data.

Only Loudness, Waveform and
Spectrogram subscribe to history at the panel scope to resolve a time viewport shared by the
chart and its settings. Other panels read shared history directly when needed. The scope stays
mounted across tab changes to preserve header focus. An instance-specific history takes
precedence over both the timeline and shared history.

Agent Control
is mounted as `AgentControlBridge` (`src/agentControl/`), which reads every area from its owner
and takes nothing from `AppContent`.

The bridge hook it calls, `useAgentControlBridge`, only wires three parts together. The core in
`bridge/` knows no particular command: it owns the serialized request queue and its timeouts, the
public revision and the rule that one command advances it once, long waits, and settlement — a
mutation is settled when React has rendered the committed state, not when the business function
returns. The domain table (`bridge/domains.js`) lists each observed area of app state; one loop
runs every entry after each commit to advance the revision and resolve settlements, and the
settlement slots are created from the same table. The method table (`handlers/`) maps each wire
method to a handler, which receives the state React had rendered when the request started and a
getter for the state rendered since.

### Panel settings and the control table

`src/lib/panelControls.js` holds one row per persisted panel control: its default, the rule that
repairs a stored value, and — for a control that has a settings row — a `ui` face with the tab,
label, widget, order, `aria-label`, tooltip, visibility rule and commit rule. A control shown on
several tabs carries one face per tab. Both settings surfaces draw from these rows with one
renderer (`ControlRows` in `src/components/panel-settings/PanelControlRows.jsx`):

- **A panel's settings popover** draws every row of the panel's tab.
- **The Dock editor** draws the same rows filtered to the controls a Dock module stores
  (`DOCK_MODULE_CONTROL_KEYS` in `src/dock/dockModuleControls.js`), merged with the few rows only
  the strip has, which are declared beside that list in the same row shape.

Adding a control to the table is what puts it on screen; adding its key to the Dock's list is what
puts it in the Dock. Do not restate a label, a bound, a step or a commit-on-release flag in a
settings component.

The renderer reports only the keys a change touches. Each surface merges that patch into its own
record and repairs it by its own rule, because the records differ: a panel's holds every control,
a Dock module's holds a subset plus keys the table does not know.

A row the table cannot draw is a **slot** (`widget: "custom"` or `"customRow"`): the table owns
that the row exists and where it sits, and the surface supplies the control. Slots are for content
the table cannot know — channel choices that come from the device, the layers the active Loudness
Profile offers, the sortable metrics list — not a to-do list.

Agent Control does not read the `ui` faces. Its schema and mapping work from the normalized control
record, so a settings row can move or be relabelled without touching the Agent Control contract.

---

## 3. Directory layout

This lists only **what each top-level directory is responsible for**, not files. File-level content
changes too quickly and goes stale as soon as it is written down — look at the directory when you
need it. When adding a top-level directory, add a row in the same commit.

**Frontend `src/`**

| Directory       | Responsibility                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `ipc/`          | ★ The only boundary between the frontend and the Rust audio engine: `invoke`, Channel and Event all go through here  |
| `components/`   | UI components; `panels/` holds the meter panels, `ui/` the shadcn/ui primitives                                      |
| `workspace/`    | Split-tree workspace layout, panel registration and data providers; logic-only code imports only `moduleCatalog.js`  |
| `dock/`         | Dock mode: the meter strip and accessory WebViews (header / editor)                                                  |
| `hooks/`        | React hooks and shared contexts                                                                                      |
| `runtime/`      | Ownership and derived state of the metering runtime (live measurement owner, runtime context)                        |
| `analysis/`     | Analysis requests derived from panel configuration                                                                   |
| `lib/`          | Engine integration and history storage (FrameIntake, history slabs, etc.)                                            |
| `math/`         | Pure functions: history paths, formatting, spectrum and channel-layout calculations                                  |
| `theme/`        | Theme documents, explicit format/semantics migration, typed Role Registry and recipes, compiler, runtime publication |
| `preferences/`  | Non-colour interface tuning (layout, fonts, radii, interface size) and applying it to the document                   |
| `config/`       | Static configuration shared with the Rust DSP, such as scale definitions                                             |
| `settings/`     | Setting defaults and option lists; the settings owner (`SettingsContext.jsx`)                                        |
| `persistence/`  | Domain-split persistence; choose the domain in `index.js` before adding data                                         |
| `transfer/`     | Import and export (packs) of themes, loudness profiles and preset libraries                                          |
| `agentControl/` | Frontend command implementations, schemas and snapshots for Agent Control                                            |
| `data/`         | Static data (shortcut definitions)                                                                                   |
| `dev/`          | Development-only performance and profiling tools                                                                     |
| `generated/`    | Generated by `npm run theme:generate`; never edited by hand                                                          |

**Backend `src-tauri/`**

| Location                            | Responsibility                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| `src/audio/`                        | Capture layer: cpal, platform backends, macOS tap, device enumeration and identity   |
| `src/dsp/`                          | Peak, loudness, spectrum, vectorscope, VAD, channel layouts and weights              |
| `src/engine/`                       | Orchestration: PCM → metering frames → Channel / Event push                          |
| `src/file_analysis/`                | File mode: ffmpeg probing and decoding, session history                              |
| `src/ipc/`                          | Tauri commands, events and binary frame encoding                                     |
| `src/agent_control/`                | Agent Control broker, discovery, framing protocol and enablement                     |
| `src/visual_capture/`               | Screenshots and recording (per-platform implementations)                             |
| `src/cli_*.rs`, `doctor.rs`         | `plvs-cli` subcommands and installation diagnosis                                    |
| `src/dock*.rs`, `appbar.rs`         | Dock windows and the Windows appbar screen-space reservation                         |
| Other `src/*.rs`                    | Single-purpose modules: app entry and state, windows, sidecar, crash reporting, etc. |
| `plvs-cli/`                         | Standalone lightweight CLI forwarder package                                         |
| `native/macos/`                     | Objective-C bridge for the Core Audio process tap                                    |
| `capabilities/`, `tauri*.conf.json` | Tauri permission declarations and bundle configuration                               |

---

## 4. Audio pipeline

### Capture layer (`src-tauri/src/audio/`)

- **Windows**: `cpal_backend.rs` opens WASAPI Loopback through `cpal` — no virtual sound card, it reads the system output PCM directly; physical inputs also go through cpal. Application sources use `ActivateAudioInterfaceAsync` in `windows_process_loopback.rs`; a stable application ID derived from the executable path is resolved to the current PID on every start. Because that interface does not report a mix format, PLVS explicitly requests float32. Standalone Application sources and Windows Mix members use the default playback device's monitored channel count to choose mono, stereo, 5.1, or 7.1, with stereo as fallback. Standalone capture uses the default output's sample rate. Mix members use 48 kHz for the shared timeline and route the captured channels independently of the Mix Format. A narrower playback path may already have combined channels by the time they reach the process loopback. A Mix with Apple Music captures the renderer in the same package and Windows session because the renderer runs outside the window process tree. This path requires Windows build 20348+ and cannot capture ASIO or WASAPI exclusive-mode output that bypasses the system mixer.
- **macOS**: system audio goes through `macos/` (Core Audio process tap, macOS 14.2+); physical inputs go through cpal. Global system output uses a device-specific tap that excludes an empty process list. When a global tap starts against a completely idle output device, PLVS briefly opens a zero-filled stream on that same device until the first tap callback arrives; this clocks the aggregate without making the running session hold an unnecessary render stream. Application sources keep the running ordinary GUI hosts among the Core Audio process objects, derive a stable application ID from the host bundle, merge helper processes under the same host and capture them with `CATapDescription initWithProcesses`. Pausing does not remove a source, because the HAL may temporarily empty the output device list and a process tap may legitimately stop calling back. Standalone and Mix application taps resolve the output-scoped Core Audio process device lists. A shared, single-stream render target with a reliable speaker layout is captured in its native format. Both paths use the same physical-to-role projection, validate the tap width, and use the tap's actual sample rate. Standard two-track L/R and ambiguous targets use the unbound stereo process tap, which follows restarting stereo render clients. A multi-output (stacked aggregate) device is captured through its first active member: Core Audio folds that member's channels into the device's stereo stream and reads 20·log10(channels / 2) dB low, while a tap of the member reads the real level. Inventory, preview and capture resolve the target through `capture_target`, and the member's key enters the mapping fingerprint. An ordinary aggregate device exposes one stream per member; the tap captures only stream 0, so capture refuses it with a specific message. Platform dispatch lives in `platform_backend.rs`.
- **Capture health**: Live workers publish typed failures with the originating stream ID and
  whether PCM had arrived. The frontend ignores events for earlier streams. A replacement keeps
  the previous measurement until its first frame. A recovery for an explicit device must match
  the original native endpoint fingerprint. This fingerprint is separate from the persisted
  selector. Automatic resolves the current system default on each restart.
- **Recovery**: a reported invalidation or interrupted Linux audio service allows up to three
  attempts with short delays. A monitored Windows recording input with a five-second callback
  timeout and no backend error during that gap gets one attempt while the original input exists.
  macOS global output taps have a separate 30 s startup allowance and then monitor callback
  activity. macOS application taps and Windows output loopback without a silence stream can go
  idle without callbacks. A missing explicit device, invalid speaker mapping, denied access,
  unsupported format or exclusive Windows output use stops Live when recovery cannot proceed.
- **System sleep**: Live stops when the system sleeps; the user selects Start after waking, which
  continues the measurement like any Stop. `audio/system_power.rs` follows macOS will-sleep and
  did-wake, Windows `PowerRegisterSuspendResumeNotification`, and on Linux a watcher that sees a
  suspend as `CLOCK_BOOTTIME` drifting from `CLOCK_MONOTONIC`. Each transition emits
  `system-power-changed`; the WebView stops Live through its ordinary Stop and Status reports
  **Stopped for System Sleep**. From the transition until that Stop, the capture session neither
  reports a stall or stream error nor measures audio.
- **Application and Mix recovery**: when an active application disappears, Live keeps its
  selection and waits for the same application ID. Stop or a Source change cancels waiting.
  A Mix continues with available members, and flags intervals when a member was missing. Audio
  dropped before analysis is surfaced as Audio Dropped until Clear or a new session.

Device enumeration, identity and the frontend DTO have separate owners. Keep stable ID hashing
and legacy ID resolution in the cpal-free `device_id.rs` so that identity compatibility can be
tested without a host or audio hardware. The enumeration adapter alone inspects native devices;
the DTO carries the resulting identity and display data across the IPC boundary.

### DSP layer (`src-tauri/src/dsp/`)

| Module               | Computes                                                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `peak.rs`            | Sample peak + True Peak (4× oversampling)                                                                                              |
| `loudness.rs`        | K-weighting → gate → M / S / I / LRA (ITU-R BS.1770 / EBU R128); True Peak Max covers every channel                                    |
| `sliding_window.rs`  | Momentary / Short-term maxima over every window position (per frame), shared by both loudness meters                                   |
| `channel_layouts.rs` | Embeds `shared/channel-layouts.json` and provides layout order, roles and BS.1770-5 weights; shared by live, File and CLI              |
| `channel_weights.rs` | Hot-path auto-detection by channel count for up to 8 channels; unknown layouts fall back to Ch1/Ch2 without allocating in the callback |
| `spectrum.rs`        | Three FFT sizes blended around 200 Hz and 2 kHz. Power per Hz keeps broadband noise continuous across resolutions.                     |
| `vectorscope.rs`     | L/R → XY + correlation coefficient                                                                                                     |

Spectrum uses a fixed display offset calibrated near 0 dB for a full-scale 1 kHz sine at 48 kHz.
Tone peaks depend on FFT bin width. The frontend applies Tilt to Live and Snapshot curves, so
the display, hover and Max Hold report dB on that scale. See `spectrum_bank.rs` for the reference.

Spectrum, Spectrogram and Stereo Map share FFT centers. The three base lengths
(16384, 4096 and 1024) and their hops scale by two from 64 kHz and four from 128 kHz.
This trades faster high-rate transients for consistent observation times within each rate family.
Waveform frequency color and Spatial Scope reuse the scaled middle transform. Retain native
centers across the crossover blends, filling gaps wider than 1/56 octave. Read the actual
coordinates from frame metadata. Equal row lengths do not imply equal frequencies.
Smoothing integrates linear powers and complex cross-power with identical log-frequency
weights before ratios. A fixed point count would favor densely sampled ranges.

The Spectrogram frequency projection takes the strongest tilted center assigned to each row.
Empty rows interpolate dB along log frequency. This preserves sampled peaks without a prominence
threshold and bounds changes by the input change at fixed geometry. Heatmap Hover uses that
center's raw level, with the same interpolation for empty rows.

Dialogue analysis is a sidechain on the same 100 ms K-weighted programme-energy timeline used by
Live and File loudness. `speech.rs` owns detector-specific framing and resampling;
`dialogue.rs` owns the detector-independent metric definitions. Dialogue Loudness applies only the
−70 LUFS absolute gate to dialogue-selected programme energy. Dialogue Coverage counts selected
valid duration without a loudness gate. Dialogue Range forms masked three-second observations at a
one-second hop and computes a duration-weighted P95−P10 without the EBU LRA relative gate.
The detector never replaces programme audio in the loudness path.

Live uses fixed 0.001 LU bins and prefix sums for whole-session Integrated, LRA and Dialogue
Range. Two bounded pools retain finer information around the moving programme gates. A simple
histogram alone can move a percentile across a large gap when the gate splits a dense bin.
Reclaiming detail preserves counts, energy sums and extrema. Stop/Start carries the statistics
across a gap and restarts the input windows. A compatible resume keeps the
last published loudness block for display until a new 100 ms block completes.
It never pushes that block back into the meter or appends it to history.
History Length controls replay only.
File and offline analysis retain the exact order trees.

Live reports the midpoint of the possible interval. A radius above 0.01 LU that can change
the displayed tenth marks the reading as approximate. Above 0.05 LU the reading is unavailable.
The frame and history `precisionLimited` mask identifies Integrated (1), LRA (2) and Dialogue
Range (4). Derived values follow Integrated. Profile comparisons use the displayed number.

M and S are reported on the 100 ms block grid, and LRA takes S at that rate, as EBU Tech 3342
specifies; the Integrated gate uses 400 ms blocks at a 100 ms step and discards an incomplete block,
as BS.1770 specifies, so there is no Integrated before 400 ms of input. Momentary Max and Short-term
Max are sample-accurate instead: EBU Tech 3341 defines M and S as sliding windows, and a maximum
read only at the 100 ms readings misses a burst between them by up to ~0.5 dB (Tech 3341 cases 13
and 14). A file's final partial block counts toward these maxima and True Peak Max on both the GUI
and CLI paths. Every M and S window keeps its full length, counting the time before the meter
started as silence (as libebur128 does), so short inputs still read true 0.4 s and 3 s values; LRA
takes only complete 3 s windows. `dsp/ebu_conformance.rs` runs every synthesizable Tech 3341 / 3342
case through both meters; `npm run verify:loudness-reference` compares them with FFmpeg's `ebur128`.

`loudness.rs` splits every incoming PCM packet at exact sample-counted 100 ms boundaries before
feeding either side of that path. The detector resampler consumes the same complete source-rate
block, so callback cadence, decoder read size, partial packets, and resampler batching cannot move
evidence into an adjacent loudness block. A coherent reset discards both sides' partial block.

System output monitoring extracts the configured speaker channels before PCM enters any analysis or
measured-source subscription. Windows maps the endpoint's configured speaker property onto its WASAPI mix-format speaker mask;
an exact two-channel L/R mix is also a complete scope when the configured mask contains L/R,
even if it retains additional surround positions. This exception never selects a pair from a wider
stream or infers roles from channel count. Capture startup logs the endpoint, requested and mix
channel counts, both masks and the resolved mapping outside the realtime callback.
macOS expands the captured single-stream device's preferred speaker layout; Linux matches the
sink's channel map to its monitor source and requests the source's explicit PulseAudio channel map.
Recognised layouts are gathered into the shared table's standard order, without downmixing. Device
inventory and Automatic preview report the monitored count; a private mapping fingerprint participates
in the existing two-second device watch and capture-format restart signature. Same-count routing
changes therefore start a fresh session instead of mixing accumulation across scopes.

The plan is resolved once per capture session on an ordinary worker. Realtime callbacks remain
unchanged and enqueue native PCM. The consumer projects it before metering and recording; Linux's
recorder publisher and meter consumer use the same plan on each complete 20 ms read.
The capture summary harness projects the same way before measurement and evidence recording. Inputs and file decoding
retain their own topology. An unavailable or invalid system speaker mapping refuses capture; an
unsupported role inside a valid scope remains unknown and retains the channels 1/2 loudness fallback.
Manual roles apply within the monitored scope. Native roles stay out of persisted manual selections
and travel with frames/history. See
[ADR 0053](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0053-system-output-monitoring-follows-configured-speakers.md) and its Windows stereo
scope amendment in [ADR 0055](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0055-windows-complete-stereo-mix-is-a-safe-monitoring-scope.md).

On Linux, loss or an incompatible standalone App binding stays unavailable until the frontend
replaces the measurement session; Mix members continue to rebind independently. Same-PID stream
additions or removals retain the measurement only while an original stream remains available and
the process set, roles and physical monitor mapping remain unchanged. Its initial native readiness is Pending, distinct from Unavailable. No unavailable status is
emitted while that first binding is still being established. A failed attempt reports Unavailable
and the frontend rejects queued PCM until the complete session is replaced.
Standalone capture drains partial startup buffers until every App recorder is Ready, then
forwards only subsequent PCM to the native meter. It resolves the selected App monitor
without requiring a usable default output.

Multichannel detection uses the versioned `center-priority-fallback-v1` policy. Each non-LFE
channel has independent detector state, so opposite phase and an LFE-heavy mix cannot cancel or
dilute the detector input. In a layout with a known centre, centre speech is accepted directly;
speech on another channel is accepted only when the strongest other channel carries more than
twice the centre's block energy. A layout without a centre uses the maximum of its independent
non-LFE decisions. Model inference and fusion never run in the realtime capture callback. Reports
preserve the policy identity next to the engine identity.

One detector per channel makes detection the most expensive part of the meter pipeline, growing
with the channel count. In Live capture it therefore runs on its own thread
(`dsp/dialogue_worker.rs`): the meter thread hands it each complete 100 ms block and folds results
back in as they finish, so detection cannot delay metering or the measured PCM that recordings take
from the meter thread. The worker settles the same blocks in the same order with the same code as
the inline path, so values are identical and only arrive a block or two later. If it falls three
seconds behind, dialogue stops with `detectorOverloaded` until the next coherent reset rather than
skipping blocks. File and CLI analysis run detection inline, where there is no deadline.

For more than four detectors, `MultichannelSpeechDetector` can reuse a private Rayon pool across
blocks. The pool targets two channels per worker, capped at four workers and half the available
logical processors. A single worker or a failed pool creation uses serial execution. Each channel
owns its resampling buffers and single-threaded ONNX session. All lanes finish before fusion in
channel order. This avoids creating threads per block and keeps unrelated parallel jobs out of the
pool. Run the ignored `live_block_cost` test in an optimized build for a synthetic comparison.
It times detection and metering separately, without the device, IPC or real-time pacing.

The dedicated Live meter consumer requests low relative priority in the Windows MMCSS Audio
task, user-initiated QoS on macOS, or nice -1 on Linux when permitted from the default nice
level. On Linux the dialogue worker restores the original nice value before starting its own
workers if it inherited a boost from PLVS. A rejected request leaves capture running. The meter
thread also handles visual analysis and queues display frames, so it does not request hard real-time priority. The device callback never performs registration.

Each Workbench owns a native Live session and one source slot shared with File analysis.
A single-use native reservation identifies a capture stream before the device opens. Stop,
frame acknowledgements and meter resets target that stream. A File stop targets its own run.
The source coordinator serializes replacement and joins the old worker outside the source lock.
A File job takes its own validated settings before replacing the source.

A quick return from File waits for Live Stop and the final history read before
deciding whether to continue the paused measurement. The native Workbench records
a deferred Live reset before File-mode settings are committed. Returning to Live
or reloading clears the paused history and carry together before reuse.
Recovered history uses the pair recorded on each row, since a later display
frame may already have switched channels.

On WebView reload, Desktop registers a fresh reader for the inspected Live stream.
It keeps the Workbench measurement, DSP, history and reset numbering, including
the last failed request ID. The new queue starts at zero. Late acknowledgements
and cleanup from the old registration cannot advance or retire the replacement.
Early messages wait for the attach reply. Pre-reset frames and loss warnings
return credit without restoring stale data. If inspection succeeds but reattachment fails, Desktop
retires only the identified stream. User cancellation during discovery or channel
replacement preserves its identity for continuation after Stop or a File visit.
Keep this identity until capture commits and reconcile the final loss count even
when discovery was cancelled. Stop checks application eligibility after the native
worker and delivery thread have joined. A resumed measurement or a frame produced by the meter
permits continuation even if no display has received a frame.
If native topology validation rejects that continuation, the first message resets
local history, selection and time before any new samples. Paused Live carry remains available even when
the source slot holds a finished File worker. The next publication repeats the frequency grid. A relative seek
resolves against the edge of the accepted native cut. Rebuilt labels use matching
local timestamps or the archived meter pair and roles. Each history follower has
one outstanding wakeup, rearmed by its next acknowledged range read.

A reloaded document adopts the active native retention policy and reads the
Workbench’s current role overrides and dialogue settings before mounting settings
synchronization. Native inspection returns these rules directly from the leased
Workspace so a shared Library read failure cannot restore obsolete launch settings.
Neither an unknown channel count nor a File layout replaces the
last known Live roles, including a Stop before the first delivered frame. A stopped reader repopulates its Live indexes from
retained pages independently of any frozen selection. Clear or the first resumed
frame invalidates an outstanding page.
The main document retries inspection while a source transition holds the guard.
A reloaded view adopts the running device before preference hydration and checks the
format before replacing the channel. It restores the clock from the first native
frame and adopts the native channel selection before its first topology frame.
A failed Stop path discards the retired worker’s carry under the transition guard.
Stopped continuation requires the original device and format. Loss notifications coalesce
when their credit is exhausted. Each measurement boundary carries the cumulative dropped
chunk count, including the final Stop reply, so a stalled or reloaded reader can recover
the warning without counting a notification twice. Clear retires that count.

A compatible restart reuses the Live carry and measurement ID. Clear changes the measurement
ID. Peak resets advance the reset version while preserving that ID. The meter worker commits
the boundary even without new PCM. The command response and subsequent frames report how many
ordered frames and loss messages preceded the change. Desktop applies the result once at that
position. If a response fails in transit, Desktop inspects the last boundary without repeating
the reset. Each stream remembers the last reset outcome and rejects older or conflicting IDs.

The meter offers each observation to history before publishing one immutable frame to the
display queues. Each reader has independent sequence numbers and a transport worker. The
worker encodes FrameWire and sends on its ordered Tauri channel. A stalled reader
can hold at most 120 frames and 64 MiB of frame reservations, including messages already
sent but awaiting acknowledgement. An individual reservation is limited to half the budget.
At half capacity the encoder requests immediate acknowledgement so the normal six-frame
heartbeat cannot strand credit. The bridge accounts for PCM loss markers separately with
120 reserved slots. Diagnostics still count every lost chunk when marker credit is exhausted.

A Live frame carries the history observation sequence when recording is enabled. That sequence
advances even on a rejected history write. Each reader's delivery sequence advances only
for admitted frames. A skipped display frame may still have an archived observation.
A reader joining midstream gets the cached frequency grid and its own reset message count.
The Workbench owns capture lifetime. A failed send retires just that registration.
The meter continues recording and accumulating with the last accepted Desktop demand even when no display is receiving frames.

On a sequence gap, the desktop requests the missing interval from that archive generation.
The writer indexes Spectrum by observation sequence alongside time to disambiguate ties.
Recovery pages join only requested keys to the timeline. The review indexes buffer up to
12 incoming frames during a read. Changing a positive retention limit updates
queued rows in place. A compatible Start keeps any outstanding repair. The Live meter, acknowledgement loop and peak followers
continue independently. If the published cut has not advanced yet, the reader retries
with up to 248 ms of total backoff. Clear, a new generation or a full queue invalidates
the pending repair. A delayed page cannot cross Clear. If the buffer fills, the reader
resumes from the delivered data and leaves a gap. A new observation after a stall is needed
to detect a gap on this path.

The consumer reports pending losses every 480 delivered chunks, after one second with pending
losses, before a full measurement reset, or at shutdown, whichever comes first. Loss notifications
share the ordered frame channel and identify their committed measurement boundary.
A full reset excludes queued PCM delivered before the boundary from the new meter readings
while preserving continuous PCM delivery to recording subscribers. A zero sample count means no processing times
were available in that interval. Reports include the sampled queue high-water mark,
maximum delivery age and meter processing p95, p99 and maximum in microseconds. Pool exhaustion,
oversize input and rejected enqueue counters are lifetime totals for the buffer pool. Other backend
losses may contribute to the interval count. The consumer gathers timings and sorts only on loss.
Dialogue logs prolonged waits and slow blocks once per episode, and distinguishes a full queue
from a disconnected worker on failure. These diagnostics contain no PCM.

Dialogue collection is enabled independently of panel visibility. A detector or method change
uses the normal coherent Live Clear path so Programme Loudness and dialogue-derived metrics keep a
common session scope. File analysis snapshots its dialogue settings at start. Reports carry a
dialogue metric algorithm version; changing a meaning requires a new version rather than silently
reinterpreting an old field. Detector initialization and runtime failures travel as stable error
codes beside the frame and whole-file summary. The frontend emits one persistent notice per
failure episode, keeps programme measurements running, and records the code in File and CLI
reports; it never falls back to another detector silently.

#### Live reader registration

Desktop and other displays use the same native registrations in
`engine/live_session/readers.rs`. Desktop passes `desktopStreamId` for a reserved
stream before `audio_start` or for an active stream during reload. That role binds
diagnostics and guarded reset receipts to one channel. The Desktop demand slot
belongs to the Workbench and survives transport loss. Other readers can stay
attached across capture opens. After a verified Hello, `hardwareDisplay/connection/useHardwareReader.js`
attaches the selected USB view. The global Hardware Display preference remembers
Workbench and view by serial number. Existing settings follow Desktop. An independent
choice stores a normalized projection so deleting its Library entry leaves the layout
available. The Workbench retains compatible Hold state in memory across USB reconnects.
Settings and Dock send choices through the host's Library guards. The React subscription in `runtime/useDisplayReader.js`
handles late attachment, replacement and configuration changes. `liveDisplayView` resolves
the current history and shared cursor for USB and React consumers. A pending Snapshot
has no Live fallback. The shared Snapshot position carries the History Length
at selection. Readers use it to bound each panel's chosen time window. A
rebuilt index can be smaller than the Live index for the same recording,
so its storage capacity cannot determine the visible duration.
When a reader attaches after Stop, the same Workbench
history generation can supply the last meter frame and elapsed time before
archive replay finishes. The shared view uses the Workbench's Loudness rows
and drawing index together while they cover at least as many rows and end
no earlier than the reader's history. This prevents an older partial replay
from scrolling a stopped chart or temporarily reducing multichannel meters
to stereo. A connected reader keeps its own Loudness history across Stop
and compatible resume. Replacing that history would make USB invalidate
the panel data for an unchanged measurement. During a compatible resume,
Desktop and the other Live readers share a drawing fallback. Each matching
Spectrum and Stereo Map curve stays visible until its
first new result, for at most the first second of stream timestamps. Only
incoming measurements feed history and Hold trackers. Snapshot never uses
this fallback. The reader retains its own archive, other indexes and instrument
state. File selection and guarded Header actions stay with Hardware Display.

- Install the frame handler before `attach_live_reader`. Omit `requests` to follow
  Desktop or supply a complete set. Bind the returned `readerId` to that channel.
  Attach and `inspect_live_reader` return the current input format, frequency grid,
  configuration version, ordered boundary, history progress and shared Snapshot.
  A stopped reader can attach before a stream exists. While `historyPending` is
  true, a Linux App replacement is waiting for its first measurement. Defer
  archive and Snapshot restoration until publication wakes the reader. Use
  `samplePeakAfter` and `truePeakAfter` as exclusive history sequence cutoffs
  when restoring maxima from a stopped meter tick.
- A `readerStateChanged` notification asks the reader to inspect again. Inspection
  rearms this coalesced notification. This covers Stop and resets without subsequent
  audio. Continue to observe the shared Snapshot event. Reconcile early messages
  against the returned stream and reset identities.
- `configure_live_reader` replaces demand against `expectedVersion` and
  `expectedStreamId` (null when stopped). FrameWire includes the `readerVersion`
  accepted for that batch. Keep the original projection on already queued frames.
- `ack_live_reader` takes the reader, stream and consumed sequence. Loss markers use
  separate credit. Each stream starts fresh delivery counters. The registration
  keeps outstanding bytes and slots charged across restarts. Acknowledge retired
  messages and the last partial batch with their original stream ID. The same reset has a
  reader-local `afterMessages` barrier because readers can skip different frames.
- Pass `readerId` to history subscriptions, range, gap and chart reads. A registered
  reader has an independent wakeup and up to four concurrent reads. Detach discards
  pending results even if a disk read must finish. Desktop scopes Live gap repair
  to the registration. If Stop interrupts a page, retry that interval through
  the stopped reader before appending newer observations. The stopped tail and window-owned Snapshot queries retain
  their window lifetime so they remain available after the stream closes.
- Call `detach_live_reader` on disconnect. Failed sends, page replacement and window
  destruction also retire the affected registrations. Demand disappears even on a
  quiet source. A frozen cursor belongs to the Workbench and survives reader loss.
  Attachment confers no transport control. Guarded actions still use the Workbench
  frontend. Independent queues do not isolate JavaScript work in a shared WebView.

#### Frontend reader contract

`openLiveReader` in `src/runtime/liveReader.js` accepts an attachment function,
resolved Workbench settings, a publication callback and optional scheduling,
clock and cancellation adapters. `attachLiveReader` in `src/ipc/liveReader.js`
binds one native channel and scopes all reads and acknowledgements to its registration.
Desktop and these readers use `src/ipc/liveChannel.js` and
`src/lib/liveDelivery.js` for registration, early messages, state changes and
credit. Desktop retains its existing intake across Stop, uses the same Live
reducer and Snapshot helpers and applies ordered resets through its guarded
controller. Source commands carry no frame channel. Neither painting nor
asynchronous history reads hold delivery credit.

- Supply the workspace, history retention in seconds, optional Dock panels and state,
  channel overrides and resolved Profile document (null for Off). A Follow Desktop
  reader receives the current desktop settings and passes null demand. Other readers
  submit canonical requests resolved against the input format. Only a demand change
  requires a native configuration revision. Await `configure` before the next edit.
- Each attachment owns a `FrameIntake`, band grid and Snapshot caches. Local Follow
  Desktop readers receive the Workbench's `desktopInstruments` handle and expose it
  as `view.instruments`. They release their local panel subscriptions. Readers with
  independent settings keep their own trackers even for the same panel IDs and keys.
  The scheduler coalesces paints. The measurement time comes from the frame and
  session offset. Peak-only resets carry separate last-reset versions so a coalesced
  wakeup can clear either or both maxima even in silence. A measurement reset retires
  pending pages and the old cursor before the writer finishes clearing its archive.
- `read()` exposes the current view. During Snapshot loading the selected position
  stays visible and display audio is unavailable. Live continues ingesting behind it.
  Desktop and followers each freeze their own complete index at the exact native
  observation sequence. The cursor can arrive before the last Live frame. Allow
  up to 100 ms for delivery and freeze synchronously on append, before a later
  row in the same batch can change the index. If delivery stalls with a complete
  prefix, use the pinned sequence to request just the missing tail. No later
  Live frame is needed to expose the gap. Append recovered rows only to the
  review index and ignore overlap with Live or Stop delivery. Use the reader's
  pair selection for observations after attachment while the Snapshot waits,
  including when Stop supplies the missing row first. Rows already stored at
  attachment keep their recorded labels throughout a multi-page replay.
  During catch-up each reader binds local channel labels and changes to pending meter
  sequences, bounded by scalar retention. Archive replay and queued delivery consume
  the same entry even if another registration overlaps the pending interval.
  A pending Snapshot retains the selected frequency label through its final
  sequence. Meter ticks queued before selection keep their own changes. The
  first eligible tick claims the selected marker by identity, whether it arrives
  from Live or the archive. Later changes remain pending for Live. Cancellation
  leaves the queued change with Live.
  Before waiting, copy the queued channel bindings by observation sequence.
  Both repair paths apply the pending frequency selection after the last
  previously queued meter tick. A missing tick before it still uses the
  attached display's vectorscope pair if it falls after the already indexed
  or pre-attachment prefix. Independent reconstruction consumes its own copy of the pending marker
  across archive pages. A measurement reset invalidates outstanding reads.
  A delayed Live tick still updates Polar Level
  with its own samples, excluding future rows already in the index. Both paths
  require the last stored sequence, since writer progress can include losses.
  A gap in the archive, trimmed prefix, competing Live repair or already advanced index
  still requires an independent reconstruction. Both paths keep the whole
  prefix for Playback Max and Hold and reuse it on seek.
  `src/lib/snapshotView.js` supplies the same meter, Playback Max and keyed
  visual lookups as the desktop hook. Missing observations stay missing.
- A stopped attachment can seed the last Live curves once, including behind
  Snapshot. Archived meter rows lack the keyed curves. On Stop and reattachment,
  readers freeze the Workbench's last Live meter readings for the same history
  generation, or use the stopped Live readings directly with History Off.
  A later archive tick can extend the chart and clock without changing Stats.
  Without a shared reading the archive supplies the meter values. A new
  measurement retires the seed. An
  independent reader exposes only matching analysis keys on each stopped view.
- Call `detach()` or abort the supplied signal to release the registration. A follower
  refreshes after the host clears a Hold. Only independent readers can clear their
  local trackers through `clearHold`. Measurement controls, File jobs and
  Preset reconciliation remain with their existing owners.

For an independent view, `src/runtime/displayPreset.js` projects a saved Library
Preset onto a Workspace, panel presentation, Auto-hide Controls and a committed Loudness Profile. A
null view follows Desktop. Deletion clears the association and keeps the current
independent layout. Compare local edits against the previously applied version.
Recheck the latest Library and guards after a blocking editor closes. The host
adapter owns the selection and should commit a candidate only after the reader
accepts it and the choice is still current. Window placement and Dock stay local
to Desktop. `displayReaderInputs.js` uses the accepted layout and resolves stored
channel requests against the selected Snapshot or File without changing Live
demand or starting another File job.

The accepted reader carries the Preset association and Auto-hide Controls.
Follow Desktop uses the Workbench setting. An independent view keeps its last
applied value after deletion. Older detached views default to visible controls.
`runtime/useDisplayLabels.js` resolves the Footer and read-only File Summary
separately from frame delivery. The Profile comes from the accepted view.
The Preset name comes from the Library so a rename needs no analysis change.
The source is the Workbench's audio source, independent of the connection path.

`runtime/displayPresentation.js` derives the clock and permitted actions from
the current mode and cursor. An adapter must supply Live authorization and
recheck each request before calling the existing Workbench actions. File has
no companion actions. The personal presentation stays on the host until the
receiving transport supports it. The existing USB Header still uses its original
fields. Web Display follows Desktop with read-only transport text, the shared
Footer labels and a passive File Summary. It receives no personal command,
receipt, file path or source file. Label updates use the same per-viewer
section cursors as other infrequent changes.

An adapter can keep one `createDisplayHoldMemory()` per independent view and
Workbench across attachment changes. Discard it when the view or Workbench is
retired. The same Preset may serve unrelated views. Detach saves only indefinite
panel peaks and their compatibility metadata. Reconnect checks measurement,
reset boundaries, format and panel subscriptions before the first frame. No
history pages, timers, native registrations or analysis demand stay alive for
a disconnected view. Follow Desktop continues to use host instruments.

Run `node scripts/live-session-replay.mjs` to check the native observer wire and
archive against the frontend intake without starting the app. The in-memory
tests in `src/runtime/liveReader.test.js` exercise independent schedules and
concurrent reader settings. Neither test establishes hidden-window performance.

### Orchestration layer (`src-tauri/src/engine/meter_pipeline.rs`)

PCM frames → parallel DSP → pack `MeteringFrame` → Channel (~60 Hz) to the frontend; slow loudness / state → Event (~2 Hz) broadcast.

`shared/channel-layouts.json` is the single layout table for both sides: Rust embeds it at compile time and the frontend imports it directly; contract tests hold the two sides together. The frontend sends a role list over IPC; Rust derives the weights and the report layout name once when the command arrives, so the audio hot path neither looks up the table nor allocates. The standard order is WAVE / ffmpeg; when a source actually uses SMPTE bed order, the user corrects it in the per-channel role editor instead of choosing a duplicate preset.

#### History cadence

**Core contract: source chunk size may affect CPU batching, but never determines history duration.** Three cadences each have their own job; do not mix them:

| Cadence        | Period           | Source                                                | Frontend contract                                                    |
| -------------- | ---------------- | ----------------------------------------------------- | -------------------------------------------------------------------- |
| main history   | 100 ms (~10 Hz)  | `MeterHistoryEntry`, one row per 100 ms               | `HIST_SAMPLE_SEC = 0.1` (index-grid positioning)                     |
| visual history | 40 ms (~25 Hz)   | `VisualHistEntry` / `VISUAL_EMIT_MS`                  | `VISUAL_HIST_SAMPLE_SEC = 0.04` (spectrogram positions by timestamp) |
| UI frame       | Delivery cadence | `FRAME_EMIT_MS = 16`, UI delivery + backpressure only | Not an analysis cadence; must not define history row counts          |

- **Desktop Live history** belongs to the native measurement session. The meter worker feeds a bounded queue. A single writer stores measurements, waveform extrema and packed Spectrum planes in a private temporary file in the app cache. No file operations run on the audio callback. Stop and Start resume the same session clock. Clear starts a new generation with an empty archive. The old temporary file closes after its last reader finishes. File analysis retains its independent intake.
- **Stereo Map history** stores the existing four 12-bit display values and shared 4-bit visibility per band in the Live archive. The writer computes them from full Float32 inputs before taking the view lock. Each `packedV1` row stands alone so seeks and gap recovery can rebuild the same Hold summaries without earlier rows. Near a logarithmic gate or rounding boundary the writer retains the three original planes for frontend evaluation. The packed form cannot recover the original powers. Live delivery and File analysis still supply the original planes. Attached Live readers may copy the latest observation’s derived codes when the stream, measurement, history identity, timestamps, request, rate, grid and three input planes match. Each reader builds its own Hold summaries. A weak reference to the source chunk prevents reuse from extending its lifetime. File and recovered rows stay independent.
- **Live archive encoding** keeps each row independently readable. The writer compresses the JSON header with zlib only when smaller and keeps the binary sections independently addressable. Readers restore the original wire bytes and apply page budgets after expansion. Spectrum and Spectrogram retain centi-dB precision. Each row stores either raw 16-bit values or lossless adjacent differences in groups of 16 with a checksum. Hold summaries and page budgets use decoded values and widths. No compression runs on the audio callback.
- **Live Waveform history** stores the existing Float32 minima and maxima losslessly. Each packet shares common magnitude bits and trailing zero counts. A mask skips channels among the first 16 whose values are all positive zero. Extra channels keep their values in the same bit stream. The packet index stays with the segment lease, so a seek can read just the bytes spanning the requested blocks. Whole packed packets include a checksum. If packing would not save space the writer keeps the original bytes. The reader expands full history pages back to the original frame layout before delivery.
- **History storage** rounds reservations of at least 4 KiB up to 4 KiB units so small changes in encoded size can reuse an expired block. Only the payload is written. Adjacent free spans merge and larger spans split. The writer prefers one contiguous fit and uses at most three spans per block to bound read and write overhead. It never moves pinned data. The history duration controls retention, with no fixed byte cap.
- **Snapshot** belongs to the Workbench. The first accepted selection pins a cut and its time bounds. Seeks move the cursor on that cut. Every change checks the generation and cursor revision. Page requests use the cut token, so a seek can reuse pages while a later selection cannot. Closing a reader releases its subscription. Only returning to Live or resetting the session releases the shared cut. In-flight reads keep their blocks until they finish. Positive retention changes preserve the cut. Crossing Off uses Live Clear.
- **Display indexes** and recent pages belong to each view. A late reader registers before inspecting the cursor and follows sequence numbers within a generation, preserving equal timestamps. Desktop can freeze a complete local prefix when generation, last sequence and observation count match the accepted cut. The archive must contain every sequence in the cut, and no retained visual tick may have been filtered for this reader or its gap repair. After rollover it also checks continuity, the first retained sequence and the measurement interval. A single extra meter checkpoint covers the inclusive boundary between adjacent windows. Only the frozen views advance to the pinned start. If the checks fail, Desktop rebuilds the frozen index one bounded page at a time, retaining earlier Playback Max and Hold observations without appending them to Live. Seeks during the rebuild share one read sequence and publish only the latest accepted cursor.
- **Display demand** is resolved against the current Live input, independently of historical or File channel counts. Desktop and Dock form the primary request set. Each additional reader either follows that set or owns a lease. Rust validates requests, combines them in desktop-first order by canonical key, and archives the union once. Delivery uses the same immutable plan as the PCM batch and filters keyed results on each reader worker. A versioned configuration handle can replace demand or return to Follow Desktop without replacing the queue. It holds a weak reference, so dropping an independent lease removes its unique demand even when stopped. Panel IDs, axes and Loudness Profile evaluation stay local to a view.
- **Analysis lifetime** follows demand. Recorded rows remain until measurement time, storage pressure or Clear retires them. The writer spills idle partial Spectrum blocks to leased storage. Desktop compacts inactive partial chunks and restores them on the next append without changing a frozen copy. Spectrum page budgets count only requested keys. Pages carry the frequency grid so a reader can display a key it never saw live.
- **Publication** distinguishes the last stored sequence from the last processed sequence. A trailing loss advances the latter without creating a row. At Stop the writer signals completion after publishing the final row and any trailing loss. The first tail read waits for this signal on a blocking worker, with a 900 ms timeout. Desktop checks for a final missing interval without waiting for a new frame. A one-second deadline keeps a blocked archive from delaying the next Start indefinitely. The range includes the first visible sequence and time bounds. Read continuations stay on stored sequences so tied timestamps and subsequent gaps remain distinguishable.
- **Historical reads** use the frame wire format for packed data. Spectrum uses a bounded page with a Hold prefix. Spectrogram requests the displayed columns. Matching Snapshot requests in one WebView can share an outstanding reply only for the same immutable token, key and ordered timestamps. The current turn collects reader IDs before dispatch. Each registration retains its native read limit and detach check. Later callers need an existing permit in the group or a separate read. On a shared failure, readers retry individually. Live columns and partially overlapping pages remain independent to preserve parallel reads. Waveform uses extrema summaries and reads partial boundaries. Stereo Map and Vectorscope restore selected chunks. Numerical panels and Playback Max share short meter pages. A storage warning reports shortening or a pause when the writer cannot extend or recycle the file. With History Length Off the meter worker skips the writer queue. While Off or during rejection, the same intake code draws up to one minute of unrecorded Live data separately. Snapshot can never select this interval. The display buffer is dropped when recording resumes.
- **Live emits one history row per loudness block**, with no wall-clock gate. Blocks are sample-clocked 100 ms of audio but close whenever PCM is drained; a slow build drains queued callbacks back to back, so the former 95 ms wall-clock gate dropped ~20% of rows in debug builds and compressed index-positioned panels against the timestamp-positioned spectrogram. `HIST_EMIT_MS = 95` remains only as the file-mode media-time checkpoint gate.
- **File mode**: `FilePcmHistoryChunker` (`file_analysis/session.rs`) rectifies ffmpeg PCM of any size into one 100 ms block per call to the pipeline, so history row count depends only on media duration. It waits for a distinct rounded millisecond before emitting each boundary. A tied EOF tail joins the last chunk so one checkpoint includes all its peaks. A shorter first chunk still supplies a terminal meter row without a completed loudness block.
- **Live Decay** belongs to the panel. Spectrum, Stereo Map and Polar Level show the current curve and fill in Snapshot and throughout File, preserving the configured mode. Live subscriptions keep running behind Snapshot. File subscriptions use Off for Decay and still compute the current polar envelope. History keeps measurement rows and Hold summaries. Saving per-band levels and deadlines would add work on every row and memory proportional to session length for an effect used only at the Live edge. Standalone Live views use slab followers to advance missed rows before eviction. Weak references let abandoned panel states expire. Spectrum and Stereo Map use the history codec precision for Decay comparisons, leaving the measurement inputs unchanged. Level Meter replays missed measurements from its bounded Live frame ring after a pause.
- **File visual history**: the 100 ms blocks produce up to 10 checkpoints per second. Each checkpoint captures its own visual data before delivery batches drain. Spectrogram positions the rows by media timestamp, and the scrubber selects the nearest shared checkpoint before looking up each view's request key. The same rule works when long files use fewer checkpoints.
- **Live does not use the chunker**: the capture source runs on the realtime-safe callback thread, which cannot perform the chunker's buffer allocation; live and file share the **contract** above, not the code path.

Single-source Live capture queues each complete input buffer for analysis on Windows, macOS
and Linux. PulseAudio fragments can split a Linux read. Once a read is complete, the recorder
and meter both receive it without waiting for the next 100 ms loudness boundary. Linux uses
320 read-sized queue slots to retain about 6.4 seconds of headroom while keeping the PCM
storage budget close to the old 64 larger slots. The queue does not wait to fill before delivery.
Mix retains its own clock.

Live Waveform accumulates one Float32 min/max pair per channel for each complete 256-sample
block on the meter worker. Each outgoing Live meter frame takes the completed blocks.
Partial blocks stay on the worker, and visual metadata keeps its separate 40 ms gate.
Within each contiguous PCM run the capture clock anchors the first block and sample counts locate
the rest. Delivery timing does not stretch the blocks across gaps. The front end keeps one packed
block history. It packs contiguous blocks into rows sized for about 40 ms of samples, closing
a short row on a gap or period change. Expiration follows capture time because a packet count
would shorten history on faster devices. A column query reads indexed rows, the unfinished row
and the exact blocks at its boundaries. Snapshot shares sealed chunks and freezes the active tail.
Loudness history continues on its own cadence, and Waveform Frequency Color and Centroid use the
separate spectral history. A Waveform in the Workspace tree or active Dock requests these metrics
even with both overlays hidden. This keeps history continuous across display changes and shares
physical channel transforms with other spectral consumers. Existing File Mode checkpoints and legacy fixtures retain their
row-based projection behind the same viewport reader.

#### Panel rendering

The Live intake owns measurement state for open Workbench panels. AnalysisSession
reconciles subscriptions on layout and control changes, including inactive tabs.
A panel can have zero, one or two mounted views. Closing it retires its local state.
A measurement reset clears the intake, while returning from Snapshot reads the Live
state that continued to advance. File and standalone previews never feed this runtime.

Level Meter envelopes receive channel peaks before React batches display updates.
Release and Decay belong to the panel. Hold follows the engine's per-channel
Sample Peak Max and its reset boundary. Playback Max tracks all four modes once per Live intake on capture time. Workspace,
Dock and Hardware Display read the same maxima regardless of the selected readout. Only Peak and
RMS scale with channel count. Snapshot and File still replay their own prefix. A local trace clear does
not start a new playback. Split and fullscreen views share the same peak
state. Animation and Hardware Display checkpoints read that state at the current time without
moving the measurement timestamps. Hidden views do not schedule Peak animation.

Split and fullscreen headers subscribe to the Live or Snapshot flag. A separate
history provider shares one viewport between the plot and its Time Range settings.
History updates reach those readers without rebuilding the tab strip and menus.
Moving the selection within Snapshot leaves the header subscription unchanged.

The frame data provider owns one animation queue for Peak decay, Waveform lanes and
2D and 3D Spectrogram draws. Each draw can cancel independently. All pending draws
share a timestamp, and requests issued during a draw wait for the next frame.
Measurement intake and history updates keep their own cadence.

The Workbench owns the selected File, its recorded requests, media rows and cursor.
File intake records every visual row before coalescing notifications. It keeps
correlation by request key. Panel IDs and mutable trackers belong to the view.
Desktop publishes one File view to its panels, Web Display and Hardware Follow
Desktop. An independent Preset resolves its own subscriptions against File channels.
Each view uses the same effective panel settings and request keys as Live.

File Hold covers the recorded prefix from the start, including rows before a
panel opened or Hold was enabled. A clear would introduce a second start time,
so File offers only the visibility setting. `runtime/fileViewInstruments.js`
reads the recorded Spectrum, Stereo Map and Polar Level Hold summaries.
Polar Level uses the same bounded envelope reconstruction as Snapshot, then
continues from the last computed envelope on append. Cache these read-only
results by history and revision. Missing requests remain blank. A change of
view never submits a File analysis job.

Peak Markers depend on which labels survived earlier frames. File Result
therefore advances the same detector as Live in ordered batches. Each panel
owns its tracker. The history can supply a checkpoint for the same frequency
range, Tilt and octave smoothing, even across Presets. Keep the latest progress
for at most eight settings per Spectrum history, including interrupted work.
The detector replaces both arrays on update, so a new tracker can start with
those values without changing the original. Replacing the history or moving
its retained start invalidates earlier progress. Eviction costs a replay only.

Snapshot still resolves retained data at the selected time. Project the selection
through each plot's time axis, including fractional row positions on index-based
File plots. Only orientation and pixel placement depend on the display.

Hardware Display uses the desktop's retained time span and viewport calculation for history
panels. Send the same effective window to axis configuration and row producers. Frozen
spectral history must expose its band grid so a reconnect can rebuild the image without
reading Live. An empty selection or a cleared measurement can replace a populated slot.
Send an explicit frame or a new row epoch even with no payload rows. Both native queues
must retire the old epoch before it can overwrite the replacement. Stopping with valid
measurements keeps the final observation.

The USB sender combines overlapping Waveform updates only in an unsent
batch for the same panel, generation, epoch and row format. Each replacement
must cover the entire overlapping tail, including any revised spectral
colours. Keep the settled prefix and limit the combined message to 32 rows.
An unchanged Stats viewport can repeat alongside history after Rust accepts
the original. Wait for outstanding repeats before sending a changed viewport
for that panel or a new Config or State. This keeps old scroll positions
and touch acknowledgements from overtaking newer ones.

For Spectrum, the USB adapter uses the desktop contour's clipping and
rounding rules. Stop at the first visible stroke or fill for a line and
the first nonzero area for an explicit fill. Only the desktop and browser
need the SVG paths. The device still receives the complete projected curve.

On USB reconnect, the host prepares at most 4,800 loudness rows per native
enqueue (six regular or ten irregular USB chunks). Each accepted batch advances
the lifetime sequence cursor. Recheck the connection, generation and selected
history before reading the next batch. This bounds work on the desktop thread
while preserving ordered retry and allowing a frozen view to replace Live.

The Stats scroll viewport and the Vectorscope correlation rail use CSS layout and
size containment. Their parents already allocate the available space, so changing
digits or moving the marker need not trigger layout across neighboring panels.
Keep containment on those allocated boxes. Applying size containment to content
that determines its own height can collapse it. Check both changing and steady
readouts when profiling, and compare fixed File snapshots at several panel sizes.

During panel fullscreen, split geometry stays mounted. The hidden Loudness, Waveform
and Spatial Scope bodies rebuild from shared data on return. Stats keeps its scroll position. Document visibility also
gates panel drawing without changing analysis demand. The shared queue cancels hidden
animation work and the Stereo Map canvas is released when covered.

Workbench Spectrum Hold and Decay follow the open panel ID and effective analysis key. The Live
intake folds new untilted curves before display publication, so hidden tabs and Snapshot
cannot miss peaks between paints. Matching requests share analysis. Each panel owns its
two curve buffers. Decay advances on capture timestamps using the history codec precision,
without a view timer. Clearing Hold affects only one panel. Closing a panel, switching modes or changing
its key retires those buffers. A measurement reset or incompatible frequency grid clears them.
Split and fullscreen read the same buffers. Temporary display smoothing and Tilt leave it intact.

Spectrum Peak Markers track incoming tilted curves within each panel's frequency
viewport. Snapshot finds markers on the selected curve alone, so scrubbing cannot
train the Live or File Result tracker. A covered Spectrum skips SVG path construction.

Stereo Map folds eligible unprojected extremes by mode and effective request.
The display mode never filters retained rows. Native Live keeps packed values for the two
newest chunks, sharing visibility and timestamps across modes. Older chunks retain timestamps
and Hold summaries. Snapshot restores requested chunks from the same
left power, right power and cross term, so changing mode needs no additional native read.

Vectorscope and Stats use one 300 ms moving correlation coefficient for a given
pair and observation. Each meter keeps the sums of L², R² and LR over incoming
PCM at the pipeline sample rate and divides the cross sum by the geometric mean
of the channel energies. Every full window renews the sums to limit drift.
Store the pair, correlation and Side/Mid at each File meter checkpoint,
including a partial final block. A delayed batch can span many different
readings. Copying the last one onto earlier rows would make Stats disagree
with the selected Vectorscope. Decimating the visual pairs for Lissajous
or Snapshot must preserve the original correlation. The 4096-frame drawing buffer, Side/Mid and
frequency-dependent Stereo Map readings retain their own time bases.

Polar Level updates from each retained Vectorscope row. Its current fan uses
directional maxima over 180 ms, spatial smoothing, then 20 ms attack and 220 ms
release in linear radius. Only the newest row starts Decay timers or contributes
to Hold. Apply spatial smoothing after merging raw Hold maxima so a brief peak
survives attack and a Live clear cannot resurrect a peak from the rolling window.
Snapshot uses the retained prefix for Hold. To reproduce the moving outline
without scanning the whole recording, replay the final 40 release time constants
plus one 180 ms window through the cursor, including adjacent archive chunks.
This bounds the residual from older levels below floating-point precision at
full scale. Stereo Map and Polar Level keep local clears separate from retained
history. Neither needs a mounted canvas to keep measuring. Lissajous, Polar Sample and Spectrogram use retained data directly.

---

## 5. Frontend/backend communication (IPC)

The **only entry point** for frontend IPC is `src/ipc/`; never call `@tauri-apps/api` directly from a component or hook.

| Path                 | Direction       | Rate           | Purpose                                                              |
| -------------------- | --------------- | -------------- | -------------------------------------------------------------------- |
| **Channel**          | Rust → Frontend | ~60 Hz         | High-rate metric frames (peak, LUFS M/S, spectrum path, vectorscope) |
| **Event**            | Rust → Frontend | ~2 Hz          | Slow loudness (I/LRA), device state, health state                    |
| **invoke (command)** | Frontend → Rust | User-triggered | START/STOP, device switching, settings writes                        |

Rust commands are defined in `src-tauri/src/ipc/commands.rs`; frontend wrappers are in `src/ipc/commands.js`. Layout selection sends a role list through `set_channel_roles`, not weights computed by the frontend; Rust derives the measurement weights and `loudnessLayout` from it.

---

## 6. Theme and token system

First-paint flow (`src/main.jsx`):

1. Read `appearance` (`system`|`fixed`) and `themeId` through `settingsStore` (under Tauri, Rust pre-injects `window.__PLVS_INITIAL_STATE__`; the browser dev environment uses `localStorage`)
2. `resolveThemeId` (with `prefers-color-scheme`) → current `themeId`
3. `themeRegistry` returns the built-in or migrated current authoring document (`formatVersion: 2`, `semanticsVersion: 6`)
4. `compileTheme` validates typed recipe inputs/outputs and compiles Core Colors, Palettes and sparse Advanced overrides into a complete Resolved Theme
5. `themeRuntime` publishes that one result with an increasing revision: CSS is written to the DOM and Canvas subscribes through selectors; `applyLayoutToDocument` handles layout, font size, geometry, and non-Theme product tuning

**Token layers** (see [Theme](design-system/theme.md) and [Foundations](design-system/foundations.md)):

| Layer            | Output                                                                                                                      | Defined / published in                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Authoring intent | Versioned Core Colors, Status / Intensity / Frequency / Interface Palettes, sparse Advanced overrides (unused by built-ins) | `builtinThemesV2.js` or a migrated persisted document                       |
| Resolved roles   | Complete `solidColor`, `colorEffect`, `colorScale`, and bounded visual `number` roles                                       | `themeRoleRegistry.js` + `themeRecipes.js` → `compileTheme.js`              |
| CSS / SVG        | `--background`, `--foreground`, `--primary`, and Theme-owned `--ui-*` colour or visual-composition tokens                   | Resolved Theme `css` → `themeRuntime.js`                                    |
| Canvas           | Colour and bounded visual-composition bundles for Waveform, Vectorscope, Stereo Map, Spectrogram, etc.                      | Resolved Theme `canvas` → `themeCanvasSelectors.js` / `useResolvedTheme.js` |
| UI layout        | Product-owned `--ui-*`: font size, spacing, radius, line width, and non-Theme tuning                                        | `interfaceScale.js` + `data.js` → `applyLayoutToDocument`                   |

First-paint placeholder variables are written by `npm run theme:generate` to `src/generated/theme-fallbacks.css` (from the same source as the default dark semantics).
The generator also emits the per-surface `[data-history]` aliases. Hardware resolves the same map
when encoding Snapshot colors so changing a role cannot leave the USB palette behind.

The Theme settings owner distinguishes the shared Library, the workbench's applied document
snapshot, and a temporary editor preview. Peer Library refreshes update the list without replacing
the applied snapshot or the preview. Local saves update the applied snapshot; selection changes
resolve a new one. Save/Cancel releases the preview, and Cancel restores the applied selection even
when the editor was previewing an unselected Library item. The effective document also supplies the
native appearance, so a draft's Dark/Light change follows the same publication lifecycle.

Ordinary surface content inherits `interface.text.primary`; content on solid semantic actions has
its own roles. Visual Review and Theme Gallery share the final-role contrast and separation checks
from `themeVisualAnalysis.js`, rather than checking only the upstream Core colours. These findings
remain advisory. The current built-in output snapshots are independent of frozen V1 migration
fixtures; changing a default design does not rewrite compatibility history.

Semantics 3 made ordinary Border opaque, aliased Input Border to it, and derived Grid from Panel
Surface independently. Semantics 2 documents preserve their authored Border and inherited Grid
appearance while migrating through that boundary; see
[ADR 0017](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0017-opaque-interface-borders-and-independent-grids.md).

Semantics 4 aligns automatic data-state and interface relationships: Loudness Momentary and
Short-term use Primary and Secondary Data, transport Live uses Status Critical, transport Snapshot
uses Primary Snapshot, and Interface feedback inherits its Interface Palette seed directly.
Semantics 1, 2, and 3 documents migrate at the existing persistence/import ingress. Explicit
Advanced overrides survive; automatic roles adopt the current relationships. Portable themes
retain format 1 and now emit semantics 6. See
[ADR 0021](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0021-align-automatic-theme-role-semantics.md).

Semantics 5 models a selected Snapshot as a History data state with shared History Primary and
Secondary roles plus one uniform, lightness-only Palette History treatment for Status, Frequency,
and Intensity. Core Data carries the clear state distinction; palette consumers preserve authored
hues, and Level Meter Gradient and Level Zones share the same Level Status history rather than a
meter-specific family. Semantics 5 remained unreleased while this final derived-role boundary was
corrected, so existing local semantics 5 documents are intentionally recompiled without an
additional migration. See
[ADR 0025](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0025-model-snapshot-as-history-data-state.md) and
[ADR 0026](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0026-prioritize-core-data-and-unify-palette-history.md).

Semantics 6 adds optional automatic appearance. Stored and portable documents through
semantics 5 retain their explicit scheme, colors and links. Automatic roles adopt the
[shared recipes](design-system/theme.md). The new generation keeps earlier strict readers from
mistaking Auto for an explicit scheme. Release preparation assigns its first supported version.

Theme colour roles resolve to opaque colours. Chart fill opacity is fixed product composition,
shared by panels, Dock, and Theme Preview through `src/lib/chartFill.js` (ADR 0019). The
separate View setting `surfaceOpacity` publishes
`--surface-opacity` and is applied only where PLVS composes structural fills: the Workspace, normal
shell surfaces, panels, fullscreen, file-summary shell, and Dock shell. Borders, controls, text,
focus/state marks, and Canvas/SVG measurement data do not inherit that opacity. Floating overlays
use opaque Raised surfaces; editors and dialogs use opaque Modal surfaces. Persisted `panelOpacity`
values are migrated to the renamed field when Settings, Presets, or configuration profiles are
read. Rust owns the native shadow policy: on macOS a normal window disables its shadow exactly at
zero surface opacity because AppKit otherwise derives a fragmented shadow from the remaining opaque
content; Dock remains shadowless, and Windows retains its normal-window shadow.

The old `builtinThemes.js`, `buildThemeTokens.js` and `legacy/resolveV1Theme.js` are not part of the
runtime theme pipeline; they are kept only for the frozen V1 migration, fixtures and regression tests.
New consumers must not import them.

## 7. Portable content boundaries

### Portable Theme

The persisted authoring document, portable sharing document, and compiled result are separate
contracts (ADR 0009). A portable `plvs-theme` document contains only stable authoring meaning:
name, effective Dark/Light scheme, optional Auto mode, literal Core and Palette colours, and explicit public Advanced color, reference, and effect overrides.
It has its own `formatVersion` and `semanticsVersion` and never contains a local Theme ID, palette
preset provenance, recipes, dependencies, resolved roles, CSS variables, Canvas keys, or native
bindings.

`src/theme/portableTheme.js` is the pure conversion and validation boundary shared by desktop and
Agent Control transfer. It canonicalizes normalized fields and sorted overrides; SHA-256 over that
canonical UTF-8 JSON is the content identity. Theme Pack V2 uses the shared Pack V2 envelope
(`app`, `kind`, `version`, optional `createdWith`, non-empty `items`, and an empty `dependencies`
list); each item is the portable document plus its local `id`, which only merge handling reads and
content identity excludes. Import converts the portable document back to the current
persisted shape with palette preset IDs set to `null`, then the normal compiler/registry validation
still applies. A standalone `plvs-theme` document (clipboard or sharesets download) has no ID, so
import matches it by content identity against the whole custom library and mints a fresh local ID
for new content; Theme Pack items keep the ID-based merge rules. Theme Pack V1 remains readable
through the legacy migration path, but no invalid Theme entry is silently discarded.

### Following a shared Preset

The Workbench compares its scene with the last applied version. The Library can change
while native geometry is being read or written. Update therefore compares its original
target with the current Library entry immediately before writing. Automatic apply
checks the selection and local edits after native steps, allowing only geometry changes
from those steps. A superseded transition restores the previous Dock or normal window
before attempting the newer save. Dock order, sizes and opacity remain user edits.

### Portable Preset

`src/transfer/portablePreset.js` converts saved Presets into strict `plvs-preset` documents built
from the public Workspace, Panel, Axis, presentation and Dock vocabulary. Portable documents use
artefact-local panel keys and exclude local panel IDs, window and monitor geometry, device/source
selection, measurements, history contents and offsets, active/dirty state, and editor drafts.
Import compiles the document back into the current persisted Preset shape with newly allocated
panel IDs; it adds Library content without applying it.

Import stays strict: an unknown control or field rejects the Item. Forward compatibility comes from
the export side instead. A panel's `controls` object carries only the public controls that differ
from their defaults, because import fills every omitted control with its default. A build that adds
a public control therefore still produces files an older build can read, unless the author actually
changed that control, which the older build could not honour anyway. The consequences are:

- Adding a public control, or an optional field whose absence keeps the old behaviour, needs no
  version change.
- Changing the default or the meaning of an existing control changes what older files mean, so it
  requires a `semanticsVersion` bump.
- Adding a required field or changing the document structure requires a `formatVersion` bump.

Preset Pack V2 carries referenced Loudness Profiles in its single `loudness-profile` dependency
group. Dependencies are validated before primary Presets, then normal library merge planning
allocates or reuses local Profile IDs and rewrites each imported Preset reference to that result.
Pack V1 remains readable through the legacy normalization path.

Portable Preset item format 2 uses a shared Max Hold enum. Format 1 used different field
names and types, so an old reader cannot safely interpret a new document even when all
settings happen to be defaults. The Pack envelope stays at version 2 and item semantics
stay at version 1. Validate and hash each document in its source format. Translate format 1
controls on a separate copy for import and compare legacy Library rows using current names.
This preserves published Sharesets identities and avoids duplicate imports after an upgrade.

## 8. Rendering coordinate and size rules

### Panel orientation

`math/panelOrientation.js` maps normalized chronological time and increasing value to screen
coordinates. The public direction describes content motion, so chronological time increases in
the opposite screen direction. Right to Left preserves the default newest-at-right layout.
Loudness, Waveform, and Spectrogram Heatmap share this boundary for rendering and
pointer interpretation. Each panel mount supplies its own direction to history interaction;
linked viewports share quantities and timestamps, never screen coordinates or direction.

Loudness decimation and Waveform bucket budgets follow the time-axis extent. Waveform caps backing
resolution along time, retaining full resolution across amplitude. Both anchor their min/max
buckets to absolute history rows (`retainedStartSequence + index`, see `historyStartSequence`),
never to the window start or the ring index. A new 10 Hz row then only translates existing columns
and adds one at the live edge. Anchoring to the window start re-buckets every column on every row,
and anchoring to the ring index freezes the grid once the ring is full; both make a scrolling
history shimmer. Spectrogram keeps an incremental
cache in chronological coordinates and transforms its presentation to the chosen direction. The
3D renderer keeps its own floor unprojection and does not consume Heatmap orientation.

### Axis label layout

`AxisRail` owns measured label selection for both workspace and Dock, including X/Y, reversed, and
rotated axes. `axisLabelLayout.js` computes collisions from each label's extent and its original
edge/center anchor. Range endpoints outrank ordinary labels. Time axes protect the latest semantic
entry. Callers declare reference keys for Loudness, dBFS, M/S Ratio, and Mono Loss. Fixed channel
and correlation groups never drop a single member: they show whole when the track fits their
measured minimum extent and hide whole otherwise, without reserving that extent.

Hidden text retains its original DOM geometry and is hidden from accessibility. Loudness uses
the rail's hidden keys to omit matching grid lines, so a nearby ordinary tick cannot be mistaken
for the Profile reference. Other grids keep their original candidates. Resize and font changes
remeasure labels. Live frame opacity changes alone do not. Marker fading remains separate from
axis-label selection.

### Screen-space sizes (CSS px vs device px)

Every visual size PLVS specifies (stroke-width tokens such as `--ui-chart-trace-width`, grid
and guide lines, point radii, paddings) is **CSS px, meaning the final size on screen**. It must
look the same at any `devicePixelRatio`. `devicePixelRatio` combines the display scale and, in
WebView2, the Windows text scale. Interface Size selects typography, iconography, control dimensions,
and text-surface widths; it changes neither DPR nor chart line widths.

How each renderer meets the rule:

| Renderer                                                                         | How a CSS-px length reaches the screen                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SVG in a stretched viewBox (`preserveAspectRatio="none"`)                        | every stroke sets `vector-effect="non-scaling-stroke"`; `stroke-width` and `stroke-dasharray` are then CSS px                                                                                                                            |
| CSS borders                                                                      | CSS px. At fractional DPR, Chromium floors border widths to whole device pixels, so a 1px border and a 1px SVG stroke can differ very slightly                                                                                           |
| Canvas 2D                                                                        | draws in backing-store (device) pixels under the identity transform and multiplies each length by the canvas's own scale; `ctx.scale(dpr)` is not used                                                                                   |
| Canvas 2D with per-axis scales (Waveform: time axis capped, amplitude axis full) | Waveform keeps buckets in backing columns, projects points to CSS px and sets the per-axis transform once per lane so every stroke stays round without a transform pair per column                                                       |
| WebGL (Spectrogram 3D Surface)                                                   | framebuffer and viewport in device pixels; a CSS-px width arrives as a device-px uniform. `gl.LINES` is always one device pixel, so lines with a specified width are extruded into quads (see the floor in `spectrogram3dGlRenderer.js`) |

Rules:

- Derive the scale from the canvas itself (`canvas.width / canvas.clientWidth`, per axis), never
  from `window.devicePixelRatio` inside draw code. A capped backing store makes the global wrong.
- Name constants with their unit (`*_CSS_PX`). A device-px value is a local derived at draw time.
- Every 2D and WebGL canvas uses the box measurement shared by `useCanvasSizeObserver`
  (`src/hooks/useCanvasBackingStore.js`), which measures the canvas's own box. Where the browser
  reports `devicePixelContentBoxSize` (Chromium, WebView2) the backing store takes exactly the
  physical pixels the element covers, so it maps 1:1 onto the screen and is not resampled.
  Elsewhere (WebKit) it falls back to `round(fractional CSS size x DPR)`, which can be a pixel off
  and blur 1 px lines slightly. A capped axis always uses `round(CSS size x cap)`.
- Backing stores re-measure when the box changes **and** when DPR changes with the box
  unchanged (`watchDevicePixelRatio`), for example after the window is dragged to a monitor with a
  different scale.
- Changing a canvas dimension clears its pixels. Apply a measured size together with the
  matching paint. Vector and Stereo Map use `useCanvasBackingStoreSize` to resize during
  React layout. Spectrogram resizes in its scheduled draw and invalidates the previous
  paint when switching modes because the heatmap and 3D overlay share one canvas.
- Waveform buckets follow the painting canvas's measured backing extent along the time axis,
  one bucket per column. Waveform uses `useCanvasSizeObserver`
  directly so it can apply the measured size together with the matching projection. Resizing
  clears the bitmap. On rotation, repaint during layout before the browser presents the new
  axes. Ordinary updates still use the workbench frame scheduler.
  Waveform defaults to one shared WebGL2 surface per panel. Building with
  `VITE_WAVEFORM_WEBGL=0` forces per-lane Canvas 2D for comparisons and troubleshooting.
  Both paths use the same projected
  data, orientation, frequency palette, stroke widths and gap markers. A single instanced draw
  uses the measured lane boundaries to keep labels and traces aligned. The retained drawing
  buffer keeps frozen views visible without a continuous repaint loop. A lost context switches
  to lane canvases while the hidden WebGL canvas waits for restoration. An unavailable renderer
  leaves the panel on Canvas 2D until remount. Compare the two builds using the same file and
  viewport, then check live frame pacing and process costs separately.
  Standard File Waveform checkpoints mark interval ends. Project the last row and its
  sub-blocks across the remaining media time so a short final interval does not shift all
  earlier transients. Use that same window for the spectral overlay, hover, selection and
  Hardware Display. Keep the row-based mapping for coarser histories, where one row may span
  several loudness blocks.
  For packed PCM blocks, each mounted Waveform
  retains one projection. Whole interior columns on the same time grid reuse their extrema and
  gaps while the underlying batches remain retained. Recompute partial edges and newly visible
  data. A different history, scale or channel count starts fresh. Repaint at the current fractional
  offset because shifting a raster by a fraction of a pixel resamples the envelope and fine lines.
- A DPR cap for performance may lower resolution; it must never change visual stroke weight.
- Visual density (how many ridges, sample points or decimation buckets a panel shows) is set per CSS
  px, so a panel looks the same at every DPR and a scaled display does not multiply the drawing
  cost. Only raster resolution (heatmap pixels, per-pixel sampling) follows device pixels.
- WebGL canvases use `premultipliedAlpha: true` and shaders write premultiplied colour. Otherwise
  every translucent pixel, including every antialiased edge, is multiplied by alpha twice, and a thin
  line renders darker than its background.
- Main traces use `--ui-chart-trace-width` (1.5 CSS px). Waveform edges and held contours use
  `--ui-chart-envelope-width` (1 CSS px). Grids, reference lines and selection markers use
  `--ui-chart-guide-width` (1 CSS px).
- Optional chart grids use the current normalized axis tick models and discard boundary ticks, so
  labels and guides stay aligned through pan and zoom without repainting the plot frame. Waveform
  has no centre reference line and Stereo Map has no unconditional zero line. SVG grid lines are
  not snapped: `shape-rendering="crispEdges"` was measured to drop 1 px lines entirely.
- Icons and illustrative thumbnails that scale uniformly are exempt. Their stroke scales with the
  graphic by design.

Declared exceptions (device px on purpose):

- **Spectrogram 3D Lines ridges**: 1 device px (`RIDGE_LINE_WIDTH`). Anything wider leaves the
  renderer's hairline fast path, and the measured GPU cost is a cliff. On a scaled display the ridges
  are therefore thinner than 1 CSS px.

---

## 9. Key terms

| Term                | Definition                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **WASAPI Loopback** | Native Windows API that reads an output device as an input, with no virtual sound card                                                           |
| **Core Audio Tap**  | Native system-audio capture on macOS 14.2+ (the equivalent of WASAPI Loopback)                                                                   |
| **realtime-safe**   | The audio callback thread does not allocate, lock or make syscalls                                                                               |
| **Channel**         | Tauri's high-rate one-way push channel (~60 Hz metric frames)                                                                                    |
| **plvs:settings**   | Persisted global preferences: `appearance`, `themeId`, `referenceLufs`, panel label overrides, etc.                                              |
| **plvs:workspace**  | Persisted workspace layout tree and each panel's control state                                                                                   |
| **plvs:presets**    | Persisted user-saved workspace presets                                                                                                           |
| **plvs:themes**     | Persisted custom themes                                                                                                                          |
| **windowBounds**    | Rust-owned workbench value with the exact physical rectangle and optional display-relative placement. Local Preset snapshots use the same shape. |
| **dockState**       | Rust-owned workbench value for the Dock form, edge and display. Normal window placement stays separate while docked.                             |

### Preset updates across Workbenches

The Library owns the shared list. Each Workspace keeps its active ID and one applied Preset
snapshot. Comparing the scene with that snapshot distinguishes local edits from a Library
update, including after restart. Startup placement uses the same baseline. A clean scene
follows the latest saved settings via the guarded Apply path. An editor delays application
until the scene can be checked again. Deletion detaches the scene. The existing Library
revision checks still arbitrate concurrent saves.

### Dock three-window boundary

Linux Dock uses the actual GTK backend and EWMH capability discovery at startup. An XWayland
client is supported even inside a Wayland session; a native Wayland client is not. `linux_dock.rs`
owns GTK/GDK access on the UI thread, Dock window hints, and `_NET_WM_STRUT_PARTIAL` reservation.
The main strip alone reserves space; accessories are overlay Dock windows that can take keyboard
focus. Boot capabilities are shared by the main and accessory renderers. Leaving Dock restores the
normal window type; suspension removes the strut, and the window manager removes it on process
death. Linux does not expose Above Full Screen. See
[ADR 0054](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0054-linux-dock-uses-ewmh-on-the-actual-x11-backend.md).

GTK keeps the WebKit natural/default height as a minimum when a window is non-resizable. Linux
therefore uses explicit equal min/max geometry hints on resizable native windows for the strip and
accessories, and clears those hints on normal-window restoration. This permits the toolbar and
compact strip to shrink below WebKit's natural height. Display geometry/scale changes remove stale
struts before fitting the strip to the new display and notifying the frontend owner.
Linux native windows and WebViews use RGBA transparency so an accessory's empty viewport does not
become an opaque rectangle and Surface Opacity can reveal the desktop. WebKit's transparent
screenshot option alone does not verify the native window visual.

The Dock form consists of three native windows: `main` is the meter strip, at least 68 logical px
and 180 px by default, limited by the display work area with accessory space reserved; `dock-header` is a full-width 36 logical px toolbar, shown when the user opens it
from the strip's entry, while an editor is open, or while an error notice stands; `dock-editor` is a
right-aligned single-column editor. On Windows only `main` registers as an AppBar; with Reserve
screen space enabled only the meter strip is reserved, and header/editor always overlay the adjacent
work area, so opening the toolbar never reflows maximized windows.

While the strip is on screen it stays registered with Shell even as an overlay: `ABM_NEW` without
`ABM_SETPOS` reserves nothing but still delivers `ABN_FULLSCREENAPP`, which Shell sends only to
registered appbars. `appbar.rs` keeps one full-screen report for the Dock's monitor and decides it
in one place, `next_report`; Shell's notification, a 500 ms poll that runs while a report stands,
and the strip starting to watch (entering or resuming Dock, or moving it to another monitor or
edge) are only cues to look. Shell's notifications cannot carry it alone: Shell sends them only
when its own state changes, never reports a full-screen window gone to a registration made while it
was open, and does not report one again when it returns from under another window. A report
therefore follows one full-screen window until it closes, hides or stops covering the monitor, and
marks it covered meanwhile.

Where a taskbar that does not auto-hide shows on the Dock's monitor, Shell's own state read from it
decides: Shell keeps that taskbar out of the topmost band for exactly as long as it treats the
monitor as full screen, so the strip takes the taskbar's place exactly while Shell keeps it empty
(see [ADR 0047](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0047-dock-reads-shell-full-screen-from-the-taskbar.md)). Without such a
taskbar, Shell's notification starts and ends a report and the z-order decides between them. The
z-order walk finds the first ordinary window covering the monitor, looking past PLVS's own windows,
click-through overlays, Shell's taskbars, which Shell can leave above the full-screen window for a
moment while it lowers them, and always-on-top windows that do not cover the monitor. Once Shell
treats the monitor as full screen it also looks past windows that cover only part of it, such as
another display's window reaching over the edge. Window extents come from DWM's frame bounds: a
maximized window's invisible resize border reaches into the neighbouring display.

With **Above Full Screen** on, the strip stays topmost and lays out against
the whole monitor, where the full-screen window has hidden the taskbar; the reservation itself is
unchanged, and the strip and toolbar refuse activation, because Shell ends full screen and brings
the taskbar back when another application's window takes the foreground. A toolbar opened then holds
no focus, so while it shows a low-level mouse hook and a foreground WinEvent hook report the user
going elsewhere and the frontend closes it (see
[ADR 0046](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0046-a-filling-dock-strip-refuses-activation.md)). With it off, the strip is hidden
until the report ends. It is never dropped out of the
topmost band, because Windows refuses to return a background process's window there (see
[ADR 0045](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0045-dock-full-screen-fills-the-edge-and-hides-instead-of-lowering.md)). Open accessories move with the strip. Nothing
raises the header while the strip is hidden: it is opened only from the strip's entry, and the
full-screen window taking the foreground closes a toolbar that was already open, through the same
focus rule that closes it when the user clicks another application.

Dock accessories are created on demand. `useDockAccessoryVisibility` prepares `dock-header` on the
first Dock entry (including a docked boot), and `dock-editor` only when a toolbar panel is first
requested. The toolbar loads `dock-header.html` separately from the workspace entry point.
The shared panel host stays reusable while Dock is active. After leaving Dock, both hosts
stay warm for 60 seconds, then retire. A quick return cancels that timer. Preparation and retirement
are serialized; completion triggers any newly requested preparation. Native retirement checks the
actual Dock flag and destroys the hosts together on the UI thread, refusing a stale retirement after
Dock re-entry. Each recreated accessory announces readiness and receives current main-owned state
before showing: the header acknowledges its render and the editor reports its measured size.
Hiding an absent accessory is a no-op; a failed creation reports an error without a retry loop.

A closed `dock-settings` host remains warm for 60 seconds after its final business action has
acknowledged and its client reports idle. Reopening cancels retirement. After retirement, opening
Settings creates a fresh renderer and readiness handshake. Authoring retains immediate retirement
after the same ordered idle acknowledgement. See
[ADR 0051](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0051-dock-accessories-use-bounded-idle-retention.md).

Settings uses a narrow `dock-settings` host, following the ordinary drawer's Interface Size width.
Theme/Profile/Feedback use the separate `dock-authoring` host, with the shared floating frame's
intrinsic size and rounded border. Both hosts load `dock-settings.html` and select their presentation
by surface label, so they start without loading the workspace entry point.
A host service delegates title dragging to the native window;
individual editor controls contain no Dock routing. Authoring geometry uses its own WebView scale,
physical positions, and the monitor containing the editor. Theme Preview is the ordinary modal
component: the host expands temporarily and restores its base bounds when the preview closes.

Theme/Profile editors share the `UI_PREFERENCES.layout.editor` height policy: at most 600 CSS px
and 80% of the available height, with compact intrinsic sizing for short pages and internal body
scrolling for long pages. Ordinary editors budget against the application viewport; native authoring
hosts budget against their monitor using the frontend WebView scale. The native host must not use
80% of its own changing viewport, which would recursively shrink the editor. The host adds its
transparent frame gutter outside the panel budget. Theme Preview retains its separate viewport.

Theme Preview uses the shared Dialog shell with `dimmed={false}` in both presentations. It retains
modal focus, pointer, and scroll handling through an unpainted overlay, while bypassing the host's
backdrop container entirely. The Theme editor stays mounted with `visibility: hidden` and `inert`
during Preview, preserving its layout, draft, page, scroll position, and position until Preview closes.

Other modal dialogs retain their normal dimming. In a transparent authoring host, the shared Dialog
shell portals a dimmed backdrop into the editor surface supplied by the host context, so confirmation
dialogs cannot darken unrelated applications. The editor's existing overflow clipping owns the rounded
edge; the backdrop does not duplicate its radius. No clipping coordinates or resize listeners are used.

Authoring drafts, preview-open state, validation, and file operations remain in main. Accessory
WebViews receive view snapshots and emit declared, ordered actions; they do not own stores or
run native file operations. Main checks the action's presentation session and request identity
before applying it. Dialogs are parented to the visible owning host when possible. An inactive
authoring client acknowledges receipt/completion of its outstanding operations before declaring
itself idle; main then destroys that WebView. Reopening creates a fresh renderer and readiness
handshake. Hiding for a form change preserves the controller and draft. Settings remains reusable.
Only owners with both presentations explicitly register Dock transferability; preset operations
continue to refuse every open blocking editor. The Agent Control planner reads the same live blocker
policy as the business guard. See [ADR 0050](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0050-dock-authoring-preserves-floating-editor-presentation.md).

Toolbar visibility is owned by `useDockAccessoryVisibility`: an explicit open flag, or an open
editor, or an error notice. Each of the three WebViews reports its own window focus — the strip
directly, the accessories over `dock-accessory://focus` — and the toolbar closes once none of them
has had focus for a short grace period. Pointer position is not an input.

On macOS, `macos_dock.rs` and `native/macos/dock_reservation_bridge.m` provide opt-in AX avoidance
of the foreground application's settled standard window. AppKit snapshots stay on main; AX calls
and atomic recovery journals use a serial queue. A display-wide lease prevents competing
workbenches from owning the same reservation. Suspend/exit restores only unchanged window geometry;
startup recovers journals whose lease is free. Permission loss or display removal falls back to an
overlay and reconciles the frontend. This service does not change `NSScreen.visibleFrame` or resize
native full-screen applications; see [ADR 0023](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0023-macos-dock-accessibility-avoidance.md).

On macOS, `macos_dock_window.rs` and `native/macos/dock_window_bridge.m` own Panel presentation
on AppKit's main thread. The macOS-only pinned `tauri-nspanel` plugin converts the existing window into a Panel;
ordinary mode restores the original Tao class and activates normally. Deferred Tao decoration updates
settle on the main queue before conversion. Private restore metadata in the existing Dock record
preserves the actual pre-Dock content/title-bar policy across restarts; that policy is restored before
bounds, followed by the existing WebView size synchronization. Dock and its accessories are nonactivating
floating Panels that can accept editor keyboard input in another application's native full-screen
Space. The toolbar becomes key on its initial show so WKWebView delivers hover before the first
click, using the nonactivating Panel path. Updates to an already visible toolbar do not refocus it
or take focus from an editor. A transparent ordinary-window probe's public Space membership gates **Above Full Screen**
off without replacing WebViews. Desktop geometry uses the work area; full-screen geometry uses the
safe display frame. Notifications, bounded retries and a one-second fallback while wanted reconcile
Space/display changes; suspend and exit stop polling. Accessory-only mouse/application observation
emits `dock-interaction-elsewhere` into React's existing dismissal owner. Native geometry changes
emit `dock-native-geometry-changed` to remeasure anchors. See
[ADR 0048](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0048-macos-dock-uses-panel-hosts-and-space-membership.md) for the host conversion policy and maintenance scope.

Rust's `dock.rs` / `dock_accessories.rs` own physical-pixel geometry and window lifecycle. The main
React root owns the runtime, workspace, presets and Dock persistence; the two accessory roots receive
only serialisable snapshots and send actions/pointer events back through semantic Tauri events,
without mounting audio intake or a persistence store owner. Dock panel display controls live in
`workspaceStore.dock.controlsByPanelId`, separate from the normal workspace's `panelControlsById`; the
old `controlsByModuleId` is kept only as a compatibility field. The measurement runtime and channel
label semantics are still shared.

### Panel presentation and Dock controls

`panelPresentation` stores Workspace header/annotation visibility and Dock annotation visibility
through the settings owner. Workspace defaults to showing both; Dock defaults to showing annotations
and has no panel headers or header preference. `focusView.compactPanels` remains a legacy Workspace
header alias. New canonical fields win when loading saved state; conflicting alias/canonical API
patches are rejected. Rendering policy and container size constraints are independent.

The Dock toolbar exposes Sources and Views through the existing accessory editor window. Sources
reuses the normal source selector and Source owner. Views routes Off/Top/Bottom and reservation
through the existing Dock actions, and annotation changes through the View owner. Accessory roots
receive state snapshots and send actions; they do not own capture or presentation persistence.
Workspace presets preserve inactive Dock presentation; Dock-enabled presets restore both surfaces.

### Dock panel interactions and shared snapshots

Dock Spectrum reuses `SpectrumPanel` with Dock-owned instance controls and the application's shared
history context. Range gestures, hold smoothing, Max Hold, Grid, Peak Markers and hover readouts work
at every height. X/Y axis rails and labels follow the active surface presentation preference; grid density is
measured from the plot itself. The short-strip hover HUD wraps its values horizontally.

Clicking Spectrum selects the current snapshot; double-clicking it or using the toolbar Transport action returns to
the live edge. Dock entry and exit preserve that selection. Scalar readings, frozen timeline views,
and keyed Spectrum/Vectorscope/Stereo Map results use the same snapshot as the normal workspace.
Spectrogram reads the frozen spectrum history for its own analysis key. Missing keyed history never
falls back to live data. Capture keeps running while a snapshot is selected. Snapshot entry automatically reveals the separate toolbar window and its existing Transport action,
without adding strip layout space. Automatic visibility is separate from user-open state: returning
Live removes the automatic reveal, including a toolbar reopened during that snapshot, while manual
toggle, Escape and focus dismissal remain available. The main window assigns each header presentation
a generation; the accessory acknowledges that generation after committing its content before native
show is allowed. Late acknowledgements cannot reveal a newer presentation. On hide, the accessory
retains its last visible content until the next reveal so stopped Transport does not flash Start.

Dock Stereo Map embeds `StereoMapPanel` with shared annotation visibility, sharing hover, frequency gestures,
Snapshot selection and all control definitions, including Grid. Vectorscope embeds `VectorscopePanel` with Dock spacing and no panel minimum height. Its
`useVectorscopeDisplay` controller provides keyed live/frozen data, the current correlation reading,
Lissajous Hold Slow persistence and Polar Level Max Hold. The plot and correlation rail use the same vertical layout at every height.

Dock Level Meter embeds the normal panel, including its independently persisted orientation,
readouts, colour policy and reset actions. Dock Loudness, Spectrogram and Waveform embed their normal
panels through `DockTimelinePanel` and `usePanelHistoryData`. They share annotation visibility and retain
the full rendering and gesture model. Spectrogram 3D is available at every height; Loudness has no
Dock-specific scalar readouts. Stats uses single-line cells in a grid whose columns account for
both available width and height; rows are never truncated, and vertical overflow scrolls. Dock has
no height tiers: one padding set applies at every height, and the strip minimum is three Stats rows
at the current Interface Size (`dockMinHeight`) plus the horizontal scrollbar when the panels
overflow, never below the native 68 logical px floor.

Dock timeline controls carry the same `linkTimeViewport`, `historyWindowSec` and `historyOffsetSec`
fields as normal instances. Linked panels read and write the workspace time viewport. Unlinked
panels keep their own range, independently of global snapshot selection. The accessory receives a
serializable shared viewport and routes edits through the workspace owner's `setAxisViewport`;
unlinking copies the visible range to the Dock instance. No form switch copies ranges into normal
panel records. Legacy standalone Dock Transport instances are discarded during layout normalization;
the toolbar remains the transport surface.

---

## 10. Feedback diagnostics

Feedback diagnostics schema v2 is independent of the schema-v1 crash report. Native collection
lives in `src-tauri/src/feedback_diagnostics.rs`; the frontend supplies only the allowlisted
viewport and Dock mirror from `src/lib/feedbackDiagnostics.js`. Native window getters are wrapped
individually with collection status, and one native collector per process has a 1.5-second export
deadline. A timeout does not claim the window is hidden or prevent the rest of the export.

The common native Dock command boundary records requested changes, actual before/after geometry,
origin, timestamps, duration and handled errors. Preview height commands update an in-memory
aggregate. The first request, first error and final result are persisted, not every mouse move;
completed operations also enter the rotating application log. Cancellation retains the existing
behavior of committing the last preview height, but has its own diagnostic outcome. A separate
non-audio watcher samples monitor geometry every two seconds and records changes, including work
area changes caused by PLVS itself; these are observations, not attributed external causes.

Each workspace owns one atomically replaced journal under the app-data `diagnostics/` directory,
bounded to 100 records and 64 KiB. On restart, the most recent recorded session is retained and
unfinished operations are marked interrupted. Random session identifiers separate previous and
current evidence; monitor names and user configuration are not copied. The exporter omits the
structured operation lines from the ordinary log tail to avoid duplicating the timeline.

The ordinary log tail reports file/session absence separately from empty or unreadable logs, caps
at 500 lines and shortens individual lines to 2048 Unicode characters. Absolute path-bearing
tails are redacted. The entire compact JSON export is limited to 120 KiB, below the receiving
service's 128 KiB cap, including UTF-8 and JSON escaping. Trimming removes ordinary logs first,
then older successful operations before failures, and reports the omitted counts. The feedback
dialog sends the exact locally previewed snapshot unless refreshed; opting out discards it.

Console logging uses a best-effort dispatch in `runtime_logging.rs`: write and flush errors are
discarded without logging another error. A launcher can close both inherited output pipes while
the GUI remains alive; fern's built-in stdout fallback would panic when stderr also fails.
The independent rotating file target continues receiving records after a console failure.

Deploy the receiver's v1/v2 validation before distributing a client that emits v2. Existing crash
reports and older clients retain their v1 contracts. The receiver lives in `soundoer-newsletter`.

## 11. Platform notes

Live Mix feeds one bounded, timestamped 48 kHz PCM sum into the existing meter and recorder
pipeline. Windows supplies WASAPI QPC times. macOS uses one Core Audio process tap per Application,
a mapped device-bound tap for Output, and CPAL capture timestamps for Input. Routing, rate
conversion, member recovery and summing run on normal workers. The IOProc only copies into pooled
storage and preserves the Core Audio host timestamp.

Linux Mix uses distribution libpulse. Application inventory comes from playback stream metadata,
grouped by application ID or executable identity. A record stream targets its specific playback
stream with `pa_stream_set_monitor_stream`; all live streams for the selected application contribute.
Standalone App and Mix capture share the same role plan: the union of named playback-stream roles
retained by their sink monitors, in standard layout order where possible. The monitor reads the
full sink map, then projects only the App's retained physical positions; requesting a narrower
record map can deliver no PCM on pipewire-pulse. Application records permit server remixing while
workers follow playback sink changes by reopening their explicit monitor bindings. Synthesized
lanes are excluded by the per-stream position projection, keeping a Stereo App at L/R on a 7.1 sink.
Fixed Input and Output records disable remixing and remain bound to their selected device.
Mono playback on a monitor without a Mono track retains the compatible server-remixed L/R path.
PCM indices follow retained Pulse positions. Rear/side aliases are resolved across all retained
positions in an App, so mixed 5.1 and 7.1 streams cannot alias rear tracks onto side tracks. Monitor lookup failures discard only the affected
playback stream; capture workers query only their own App. Temporarily unusable App maps retain
last verified routing so other members continue while that member waits for a usable monitor.
Only observed roles enter the shared App cache. Saved roles and legacy implicit Stereo fallbacks
are resolved per Mix, so one Mix cannot overwrite another Mix's saved layout. Legacy fallback is
restricted to original saved members; a new member without a verified layout remains unknown even
after disappearing from inventory. A standalone startup probe may discover unavailability before
the inventory poll. That native outcome enters the accepted waiting state and retries, including
when the same layout returns between polls, rather than halting Live. Standalone Linux capture also
consumes the existing Mix member readiness event: a mismatch between native preflight and worker
binding enters waiting and schedules a fresh native session even if the inventory signature never
changes. An initial binding has a two-second grace so ordinary startup latency does not cause a
restart loop. Once an established binding becomes unavailable, frames from the old session are
ignored and a ready event cannot cancel that restart. This prevents queued frames from falsely acknowledging recovery and ensures native
accumulators reset with the display history and clock. The replacement becomes continuable only
after its first PCM commits.
The compiled Linux routing plan carries per-App role lists, checked by capture workers before
routing. Inventory changes invalidate the plan even when the channel count is unchanged. Previous App previews are recompiled against current source
and output roles because Pulse stream moves and output inventory updates can arrive in either order. Destination
Mix formats do not select capture formats, and no signal-level inference or process-name exception
is used. Native channels lost before the sink monitor cannot be recovered.
Input and Output record from explicitly selected sources. Linux anchors capture to monotonic time
using libpulse's latency estimate and the received frame count; timing accuracy depends on the
server's latency reports. Saved selection and recovery use stable application or device IDs.

Experimental Linux builds select cpal's PulseAudio host explicitly for device discovery, including
PipeWire through `pipewire-pulse`. The discovery client and host are process-long resources because
the pure-Rust Pulse reactor cannot reliably tear down a short-lived client while PipeWire is
running. Server monitor metadata separates output monitors from physical inputs. Both appear as
input sources; sink devices themselves are never treated as capture devices. Stable IDs use native
source identifiers rather than display labels. Automatic resolves the default sink's monitor and
reports an error if it is absent, without falling back to a microphone.

Linux live capture uses a nonblocking system libpulse record stream rather than cpal's pure-Rust record stream:
on Ubuntu 24.04 / PipeWire 1.0.5 that stream can be created successfully without ever delivering a
buffer. The native reader requests 20 ms float PCM fragments at the source rate and channel count,
publishes measured-source recording PCM on the reader clock, and queues each read immediately
for the meter worker. Each iteration can observe Stop even if the server stops sending PCM.
An explicit record stream is pinned to its source with `DONT_MOVE`.

The Ubuntu 24.04 x86_64 deb installs the application and CLI in `/usr/bin` and bundles checksum-
pinned FFmpeg/FFprobe in an identity-private directory under `/usr/lib`. Every path is identity
specific, so the stable and Preview debs coexist: Preview installs `plvs-preview` and
`plvs-preview-cli`, its icons and desktop entry follow those names, and the build scripts emit the
matching `PLVS_HOST_BINARY` / `PLVS_CLI_BINARY` names the CLI forwarder, doctor and Agent Control
use to find each other (ADR 0036). The existing adjacent
binary locator uses `/usr/lib/plvs/sidecars` for stable and `/usr/lib/plvs-preview/sidecars` for
Preview without searching `/usr/bin` or `PATH`. Preview retains its separate identity and has no
automatic updater. See [ADR 0033](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0033-linux-deb-bundles-private-ffmpeg-sidecars.md) for the
package layout and decoder policy.

Linux recording disables FFmpeg's redundant probing for its explicitly described raw video and PCM
inputs and gives each pipe an input queue. This prevents the two blocking writers from waiting on
each other during startup. Its audio target advances from submitted video frames rather than wall
time, so slow Wayland snapshots cannot lengthen the AAC track beyond the video timeline.

| Platform | System audio path                                                       | Minimum version                                                                  |
| -------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Windows  | WASAPI Loopback (cpal); Application Process Loopback                    | Windows 10+; per-application capture needs build 20348+ (in practice Windows 11) |
| macOS    | Core Audio process tap (global or per-application process objects)      | macOS 14.2+ (required for taps)                                                  |
| Linux    | PulseAudio monitor sources and playback-stream recording via `libpulse` | Ubuntu 24.04 x86_64, including PipeWire via `pipewire-pulse`                     |

Fallback behaviour on macOS below 14.2 or without tap support is defined by the code. User installation guidance, including Windows SmartScreen and macOS Gatekeeper verification, is in `docs/user/getting-started.md`.

Dock frequency viewports use the same `AXIS_VIEWPORTS.frequency` descriptor and Workspace state
as ordinary panels. `dockFrequencyViewport` supplies the normal panel-instance contract to the
shared renderers and range settings. Accessory edits route to the Workspace owner; the accessory
window does not keep a second frequency range. Each Dock instance persists `linkFrequencyViewport`
and its dormant local range. Presentation visibility does not alter membership.

### Update installation location

On macOS, updater capability checks the executable's volume with `statvfs`. A read-only volume
(or an unreadable volume status) disables automatic staging and installation and supplies an
explanation to the shared update controls. This differs from a protected directory on a writable
volume, where the updater may request system authorization. Native download and installation
preparation recheck the volume rather than relying only on startup classification.

Stable Linux packages enable staging only when the running `/usr/bin/plvs`, the installed `plvs`
package version, the root-owned update helper and the required absolute-path system tools all match
the expected stable distribution. The unprivileged worker rechecks this immediately before
installation and invokes the helper only through Polkit. The helper treats its ticket and cache as
hostile, verifies the exact package bytes and signed version again, copies them to a root-only
temporary directory, validates the deb name, architecture and version, then invokes APT offline
(an empty source list, so nothing can be downloaded) with no-removal, only-upgrade and reinstall
constraints. The worker judges availability by the installed target it updates, not by its own
cache copy. It accepts completion only after
`dpkg-query` reports the expected installed version. See
[ADR 0034](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0034-linux-deb-updates-use-a-privileged-installer.md).
