# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.30.0] - 2026-12-28

### Added

- **[Web Display](https://github.com/SounDoer/PLVS/blob/v0.30.0/docs/user/system-settings.md#web-display)**
  shares a read-only view of a Workbench with up to four browsers via a link or QR code. Viewers
  can switch tabs and enlarge panels independently. Sharing starts off. Use a trusted local
  network because the link and readings travel unencrypted. Audio stays on your computer.
- **Hardware Display** connects a supported Guition ESP32-P4 7″ or 10.1″ LCD V2 screen over USB.
  Follow a Workbench or give the screen its own Preset. Both share the measurement, touch Transport
  controls and Snapshot position. Hardware Display starts off. PLVS Firmware ships separately.
  See the [board and installation guide](https://github.com/SounDoer/PLVS/blob/v0.30.0/docs/user/hardware-display.md)
  before choosing a board.
- Check for signed firmware updates in Settings and install a verified download offline.
  Desktop and firmware updates share automatic check and download preferences. Each installation
  requires confirmation.
- Zoom Waveform amplitude by dragging the channel labels or using Ctrl + Wheel. Hover to read
  peaks beyond the visible range. Reveal Frequency Color and Centroid across recorded history.
- Turn Live Dialogue Detection on or off independently of File Mode. Changing it resets Live.
- Agent Control can scroll to and reveal controls, and capture a connected Hardware Display.

### Changed

- New Workspaces keep 10 minutes of Live history. Existing Workspaces keep their settings.
  Changing the time limit preserves the measurement and Snapshot. Switching history off or back
  on resets Live. History uses a temporary local file containing measurements and waveform
  summaries. It contains no audio recording.
- Displays following a Workbench share its Snapshot cursor. Saved Preset changes follow across
  Workbenches while preserving local edits.
- Interface Size scales controls, menus and dialogs. The app and panels have new icons.
  Panel titles now omit icons to leave more room for names. The Panels and Add Panel menus
  still show them.
- Compare Theme drafts in the editor and let new Themes choose Light or Dark from their colors.
- Live marks uncertain readings with ≈. Loudness Profile alerts and File reports compare values
  at the precision shown in Stats. Windows can warn about possible capture interruptions.

### Fixed

- **Mono loudness** now counts a single channel once in Live and File Mode. A file can read
  about 3.01 LU lower than an older report. Reanalyze it before comparing results or checking
  a Loudness Profile. Sample Peak and True Peak are unchanged.
- Correlation in Stats and Vectorscope uses a consistent 300 ms window. Spectrum peak readings
  and hover values track the displayed curve more closely across sample rates.
- Snapshot restores channel choices, readings and peaks more reliably after seeking, reconnecting
  a display or returning from File Mode. Short files retain their final Waveform peaks.
- The macOS menu bar icon stays sharp on Retina displays and follows the menu bar appearance
  when you change the PLVS Theme.

### Compatibility

- Newly exported Themes and Presets with a custom Waveform Amplitude Range require PLVS 0.30.0
  or later. Older files still import. Keep the originals when sharing with earlier versions.
- Decay works only in Live for Spectrum, Stereo Map and Polar Level. Use Hold to inspect peaks
  up to the selected time in Snapshot and File Mode.

## [0.29.0] - 2026-12-16

### Added

- Level Meter, Spectrum, Stereo Map and Polar Level now share three Max Hold choices
  (Off, Decay and Hold). Hover over a chart to compare current and held readings in matching colours.
- Level Meter lets you set Peak release per panel and show Sample Peak Max independently of the
  hold line. Reset Sample Peak Max and True Peak Max separately across meters.

### Changed

- Live measurements keep updating while their panels are hidden behind another tab, another
  panel is fullscreen or you are inspecting a Snapshot. Only visible panels need to redraw.
- Waveform updates more frequently and keeps history by capture time. On Linux, Live analysis
  now receives each complete audio buffer without waiting for a batch.
- Charts use consistent line weights, fills and peak decay timing.
- Workspace checks that existing panels have room before inserting a new one and explains when
  a pinned size prevents placement.
- Live stops when the computer sleeps. Select Start after waking to resume measurement.

### Fixed

- Snapshot preserves the selected chart time and excludes later measurements from cumulative
  readings. Gaps in the audio remain visible.
- Vectorscope and other charts redraw after resizing or returning to a hidden panel.
  Spectrogram also restores its view when you switch modes.
- File Mode restores Spectrum and Vectorscope data when seeking and keeps final peaks even
  for very short files.

### Compatibility

- Exported Presets now use format 2 and require PLVS 0.29.0 or later. Older Presets still import.
  Keep the original files when sharing with someone on an older version.
- Agent Control scripts must update old peak hold fields and values. See the
  [CLI guide](https://github.com/SounDoer/PLVS/blob/v0.29.0/docs/user/cli.md) for the new settings.

## [0.28.2] - 2026-12-08

### Fixed

- Horizontal Level Meter shows the True Peak Max value when its marker has room.
- Spectrogram keeps frequency labels below 10 kHz when a larger vertical axis adds whole-kilohertz
  labels in the upper range.
- Narrow Level Meter and Waveform panels use an ellipsis at the end of clipped channel labels.
  Hover over a clipped label to see the full name.

## [0.28.1] - 2026-12-07

### Changed

- Quitting a Workbench while another stays open now removes the closed Workbench and its layout.
  Save a layout as a Preset first to reuse it. Quitting the last window, or a crash, still keeps
  its workspace for the next launch. New Workbench opens with a fresh layout.
- Numbered channels show only their number in the chart label column (12 for Ch 12). Hover over a
  label in Level Meter or Waveform to see the full name. The label column keeps one width, so
  plots start under their panel title and do not shift while you zoom an axis.
- Panel content padding matches the panel header.

### Fixed

- Live capture keeps running through macOS sleep and resumes after wake instead of stopping.
- Level Meter shows every channel of sources with more than 16 channels and fits all channel bars
  without scrolling.
- Level Meter and Waveform share channel labels, fit them without overlap, and show a tooltip for
  clipped labels. Stereo Map shows numbered channel pairs as numbers in its label rail.
- Transport readouts use their intended numeric typography, and chart annotations are no longer
  selectable as text.
- Tray submenu labels keep a steady weight.
- Agent Control refuses frequency ranges narrower than an octave instead of applying a different
  range.

## [0.28.0] - 2026-12-03

### Added

- Spatial Scope shows speaker balance, frequency bands, and centers of energy in Live and File
  Mode. Switch between Top and 3D views, and adjust the camera through Agent Control.
- Add Spatial Scope to Dock and create, edit, or delete Live Mixes from the Dock Sources menu.

### Changed

- The PLVS Default Preset uses a compact stereo layout with Spatial Scope beneath Level Meter.
  The Multichannel Monitoring Sharesets preset also includes Spatial Scope.
- The default Dock uses six panels, with a horizontal Level Meter and more room for Spectrum.
  Saved Dock layouts retain their panel arrangement.
- Level Meter aligns its readouts with the scale and adapts their size to the available space.
  Spectrum uses the full plot height for its level range.
- The Windows and macOS tray menus fit their visible items. Panel header actions and tooltips
  are more consistent, and Live, Dock, and preset notices explain what happened and how to recover.
- Application capture and Live Mixes use the speaker roles available from each platform's capture
  path. Saved routes for inactive channels apply again when those channels return.
- Open a saved Mix from another Source to audition it during Live capture. Save selects the Mix
  and preserves the measurement when the preview matches. Cancel returns to the previous Source.
- Dismiss individual measurement warnings or clear a measurement affected by dropped audio from
  Status in the main window and Dock.
- The optional on-device Silero dialogue detector is now v6.3.

### Fixed

- Fixed a Windows deadlock that could occur when enumerating application sources for a Live Mix.
- Live Mixes retain their saved routing through compatible application and output changes. Linux
  standalone application capture keeps the previous measurement while waiting for a usable layout.
- Spatial Scope uses known speaker directions when channel labels change and uses the manually
  selected layout when the source directions are unknown.
- Spectrum Max Hold responds to hover on visible contours, including at the plot edges.
- The tray Source submenu stays open when it moves to fit available space.
- Fixed repeated Dock geometry updates during Settings interaction.
- Dock authoring windows open beside the toolbar. View Settings and Panel Layout resets have
  separate confirmations.

## [0.27.2] - 2026-11-29

### Added

- Create a Workbench, locate an existing one, and switch its Loudness Profile from the system tray.
- Agent Control can inspect the tray on Windows, macOS, and Linux, and operate the tray panel on
  Windows and macOS.

### Changed

- On Windows and macOS, the tray follows the active Theme and Interface Size and provides side
  menus for Sources, Loudness Profiles, and Presets.
- Simplified Welcome preferences and the close confirmation. Reorganized File Info, Preset creation,
  and Workspace reset controls.

### Fixed

- Reduced shimmer in scrolling Loudness and Waveform history.
- Kept the macOS tray menu anchored under its icon when the menu resizes.
- Kept Sources open when **Open Channels** is selected from Status, and clarified how to retry Live
  capture after an audio endpoint changes.
- Fixed Windows updater handling of installer processes that have already exited.

## [0.27.1] - 2026-11-26

### Changed

- View and edit Live channel layouts and roles under **Sources → Channels** in the main window
  or Dock. Reset restores the automatic layout. File Info shows the source layout and the
  layout used for loudness, including when PLVS infers it.
- Simplified MCP Setup and reorganized Settings, including update status and actions. Settings
  controls wrap below their labels when space is limited.
- MCP command discovery now lists families first. Use `plvs_export` to save documents, File
  reports, Statistics CSV, or completed recordings. Existing MCP calls that save files must
  switch to `plvs_export`. CLI scripts that opened the old Channels section in Settings should
  open Sources and use `ui show source-group --group channels`.

### Fixed

- Selecting a Snapshot while the window is hidden uses the current measurement time.
- Level Meter keeps RMS Playback Max through silence until the next playback begins.

## [0.27.0] - 2026-11-25

### Added

- Save and select Live Mixes on Windows, macOS, and Linux. Combine applications and input
  channels, or measure a playback output with input channels. Preview routing edits live,
  choose a Mix Format from Mono through 9.1.6, and recall saved Mixes from Sources, Dock,
  or the system tray. Agent Control can edit Mix drafts and manage saved Mixes.
- On Linux, measure a single playback application through PulseAudio or PipeWire's PulseAudio
  compatibility service.
- Connect a desktop chat app with local MCP support to PLVS through Agent Control. Settings
  provides a copyable setup prompt. Connected apps can read measurements, take screenshots,
  and make changes through the same commands and safeguards as the CLI.

### Fixed

- Live retries interrupted recording inputs on the original device. Windows can also recover
  playback after a Spatial Sound change, and Linux can retry after the audio service interrupts
  capture.
  When another app holds a Windows output exclusively, PLVS explains why shared capture is unavailable.
- Level Meter preserves per-channel sample peaks from audio buffers between display updates in
  Live and File Mode. The Live clock keeps running through gaps in audio while capture is active.

## [0.26.4] - 2026-11-23

### Added

- Agent Control can read Spectrum bands, peaks and Max curves from a panel in Live, Live history
  or File Mode. Live measurement waits can check for silence, levels on specific channels, and
  Loudness Profile verdicts.
- Agent Control can inspect and edit Welcome preferences before choosing Continue. UI targets
  identify the commands behind toolbar menus and list the options in open dropdowns.
- On macOS, enabling Agent Control can put the bundled `plvs-cli` on your PATH. macOS prompts
  for administrator authorization when needed.

### Changed

- CLI text output rounds fractional readings to three decimals and uses PLVS unit names. JSON
  retains raw precision. The CLI suggests available names when it cannot find a command, panel,
  UI target or control.

### Fixed

- Start after Stop continues the Live measurement on the same Source and format, preserving
  Integrated loudness, Loudness Range, maxima and dialogue readings. Clear starts a fresh
  measurement. Agent Control correctly reports Automatic when it measures the system default.
- File Mode uses the selected audio track's channel layout from the first analysis. It now
  decodes big-endian PCM and names unsupported codecs in the error message.
- macOS no longer lists PLVS's private capture device among selectable sources.
- Agent Control keeps menus open when focus returns to the agent and restores panel targets after
  Fullscreen closes. Screenshots can reveal covered PLVS windows without taking keyboard focus
  where the platform supports it. Windows recordings can continue while PLVS is minimized,
  repeating the last frame until the view renders again.
- FFmpeg sidecar releases no longer replace the stable update feed on GitHub.

## [0.26.3] - 2026-11-22

### Added

- Saved Presets and each workbench remember the normal window's position, size and maximized
  state. When the display, work area or scale changes, a centered window stays centered and a
  window against an edge stays at that edge.
- PLVS recognises 7.1 Wide (Lc/Rc) and top-centre speakers on macOS, Windows and Linux, and reads
  Lt/Rt matrix stereo as left and right. In macOS Audio MIDI Setup, the configuration named "7.1"
  is 7.1 Wide.
- Status Notices show Channel Layout Inferred when a source with three or more channels reports no
  speaker layout and PLVS chose one from the channel count.
- Agent Control can open and quit workbenches; move, maximize and minimize windows; pin panels;
  control update preferences and installation; answer dialogs; reset configuration; and list and
  select application sources. It also supports editing and previewing Feedback drafts. An explicit
  Send command can submit Feedback or a pending crash report when Agent Control is enabled.

### Changed

- File Mode uses the channel layout stored in the file, including layouts with more than eight
  channels such as 7.1.4 and non-standard channel orders, and labels custom layouts by role.
- File Mode time axes, Time Range fields and hover readouts use positions measured from the start
  of the file.
- Live readings update up to 30 times per second while File analysis runs.
- A collapsed Sources group shows only the selected source's name.

### Fixed

- File Mode no longer remixes files whose layout is not FFmpeg's default for their channel count,
  such as quad, LCR, 7.0, 5.1.2, 7.1.2 and 7.1 Wide, and files with a custom channel order now open.
  Reanalyze affected files: earlier results were measured on remixed audio.
- On macOS, a Multi-Output Device whose first device has more than two channels no longer reads up
  to 18 dB low; PLVS measures it through that first device. An Aggregate Device now reports that it
  cannot be measured yet.
- When a selected input or output disconnects, PLVS stops measuring, keeps the selection and shows
  Source Disconnected.
- macOS built-in stereo speakers are recognised as left and right.
- A newer update replaces an older downloaded package instead of staying hidden behind it.
- If a saved configuration cannot restart PLVS, Status Notices show Restart Required with a
  Restart PLVS action.
- Resetting a maximum readout and Clear during a Live measurement wait for the audio engine and
  report a failure instead of appearing to succeed.
- Many reliability fixes across workbenches, shared libraries, Presets, settings, shortcuts, Dock
  and window transitions, file probes and cancellation, and coordinated quit, so failed or
  concurrent operations keep saved state and recover cleanly.

## [0.26.2] - 2026-11-13

### Added

- Queue multiple files for analysis in File Mode, inspect completed results while the queue runs,
  and cancel or resume the batch. Agent Control can manage the same queue.
- Jump from a peak time or loudest range in File Summary to its position on the timeline.
- Open troubleshooting guidance from relevant Status notices. Agent Control can inspect and
  invoke available Status actions.

### Fixed

- Clearing the spectrogram releases the history it was drawing from.

## [0.26.1] - 2026-11-13

### Added

- File Mode lets you enable Dialogue Detection for subsequent analyses. It defaults to off,
  remembers your choice, and preserves existing results until reanalysis.
- Agent Control can configure File Dialogue Detection and summary metrics, wait for a specific
  analysis run, and export selected results as a Statistics CSV.
- Agent Control can crop screenshots to named, visible UI targets.

### Changed

- Simplified the File Summary detail controls and the drag-to-analyze prompt.

### Fixed

- Long filenames retain their endings when shortened in the File Summary and Files menu.

## [0.26.0] - 2026-11-12

### Added

- Select an audio track when opening a file with multiple tracks. Agent Control follows the same
  import rules and accepts `--track`.
- Export selected File results as a single statistics CSV with per-channel measurements and
  Loudness Profile verdicts.
- Inspect peak maxima and their positions for every decoded channel, plus the loudest Momentary and
  Short-term ranges.

### Changed

- File Mode keeps the previous successful result available for inspection and export during
  reanalysis. Restore History rebuilds released browsing data while preserving the original
  statistics.
- The Files menu groups file switching, reanalysis and export. Markdown and JSON reports include
  Loudness Profile verdicts and omit full local paths. JSON reports now use schema version 3.

### Fixed

- Live measurements reset correctly when the analysis method changes while File Mode is visible.
- Windows recordings keep audio and video on a shared timeline. On macOS, Quit from the application
  menu closes all workbenches.

## [0.25.1] - 2026-11-08

### Changed

- First-launch preferences now include Appearance, Interface Size and Crash Report Prompt alongside
  automatic update checking and downloading. Appearance and size changes preview immediately;
  Continue saves the choices before the Quick Tour invitation. Existing installations keep their
  preferences and do not see the welcome prompt again.

### Fixed

- Dialogs, editors, status lists and menus adjust their widths with Interface Size, including their
  Dock windows, while remaining bounded by the screen.
- On macOS, Dock toolbar hover tips work as soon as the toolbar opens, without an initial click.
  Tips clear when the toolbar hides or loses focus instead of remaining visible when it reopens.
- Linux prefers X11/XWayland by default so Dock is available on supported desktops, with Wayland
  as a fallback. An explicit GDK_BACKEND setting still takes precedence.
- Failed update checks no longer appear as installation failures. A successful check retry clears
  the check warning, while known updates and actual download or installation errors retain their
  own status and recovery actions.

## [0.25.0] - 2026-11-07

### Added

- Linux Dock is available on supported X11 and XWayland window backends, including XWayland in a
  GNOME Wayland session. It supports top and bottom placement and screen-space reservation at outer
  display edges. Native Wayland Dock and Above Full Screen on Linux remain unavailable.
- Dock Settings opens beside the strip without leaving Dock or interrupting capture. Theme,
  Loudness Profile and Feedback authoring use separate draggable windows; open Theme/Profile drafts
  and Theme Preview survive switching between Dock and the normal window. The Dock Loudness Profile
  menu includes creation, editing, export and deletion.
- Agent Control can capture the Dock Settings window and hide the recording indicator for an
  individual recording with `--indicator hidden`.

### Changed

- System output monitoring follows the configured speakers on Windows, macOS and Linux rather than
  every exposed interface track. Panels, loudness, dialogue analysis, True Peak, measured-source
  recording and session exports use the same selected channels. Recognised layouts retain their
  separate channels in standard order; this does not downmix surround to stereo. Physical inputs
  and files retain their own channel topology.
- Native speaker roles supply channel labels and measurement interpretation. System speaker mapping
  changes start a fresh measurement, while Snapshots retain their recorded labels. Unsafe mappings
  report a capture error rather than silently selecting unrelated tracks.
- Theme Preview temporarily replaces its editor without dimming the background, then restores the
  draft, page, scroll position and window bounds. Long Theme and Loudness Profile pages scroll
  within a bounded height while their controls remain visible.
- Scrollbars, text selection and truncated channel-name tips follow the current theme. Idle
  Loudness Profile rendering is reduced, and unused Dock windows release their resources.

### Fixed

- On macOS, closing Dock accessory windows no longer crashes the app, and returning from Theme
  Preview restores scrolling even at the end of a long page.
- Dock editor confirmation backdrops stay within their owning surface, and content resizing no
  longer repeatedly takes focus from another application. Closing Settings respects pending edits.
- On Windows, speaker configuration is resolved independently of stream width. Complete L/R stereo
  mixes remain usable when the output retains a compatible surround configuration, including during
  spatial sound changes; PLVS measures the supplied mix rather than reconstructing surround tracks.
- A Tauri window whose native IPC probe fails no longer silently starts in browser mode.

## [0.24.1] - 2026-11-03

### Added

- Dock stays above full-screen windows on Windows and over native full-screen Spaces on macOS.
  The **Above Full Screen** switch in Dock Views is on by default; turning it off lets the strip
  step aside while a full-screen window is in front. On Windows the strip fills the display edge
  over a full-screen window, and clicking the strip or its toolbar no longer ends full screen.
- Dock Views has its own **Surface Opacity**, separate from the window's, so a Preset can carry a
  faded Dock over an opaque Workspace.
- The expanded Dock toolbar shows the normal window's transport, with elapsed time and
  Start/Stop, beside the current Source, Loudness Profile and Preset names, including the unsaved
  Preset marker.
- Presets, portable Presets and Agent Control carry both Dock settings. A portable Preset writes
  them only when they differ from the defaults, so ordinary Presets still import into earlier
  releases, and a Preset rejected for an unknown field says it needs a newer PLVS. Sharesets shows
  each Item's minimum PLVS version from the features it actually uses.

### Changed

- Dock Views lists placement first: Dock, Reserve Space and Above Full Screen, then Hide Axes &
  Labels and Surface Opacity.
- Status notices sit beside the toolbar buttons in the normal and Dock toolbars. The status summary
  no longer shows a hover tip; clicking it opens every notice in full.

### Fixed

- On Windows, the Dock returns to the topmost band after a full-screen window closes, including
  when Shell never reports the window gone, after leaving the Dock, and after moving the Dock to
  another monitor.
- On macOS, resizing or re-docking the strip no longer snaps it back to its previous height or edge.

## [0.24.0] - 2026-11-01

### Added

- Quick Tour introduces the main Live workspace in ten steps without blocking normal operation.
  New installations receive an invitation after choosing update preferences; existing users can
  start it from Settings. Menus and editors temporarily pause the tour without losing its place.
- Agent Control can inspect, resize, hide and show the main window, check for updates, reset
  Workspace and Dock layouts, and open toolbar menus and named controls. Tutorial commands locate
  controls, move the system pointer, step through Quick Tour, and reproduce chart gestures, with
  paced axis, panel and Snapshot changes for recordings.
- Dock recording on Windows and macOS includes the strip, toolbar and open editor in one frame.

### Changed

- Panel gesture help follows the current panel mode and visible controls. Hover previews the
  reference; clicking pins it for reading and keyboard navigation.
- Toolbar and settings labels consistently use Panels, Sources and Hide Window Frame.
- Homepage and Sharesets images use refreshed measured audio fixtures. Homepage images are rendered
  from the app's panels through a reproducible recipe, and preview-only code stays out of the app
  bundle.

### Fixed

- On macOS, Agent Control screenshots include the complete visible Dock accessory when the screen
  constrains its size. Pointer targets align with the actual webview client area in framed windows
  and Dock accessories, and pointer movement reveals auto-hidden controls before targeting them.

## [0.23.4] - 2026-10-28

### Added

- Tray menus offer Settings and update checks, download status, and update details. Each workbench
  has its own complete controls directly under its name when several are open; a single workbench
  keeps its controls at the top level.

### Changed

- Measurement warnings, operation errors, and update state share one toolbar status list. Dock
  shows a compact status icon and opens its toolbar automatically for capture interruptions and
  dialogue-detection failures, while background update checks stay unobtrusive.
- Dock starts at 150 CSS pixels with a compact Stats panel and equal widths for its five timeline
  and frequency plots. Stats keeps readable columns as the strip height changes, and Reset Layout
  restores the default height as well as its panels and controls.
- Axis labels use consistent collision rules across Workspace and Dock, preserving reference
  labels and range endpoints when space is tight. Dialogue activity indicators use the same
  placement in Stats and the compact meters.

### Fixed

- Tray actions remain connected while background state changes, preventing a first Show, Hide,
  or Quit selection from dismissing the menu without performing the action. A successfully closed
  workbench disappears immediately without being restored by an older inventory response.
- Dock Stats labels retain their descenders, its minimum height fits three complete rows, and
  automatic width gives readings priority when the strip is crowded.
- Spectrogram Heatmap hover age follows the cursor on the full history timeline and stays fixed
  when history is frozen; frequency and level values continue to use the nearest available frame.

## [0.23.3] - 2026-10-27

### Added

- Paste shared Themes, Presets, and Loudness Profiles directly into a focused Dock using Ctrl+V on
  Windows or Command+V on macOS. Review the result in a separate window before adding anything.

### Changed

- Import reviews identify Items already in the Library and let you use an existing single Item
  directly, without importing it again or showing duplicate success messages.
- Chart hover readouts stay clear of the pointer, fit their contents, and identify the channel for
  channel-specific readings.

### Fixed

- Panel channel selections remain saved when the current source has fewer channels, and become
  effective again when the channels are available.
- A Preset's modified indicator follows the current state compared with its saved snapshot, so it
  clears when changes are reversed.
- Concurrent Library writers wait fairly instead of starving one another.

## [0.23.2] - 2026-10-26

### Added

- **Start / Stop** (`CmdOrCtrl+1`) and **Live / Snapshot** (`CmdOrCtrl+2`) keyboard shortcuts join
  **Clear** in Settings. Each shortcut has its own **Global** switch, so any of them can work while
  PLVS is not focused. Live / Snapshot freezes the latest retained Live moment, or returns an active
  Snapshot to the Live edge; Start / Stop changes only the Live capture lifecycle. Both do nothing
  for a FILE Source.

### Changed

- Clear's default shortcut is now `CmdOrCtrl+3` (previously `CmdOrCtrl+K`). A Clear shortcut you
  recorded yourself, and its Global setting, carry over unchanged.
- While recording a shortcut, Delete or Backspace removes it. **Reset** restores the built-in key
  and turns Global off. PLVS rejects bare keys, reserved combinations, and combinations already used
  by another shortcut.

### Fixed

- On macOS, horizontal Level Meter bars, their numeric axis and the max marker stay aligned when
  the channel rows scroll and the system reserves space for a scrollbar.

## [0.23.1] - 2026-10-22

### Changed

- The built-in Preset is now named **PLVS Default**, matching the built-in Loudness Profile in PLVS
  and on Sharesets.
- The feedback dialog's diagnostics description moved into a help tip beside **Attach
  Diagnostics**.

### Fixed

- In-app updates now install on Ubuntu 24.04. In 0.23.0 every Linux update failed before
  installation: PLVS judged update support from the temporary copy of its update helper instead of
  the installed package, and APT 2.8 rejects the offline install command the privileged installer
  used. The installer now keeps APT offline with an empty source list, so a missing dependency still
  fails instead of downloading. PLVS 0.23.0 Linux users must install this release once by
  downloading the `.deb`; in-app updates work after that manual upgrade.
- Agent Control visual recording works in the Ubuntu packages. It now encodes with Ubuntu's own
  FFmpeg instead of the audio-only copy PLVS bundles for file analysis, which made every packaged
  Linux recording fail. When that FFmpeg or its H.264 encoder is missing, `visual describe` and
  `visual recording start` say so with `recordingEncoderUnavailable` and the remedy
  `sudo apt install ffmpeg`, and `plvs-cli doctor` shows a `visual-recording-encoder` check.
- Update details opened while the selected version is still downloading show its progress and
  disable **Update and Restart** until verification finishes, then become **Update Ready** instead
  of reporting the active download as an error.
- Import Complete reports each Item as **Added**, **Already in your library** or **Imported as a
  copy**, instead of reusing the review's pending action labels, and names a single imported Item.

## [0.23.0] - 2026-10-21

### Added

- Stable Ubuntu packages can download and install signed updates from PLVS. Installation uses the
  system Polkit authentication prompt and offline APT, never an app-owned password dialog; it
  refuses package removals and rechecks the signature, version, package name and architecture in a
  minimal privileged helper. Canceling or failing installation reopens PLVS and keeps the verified
  download for retry or manual installation. Existing Linux installations need one final manual
  `.deb` update to add this component. Preview remains update-disabled.

### Changed

- Failed update details offer **Download Manually**, which opens the exact immutable GitHub Release
  page while leaving **Retry** available.
- Stable-release preflight requires complete Windows and macOS packaged-update acceptance for the
  exact release commit when updater, installer, signing, packaging or acceptance dependencies
  changed; releases outside that scope keep the existing advisory report.
- Settings switches now read **Auto Check for Updates**, **Auto Download Updates** and
  **Crash Report Prompt** (previously Auto Check, Auto Download and Ask To Send Crash Reports).
- Every stable release is now checked with real audio capture on Windows, macOS and Linux before
  it is published.

### Fixed

- On Windows, **Update and Restart** no longer fails with "The requested operation requires
  elevation" (os error 740). PLVS now declares that it runs without elevation, so Windows no longer
  mistakes the copied update helper for an installer. PLVS 0.22.0 to 0.22.2 users who hit this error
  must install the next release once by downloading the `x64-setup.exe`; automatic installation
  works again after that manual upgrade.
- Turning on **Crash Report Prompt** no longer immediately opens a crash report that was saved while
  the prompt was off or postponed.
- Leaving Dock no longer fails with "Dock height could not be changed" when the strip's new layout
  needs more height.
- On Windows with a top-edge Dock strip, the first toolbar opened after launch no longer appears one
  strip height below the strip.

## [0.22.2] - 2026-10-19

### Fixed

- On macOS, the update helper now keeps its Developer ID signature by copying the complete signed
  application bundle, so **Update and Restart** can install later releases. PLVS 0.22.0 and 0.22.1
  must be upgraded to 0.22.2 once by downloading the DMG and replacing PLVS in Applications;
  automatic installation works again after that manual upgrade.

## [0.22.1] - 2026-10-19

### Fixed

- Live Dialogue Detection no longer runs in step with the meters. On 7.1 and larger sources it
  could delay metering enough that Agent Control recordings were interrupted and had seconds of
  silence inserted. Dialogue readouts in Live can now trail the programme readouts by a fraction
  of a second, with the same values. If the computer cannot keep up with detection on every
  channel, Dialogue Detection stops instead of skipping audio, and **Clear** starts it again.
- Dialogue Detection on large layouts such as 9.1.6 analyses channels in parallel, so it keeps up
  on a busy computer instead of stopping during ordinary programme material.
- Agent Control recordings place captured audio at the time the device delivered it, so a delay in
  metering no longer inserts silence or drops samples.

## [0.22.0] - 2026-10-19

### Added

- **Linux**: a stable `.deb` package for Ubuntu 24.04 x86_64, installed with APT. It captures
  system output and physical inputs through PulseAudio or PipeWire, bundles its own FFmpeg/FFprobe
  for File Mode, and includes `plvs-cli` with Agent Control, screenshots and recording. Dock and
  per-application capture are not available on Linux. PLVS shows when a new version is out;
  install it by downloading the new package from GitHub Releases.
- Updates can be downloaded in the background and installed on a later launch. A new installation
  asks once whether to check and download automatically; checking starts on, downloading off, and
  nothing is requested before you choose. Existing installations keep checking on and downloading
  off. A downloaded update is offered at the next fresh start with **Update and Restart** or
  **Skip This Time**, and is never installed without confirmation.

### Changed

- Update notices, release notes and installation progress share one details view in the workspace
  and in Dock. If an installation fails or is interrupted, the previous version opens normally and
  the details explain what happened.
- Settings groups the crash report preference with the update preferences.
- The Dock strip's minimum height follows **Interface Size** (68 px at the default size), and Stats
  always uses single-line rows with room for the longest label. The control column has three
  matching buttons: transport, toolbar, and return to the window. An update is marked by a dot on
  the toolbar button and named in the toolbar.

### Fixed

- Stats Correlation and Side/Mid read channels 1 and 2 when no Vectorscope is open, instead of
  showing 0.00 for the whole session; mono sources show no value. Agent Control reports the same
  values.
- Dock keeps three Stats rows visible when its panel row scrolls horizontally.

## [0.21.0] - 2026-10-16

### Added

- Level Meter, Loudness, Spectrogram (Heatmap), and Waveform have a four-direction **Orientation**
  setting. Level Meter chooses which way levels grow; the history panels choose which way time
  moves. Each panel keeps its own choice in the workspace and Dock, and changing it preserves
  history, the selected time, and linked time views.
- **Views** adds **Hide Panel Headers** and **Hide Axes & Labels**, replacing Compact Panels. Dock
  offers Hide Axes & Labels and remembers its own choice.
- The Dock toolbar adds **Device** and **Views** menus. Views holds Dock Off / Top / Bottom and
  **Reserve Space**.
- Dock panels share the workspace charts and interactions: Spectrum range zoom and Max Hold reset,
  Stereo Map gestures, Vectorscope Hold Slow and Polar Level Max Hold, and 2D and 3D Spectrogram at
  every height. Time and Frequency Range link to the workspace by default.
- Clicking a Dock plot enters a Snapshot shared by every Dock panel and opens the toolbar with its
  return-to-Live action.
- The footer's update link opens the release notes directly.
- Packages include `COMPONENT-NOTICES.txt` and `NATIVE-NOTICES.txt` with the original third-party
  notices and source links.

### Changed

- Dock text follows **Interface Size**. The strip starts at 180 px and can grow to the available
  screen height; panels size to their content, and the default order is Stats, Level Meter,
  Loudness, Waveform, Spectrogram, Spectrum, Stereo Map, Vectorscope. Reset Layout adopts these
  defaults; saved layouts are kept.
- The separate Dock Timecode module is removed; use the toolbar's Transport readout.
- Level Meter channel labels sit in a shared axis rail. Vectorscope centres its plot and
  correlation rail as one instrument.
- Hover readouts share one layout in the workspace and Dock, and Loudness and Stereo Map readings
  use the matching trace colours.
- The **Meter Bridge** Preset on Sharesets moves to Release 2, which requires PLVS 0.21.0; PLVS
  0.20.0 users can still download Release 1.

### Fixed

- Momentary Max and Short-term Max consider every window position, so a burst between two readings
  counts in full (EBU Tech 3341 cases 13 and 14). Momentary and Short-term always measure their full
  window, and LRA uses only complete 3 s windows.
- Integrated has no value until 400 ms have been measured, as BS.1770 requires.
- File analysis includes the samples after the last complete block in True Peak Max.
- Spectrogram no longer shows flickering or transparent seams, and redraws in full when the Theme or
  dB floor changes.
- Presets exported from 0.20.0 import again when they contain removed Dock content, and Presets
  that never captured panel presentation leave the current one unchanged.
- With several workbenches open, only the coordinator offers a pending crash report. A workbench
  that refuses Quit from the Tray comes to the front.
- A pinned Dock toolbar stays on screen while Snapshot starts and ends.

## [0.20.0] - 2026-10-14

### Added

- [Sharesets](https://plvs.soundoer.com/sharesets/) launches as the PLVS catalogue of curated
  Themes, Presets, and Loudness Profiles. The first collection is authored by PLVS: ten Themes,
  eight Presets, and twelve Loudness Profiles. Profiles based on EBU R 128, ATSC A/85, AES77,
  ITU-T H.872, Spotify, or Apple Podcasts guidance list their sources.
- **Sharesets** in the Settings footer opens the catalogue, and **Browse** in the Presets and
  Loudness Profile popovers and under a Fixed Theme opens the matching category.
- Presets and Loudness Profiles can be pasted into PLVS like Themes: copy one from its Sharesets
  page and press Ctrl+V or Command+V outside a text field to open the import review.
- Multichannel dialogue detection analyzes each non-LFE channel on its own. Centre-channel speech
  takes priority, and substantially stronger speech routed elsewhere is still included.

### Changed

- Dialogue readouts follow the EBU R 128 S4 and ATSC A/85 dialogue relationship. **Dialogue
  Integrated** is now **Dialogue Loudness (DL)**, measured with the −70 LUFS absolute gate and
  without the programme-relative gate.
- **Dialogue Offset** is replaced by **Loudness-to-Dialogue Ratio (LDR)**: Programme Loudness minus
  Dialogue Loudness, the opposite sign. Saved Stats layouts, Presets, and Loudness Profile rules
  that used Dialogue Offset are converted automatically.
- Dialogue Coverage counts valid measurement time including silence, and Dialogue Range is the
  weighted 10th–95th percentile of dialogue-masked three-second loudness.
- The Silero detector is upgraded to Silero VAD v6.2.
- Row actions in the Presets, Loudness Profile, Theme, module, and file history lists share one
  spacing and appear together on hover or focus.
- The Dock toolbar transport sits on the centre line.

### Fixed

- A dialogue detector that cannot start or stops producing valid results now shows an explicit
  error and leaves dialogue values empty, instead of reporting them as a successful measurement.
- Dialogue detection is aligned to the loudness blocks it gates.
- The Dock Polar vectorscope is drawn in the active Theme's colours instead of the PLVS Dark ones.
- The Polar vectorscope fills its height, and its pair labels sit under the ends of the baseline in
  both the panel and the Dock.
- Lissajous guides no longer run through the pair labels.
- A select menu in the Dock settings editor opens at full size on the first click, including on a
  bottom Dock.

## [0.19.2] - 2026-10-12

### Added

- Dock toolbar opens from an arrow at the right end of the strip, with transport, Clear, Loudness
  Profile, module editing, and Presets laid out like the window header.
- Theme Preview has a **Live / Snapshot** switch for comparing the two data states.

### Changed

- The Dock toolbar no longer appears on hover. It closes on the arrow, Escape, or a click outside
  PLVS, and stays open while an error is showing.
- Integrated, Loudness Range, the Max readouts, and dialogue accumulations now cover the complete
  Live measurement since Start or Clear, independent of **History Length**.
- Changing **History Length** clears the current Live measurement and restarts its clock while
  capture continues. File Mode is unaffected.
- File Mode history covers the complete file, and report results are calculated from the complete
  decoded track rather than the display checkpoints.
- The starter Loudness Profile is now **PLVS Default**: Momentary above −6 LUFS and Short-term above
  −12 LUFS warn in place of the Max rules, and the Loudness Range lower bound is gone.
- Snapshot colours come from shared History Primary and History Secondary Theme roles; Status,
  Frequency, and Intensity palettes use one subtle History treatment.

### Fixed

- On Windows, the Dock strip yields to full-screen video and borderless full-screen games.
- On macOS, Dock controls respond to the first click when switching between the strip, toolbar,
  and editor windows.
- Saving or importing a Preset no longer registers as a change from another PLVS instance.
- Agent Control `loudness-profile` select, create, and delete no longer time out when the stored
  Preset record differs from the rendered state.

## [0.19.1] - 2026-10-10

### Added

- Dock is available on macOS as an always-on-top strip at the top or bottom of the screen, placed
  within the monitor work area.
- **Reserve Screen Space** on macOS moves or shrinks the active application's window away from the
  Dock strip. It requires Accessibility access; without it, Dock remains an overlay.
- Feedback has **View Diagnostics** and **Refresh Diagnostics** to inspect the exact attachment
  before sending. Diagnostics now include a window-state snapshot and a Dock operation timeline
  that can span the previous run.
- Agent Control can inspect, patch, undo, redo, save, and discard the draft of an open Theme or
  Loudness Profile editor through `plvs-cli editor-draft`.
- Agent Control can select and clear a history snapshot by its offset from the newest retained
  sample.

### Fixed

- Dragging the Dock strip's height follows the pointer correctly on scaled displays.
- Dock rows in the Views menu align with adjacent controls.
- PLVS keeps running and logging when the terminal that launched it disconnects its output.
- Resting the pointer on a live chart no longer triggers an extra update per frame.
- Agent Control Dock and Preset commands read the current monitor list on every request, so
  hot-plugged monitors work without a restart.

## [0.19.0] - 2026-10-08

### Added

- Agent Control can inspect and navigate temporary UI surfaces, including Settings, Panel Settings,
  Theme and Loudness Profile editors, and Feedback. Navigation uses a separate UI generation token
  and cannot save, send, confirm, or silently discard a draft.
- Themes can customise the keyboard-only focus ring, reset Core colours together, and restore the
  Interface and Status palettes to their PLVS defaults.

### Changed

- New installations start with an active **Default** Preset and a general-purpose **Default**
  Loudness Profile. The starter layout, panel ranges, Stereo Map mode, and Dock strip are retuned;
  deleted starter items stay deleted unless PLVS is reset to default.
- The built-in Dark and Light themes now share PLVS's semantic data and feedback colours while
  keeping independently tuned neutral surfaces. Theme palette editing and reset actions make their
  current state and consequences clearer.
- Settings, panel controls, dropdowns, dialogs, and Dock editors now use a common control system,
  scale consistently with Interface Size, and reserve focus outlines for keyboard navigation.
- Stereo Map now has one **Grid** setting shared by every mode. Existing settings and Presets enable
  it when any previous per-mode Grid setting was enabled.
- PLVS bundles Inter for interface text and JetBrains Mono for changing numeric readouts, keeping
  typography stable across installations.
- macOS release and private upgrade-candidate packages are now Developer ID signed, Apple-notarized,
  stapled, and verified with Gatekeeper before publication.

### Fixed

- Bounded macOS screen recordings finish reliably instead of racing capture shutdown.
- Tray clicks consistently show, hide, or open the PLVS menu, including the macOS menu commands.
- Narrow panel headers, Preset editing, Stats typography, Spectrum fills, transfer actions, and
  channel-layout controls retain their intended sizing, layering, and interaction feedback.
- Resetting Stats settings no longer applies the reset twice.

### Breaking Changes

- Agent Control's Stereo Map `grid` value is now one boolean instead of an object keyed by mode;
  patches that still send the former object are rejected. Stored settings and Presets migrate
  automatically.

## [0.18.2] - 2026-10-04

### Fixed

- On macOS, starting System playback capture while the selected output is completely idle no longer
  stops after five seconds; PLVS now wakes the device silently before applying its running-stream
  health check.

## [0.18.1] - 2026-10-03

### Fixed

- Sliders on macOS can be clicked and dragged normally again instead of continuing to follow the
  pointer after a click.
- Floating panels, chart axes, and Workspace layout drags now end safely when pointer capture is
  lost or the window loses focus.
- Slider changes are committed correctly when a gesture is interrupted or cancelled.
- On macOS, setting **Surface Opacity** to 0 no longer produces fragmented grey window-shadow
  outlines around Spectrogram content, text, or meter graphics.

## [0.18.0] - 2026-10-01

### Added

- Level Meter **Bar Colors**: keep the default **Gradient**, or switch to **Level Zones**, which
  colour bars by level with a hard change at each threshold. Peak and RMS use adjustable
  **Warning / Critical** thresholds; Momentary and Short-term take their zones from the active
  Loudness Profile's upper limits. The Dock's level strip has the same setting with its own
  thresholds, and Agent Control exposes both.
- Loudness, Spectrum, Spectrogram (3D) and Stereo Map have an optional **Grid**, off by default;
  Stereo Map remembers the choice per mode.
- Vectorscope **Polar Sample** has a **Persistence** setting (0–1000 ms, default 400 ms) for how
  long the sample trail stays visible.
- Stereo Map adds **Energy Fade Strength**, to make quiet frequency bands easier to see, and, in
  Position mode, **Color Blend** for the width of the transition between channel colours.
- Themes can be pasted straight from the clipboard (**Ctrl+V** / **Command+V**, or **Paste** on the
  Theme row in Settings) and always go through the import review first.
- Saved Loudness Profiles, Presets and custom Themes each have their own **Export** action.
  Settings → **Saved Items** imports any shared file type, previews each item as Add, Already in
  your library, or Import as a copy, and offers **Use** / **Apply** once a single item is imported.
- Multiple workbenches now work on macOS: launching PLVS again while a workbench is visible opens
  another one.

### Changed

- The built-in Dark and Light themes are retuned independently, with clearer separation between
  surfaces and scheme-appropriate contrast.
- The Theme editor is reorganised into **Core**, **Palettes** and **Advanced**; Advanced overrides
  stay on Auto until customised and can be searched or reset a section at a time. **Visual Review**
  findings are advisory and never block saving. Fill opacity is now fixed by the app rather than
  stored in Themes.
- The interface is calmer: panels drop their permanent outlines, resize lines appear only on hover
  and while dragging, controls share one hover / focus / disabled style, and panel settings use
  floating dropdown menus with keyboard navigation.
- Moving a panel previews the exact space it will occupy, and an invalid drop shows
  **No Drop Target**.
- Numeric and colour fields commit on Enter or when focus leaves; Escape cancels, and an invalid
  required number restores the previous value instead of becoming zero.
- The Views menu's panel **Opacity** is now **Surface Opacity**: it fades Workspace, panel and Dock
  fills while text, data and controls stay opaque.
- On Windows 11 the system window outline follows the window chrome and is hidden in chromeless
  views.
- Profile, Preset and Theme exports use a stricter portable format. Incomplete or empty items are
  refused rather than silently dropped, device-local state is left out, a Preset bundles the
  custom Loudness Profile it uses, and Preset settings left at their defaults are omitted so earlier
  versions can still import them. Older files remain importable.
- The Settings footer no longer has a **Licenses** button; the notices remain in every package's
  `licenses` folder.

### Fixed

- The Level Meter gradient no longer squeezes into the bar as the level changes, and scale labels
  fade instead of colliding with the readout markers.
- Lines and grids keep their intended weight on scaled displays, and canvases re-render at the right
  density after moving to a monitor with a different scale.
- The 3D Surface Spectrogram's floor and translucent terrain are no longer dimmed, and 3D Lines no
  longer collapses at the 0° and 180° edge-on angles.
- Spectrum and Waveform no longer draw or read out a silence floor (around −180 dB) as a value; the
  hover reading shows "-" instead.
- Where the Spectrum's primary and secondary curves coincide, the primary colour is shown.
- The Windows tray icon follows the taskbar's light or dark mode rather than the PLVS theme.
- Pasting the same Theme again is recognised as already in the library instead of importing a
  duplicate, and pasting no longer triggers a browser clipboard prompt on Windows.
- First run and **Reset PLVS to Default** select the starter Loudness Profile again.
- File dialogs opened from Settings no longer leave its actions unresponsive, and Transport status
  pills keep a stable width as the window resizes.

### Breaking Changes

These affect Agent Control and `plvs-cli` callers; stored settings, Presets and Themes migrate
automatically.

- View Control, `preset describe` and the CLI envelope rename `panelOpacity` to `surfaceOpacity`;
  patches that still send `panelOpacity` are rejected.
- Theme Control create and update documents require `formatVersion: 2` and `semanticsVersion: 1`
  instead of `version: 2`, and use the renamed palette keys (`status.safe`; interface `success`,
  `warning` and `danger`).
- `theme export` returns Theme Pack V2: no `exportedAt`, a required empty `dependencies` list, and
  each item is a portable `plvs-theme` document plus its id. Exporting an empty custom Theme library
  fails with `themeNotExportable` instead of returning `items: []`.

## [0.17.0] - 2026-09-24

### Added

- Multiple workbenches: launch PLVS again to meter another Source. Each workbench keeps its own
  Source, layout, active Preset, Loudness Profile, Theme, window position and Dock state, and is
  named after its Source. Presets, Themes and Loudness Profiles stay in one shared Library.
  Multiple workbenches are qualified on Windows; macOS support is still being verified.
- The system tray's **Workbenches** submenu shows, starts, stops or quits an individual workbench;
  **Quit PLVS** closes the whole set.
- `plvs-cli instances` lists running workbenches; `--instance` or `PLVS_INSTANCE_ID` targets one.
- When two workbenches edit the same Library item, the second save offers **Reload** or **Save as
  Copy** instead of overwriting; open Theme and Loudness Profile editors warn when their saved
  source changed elsewhere.
- The update dialog shows a progress bar while the update downloads.

### Changed

- Open at Login restores the saved set of workbenches; the global Clear shortcut goes to the most
  recently focused workbench.
- Updates, configuration import and Reset first check every workbench for open drafts, stop
  capture and save; a refusal or timeout cancels the operation.
- Settings are now stored per workbench plus a shared Library; existing settings migrate
  automatically on first launch. An interrupted import is rolled back on the next launch.
- Local crash reports include random instance and workspace identifiers.

## [0.16.2] - 2026-09-23

### Fixed

- Source selections in the system tray remain responsive after changing sources or refreshing the
  available application list.

## [0.16.1] - 2026-09-21

### Added

- A complete user guide is now available from the website, covering setup, signal sources, panels,
  workspaces, Loudness Profiles, multichannel use, file analysis, settings, and Agent Control.
- Windows and macOS packages now include third-party notices, a deterministic dependency inventory,
  and the corresponding license texts. The notices are also available from Settings.
- A public Privacy Policy now documents update checks, newsletter subscriptions, optional Feedback
  diagnostics, local-first Crash Reports, service providers, retention, and deletion requests. The
  website, Settings, Feedback, Crash Report, and user guide surfaces link to it.

### Changed

- Source labels and Dock hover tips are now consistent across the main window, Dock, and tray.

### Fixed

- Closing or quitting PLVS now waits for pending settings writes and reports a save failure instead
  of silently losing the most recent changes.
- Restoring window chrome on macOS now resynchronizes the webview with the native window frame.
- The website's Portable download button now recognizes the published ZIP package directly.

## [0.16.0] - 2026-09-17

### Added

- Live capture can isolate one running application on Windows and macOS. Application identities
  survive process restarts; macOS also groups related helper processes and follows changes to the
  application's process set.
- Channel Layout settings now cover standard layouts from mono through 9.1.6, with automatic
  recognition for mono, stereo, LCR, quad, 5.0, 5.1, 7.0, and 7.1. Agent Control, the CLI, and
  exported file reports carry the selected layout and channel roles.
- PLVS can save native panics and fatal React render failures locally, then ask before sending the
  next saved crash report. Feedback diagnostics are also attached only when explicitly selected.
- New installations open in a fitted 1280x800 window with a hand-tuned workspace, a selected
  starter Loudness Profile, and a 56 px top-edge Dock layout.
- The Dock header can switch the active Loudness Profile without leaving Dock mode.

### Changed

- The device picker groups Outputs, Inputs, and Applications into independently collapsible,
  counted sections and scrolls when the source list is long.
- Live capture surfaces stalled streams, dropped audio, and default-output changes with shorter
  notices; routine information notices dismiss automatically.

### Fixed

- Windows Live capture now rebuilds an invalidated WASAPI stream and clears the interrupted
  measurement automatically when endpoint reconfiguration, including a Spatial Sound change,
  invalidates the active device.
- Application capture follows the active output format and reconnects when the selected application
  restarts.
- Multichannel loudness now uses the BS.1770-5 weights for 7.x back-surround channels, True Peak
  Max measures every channel, and unknown layouts are identified consistently instead of being
  mistaken for a standard bed.
- Auto-hide controls remain available while a header popover is open.
- Restored windows retain their intended top edge on macOS and across display-scale changes.
- Stopping Live mode from an error state settles immediately, and Agent Control bounds queued
  commands so a hung request cannot block the channel indefinitely.

## [0.15.4] - 2026-09-12

### Added

- File analysis reports render as Markdown, with an Export menu for saving them or copying them to
  the clipboard.
- File analysis reports record Loudness Profile verdicts.
- Agent Control can request the transport file report and choose its format, including Markdown
  with profile verdicts.
- `plvs-cli` gained `--report-format` for the transport file report.

### Changed

- Active Loudness Profile resolution is shared by the paths that need it.
- Removed the unreachable CLI analyze-batch and Markdown report renderer modules.

### Fixed

- Stereo Map no longer stays empty for a whole file analysis started before the runtime has
  reported a channel count — the first analysis after launch, or after switching to file mode.
- An unmeasured dialogue range is no longer reported as 0.0.
- Agent Control reports an enabled setting whose endpoint is not listening.
- CLI raw export writes are explicit, and `--report-format` rejects unknown values.
- The file report guards unknown formats and copying without a completed analysis.

## [0.15.3] - 2026-09-09

### Added

- Agent Control support on macOS through a private local socket transport.
- Agent Control Visual Capture on macOS, including screenshots and H.264 recordings with optional
  measured-source audio.
- CLI condition waits and completed workflow support.
- A copyable Agent Control prompt starter in Settings.
- Visual capabilities now describe macOS recording-permission requirements.

### Changed

- Generalized visual recording sessions across supported platforms.

### Fixed

- Native Agent Control transports now share consistent message framing.

## [0.15.2] - 2026-09-08

### Added

- Agent Control can export and import the complete Everything configuration through
  `plvs-cli config export` and `plvs-cli config import`; import acknowledges response delivery before
  relaunching PLVS.
- Agent Control can describe, select, create, update, rename, delete, and reorder Loudness Profiles
  through `plvs-cli loudness-profile`, with strict documents, dry-run plans, and revision guards.
- Agent Control can inspect and select Appearance and describe, create, update, rename, duplicate,
  delete, and reorder Themes through `plvs-cli theme`, using strict Theme V2 documents.
- Agent Control can list and inspect the current audio-device inventory and select an exact device
  or Automatic through `plvs-cli device`, with independent hotplug generations and confirmed Live
  restart settlement.
- Agent Control Visual Capture can save rendered Windows screenshots and bounded H.264 MP4
  recordings through `plvs-cli visual`, with optional Live measured-source AAC audio and optional
  system-pointer inclusion (off by default).

### Changed

- Appearance moved from Settings Control to Theme Control. `settings describe`, `settings inspect`,
  and `settings update` no longer expose it, and no compatibility alias is retained.

### Fixed

- Agent Control command-family help now shows only that family's relevant usage.
- Re-importing an exported legacy Preset no longer creates a duplicate when its Off loudness
  profile selection was stored as an omitted field.

## [0.15.1] - 2026-09-06

### Added

- Agent Control can list, export, and import Presets, Themes, and Loudness Profiles through the CLI.

### Changed

- Flattened Agent Control commands by removing the `app` command layer; for example,
  `plvs-cli app inspect` is now `plvs-cli inspect` with no legacy alias.
- Agent Control capabilities now advertise wire operations through `methods` instead of the
  duplicate and misleading `commands` field.

### Fixed

- Large Agent Control responses no longer fail at named-pipe buffer boundaries.
- Library imports wait for every affected store to settle and persist.
- Persistence writes already in flight still finish after an Agent Control settlement timeout.
- A failed `--out` library export keeps the pack recoverable from stdout.
- Imported custom Themes appear immediately in the running app.

## [0.15.0] - 2026-09-06

### Added

- Agent Control on Windows: enable it in Settings to inspect and control the running app through the CLI, including panels, axes, presets, settings, transport, and dock.
- Export and import individual presets, loudness profiles, and themes, with item selection, import review, and bundled preset dependencies.

### Changed

- Finalized the CLI v1 contract with consistent JSON responses, revision handling, and exit codes.
- Windows portable downloads now include the app, CLI, and FFmpeg sidecars in a ZIP.
- Separated whole-configuration transfer from reset in Settings.

### Fixed

- Imported profiles and themes appear immediately without restarting.
- Dismissing the export save dialog preserves the item picker.
- Preset operations recheck open editors before committing changes.
- Capture verification rejects stale or incompatible harnesses and incomplete soak reports.

## [0.14.6] - 2026-09-04

### Added

- Dialogue Detection is now a global setting: the engine is chosen once in Settings instead of per panel, existing per-panel choices are migrated, and changing it clears the running measurement.
- Preset apply, preset save/update, and dock entry are refused while a draft editor is open, so they can no longer discard unsaved editor work. Enforced below the UI, so the popover, dock and tray all report the same reason.

### Changed

- Analysis request caps are gone; panels no longer compete for a limited number of analysis slots.
- A dock preset refused in FILE mode now says why. A platform without dock support still applies the rest of the preset silently.
- Dev builds use their own app identifier, so running from source no longer overwrites the installed app's settings, window geometry and dock state.

### Fixed

- Level Meter: a TP Max or value readout that leaves the axis range is pinned to the edge it left, keeping the real number, its reset click, and an arrow marking the direction.
- Panel settings: a row label's tooltip is no longer clipped by the settings body.
- Settings: the Dialogue Detection row leads with the default engine, and its link icon follows the iconography contract.
- The capture rig refuses to run against a `plvs-cli` older than its own sources, instead of silently verifying stale code.

## [0.14.5] - 2026-09-01

### Added

- UI frame drop observability: the desktop perf rig records dropped UI frames and attributes long animation frames, so a soak run says where the main thread went.

### Changed

- Spectrogram advances its paint window on the 25 Hz visual cadence at the live edge, so the waterfall no longer stutters on the 10 Hz history step. File analysis, stopped capture, history offset, and scrub selection keep the unchanged window.
- Removed the A/C weighting parameter from Spectrum. It had no production caller and always contributed 0 dB.

### Fixed

- Spectrogram's decimation stride rounds up, so the newest end is never truncated and the entering edge no longer shows a black slot that moved with the camera.
- Spectrogram's floor skirt closes the entering and frequency edges instead of the old height ramps, which held the newest 3.8s of a 60s span below its true height.
- Panel settings: every range row sits at the end of its tab. The Level Meter's Level Range and the Spectrogram's Time Range are now orderable at all.

## [0.14.4] - 2026-09-01

### Changed

- Spectrogram's 3D Surface mode now renders through WebGL2, with a closed floor skirt and capture gaps preserved.
- Spectrogram 3D rendering uses a lower-resolution surface and a faster hairline path to reduce GPU cost.
- Stereo Map, Spectrum, and Vectorscope avoid unused history and rendering work.
- Analysis frames and their ticks now share one clock reading.

### Fixed

- Spectrogram 3D Surface cadence stays aligned to the stable sampling grid, removing boundary mismatch and ridge-rebinding jitter.
- Corrected the Surface color lookup layout and gap tolerance.
- Surface mode no longer remains blank when its WebGL canvas initializes late.

## [0.14.3] - 2026-08-31

### Added

- Spectrogram slope tilt: the same per-octave tilt Spectrum has, now on the Spectrogram's own settings row, sorted after Mode and sharing one tooltip with Spectrum's.
- The Dock's spectrogram strip gets a dB Floor control.

### Changed

- Meter frames no longer cross to the interface as JSON text. Spectrum's and Stereo Map's per-band rows now travel as binary sections beside a small JSON envelope, at the width the values actually carry. A production-width frame drops from 131,886 to 36,000 bytes, and the interface spends 0.073 ms decoding one instead of 0.689 - about 38 ms per second of the main thread handed back at the frame rate. `JSON.parse` no longer appears in a renderer profile at all.
- Every panel went through a measured performance pass, and the ones that were doing avoidable work stopped:
  - Spectrogram repaints by sliding the painted image instead of redrawing the whole surface.
  - Stereo Map's four-hour history for one request key drops from 1.29 GiB to 0.81 GiB, stored in twelve bits per value rather than sixteen; the value stays well inside display precision, and the HUD says plainly that it is approximate.
  - Vectorscope builds its live outline into one buffer, redraws its canvases only when their inputs change, and stops decoding a persistence window it never draws.
  - Waveform skips the spectral metrics entirely when neither overlay is on, and finds its spectral window by search rather than by walking the ring.
  - Loudness stops remounting its axis ticks on every update, and starts its history queries at the right index level.
  - Theme tokens resolve once per theme instead of once per frame.
- The band frequency grid is sent once a second and cached by the interface, instead of riding along with every row.

### Fixed

- The Spectrogram's slide window is judged in whole pixels, so a refused slide is counted rather than silently dropping a column.
- The Spectrogram tilt control is restored and reachable from the Dock.

## [0.14.2] - 2026-08-28

### Changed

- Long-session memory: scalar history - loudness, audio snaps, and the waveform and loudness min/max indexes - is stored in packed Float32 columns instead of one object per row. At four-hour retention the scalar layer's live heap drops from ~205 MB to ~13 MB, and the longest GC pause from 40-124 ms to 3.6-5.3 ms.

### Fixed

- File-analysis coverage no longer breaks when a history timestamp is non-finite.

## [0.14.1] - 2026-08-27

### Added

- Linked axis viewports: Spectrum's X, Spectrogram's frequency Y and Stereo Map's X now navigate one shared frequency range, linked by default, with a link toggle on each panel's own Frequency Range row. The three timeline panels share their time viewport the same way. Membership and the shared range persist, and presets carry both.
- Time Range is now a settings row on the three panels that have a time axis, editable as the two numbers written at the ends of the rail - time-ago when live, absolute media time in file mode.
- Spectrum Max Hold: a cumulative per-band maximum drawn as one held outline per curve, in the curve's own color, clearable by clicking the held line. It works in snapshot mode, showing the hold as it stood at the selected row, and the Dock strip holds the spectrum peak too. The old decaying peak envelope stays, renamed Max Decay, and sits beside it.
- Stereo Map's level axis is editable by wheel and drag in Mono Loss and M/S Ratio, not just from the settings panel. Position and Correlation always show their whole range, so their rail stays inert.

### Changed

- Long-running panel histories are packed into chunked storage and freed once no open panel needs them or they age out of the retention window, cutting memory on long sessions.
- Sliders that change an analysis request key - Spectrum speed and tilt, Stereo Map speed - commit on release instead of on every pointer move.

### Fixed

- Idle CPU: a re-render loop in the Dock accessory visibility hook kept every non-docked session in a ~250 Hz render/effect churn, present since v0.10.0. Renderer CPU when idle drops from ~0.57 of a logical core to effectively zero.
- Idle Spectrogram animation polling stopped, and 3D ridge projection no longer allocates per vertex.
- Title-bar drags no longer strand event listeners for the life of the session.
- Level Meter's RMS level range now reaches the keys the meter actually reads.
- Linked frequency settings stay in sync across panels.
- Workspace state is no longer written to storage on every pointer move during a drag.

## [0.14.0] - 2026-08-21

### Added

- Waveform spectral coloring: two independent, opt-in toggles - Frequency Color (dominant frequency selects the hue, spectral tonality controls saturation) and Centroid (a spectral-centroid trace on a logarithmic frequency axis). Workspace and Dock persist their own settings, both default to Off, and the classic waveform stays the default look.
- Theme V2: themes are now authored as six core color roles with everything else derived, with editable palettes, curated Advanced role overrides, undo/redo on the unsaved draft, and inline theme actions plus Add Theme in the Theme Picker.
- Split dividers snap to the midpoint while dragging.
- Frameless header supports a double-click maximize gesture.

### Changed

- Less visual furniture: the Spectrum grid, Waveform zero line, Stereo Map baseline and Loudness grid are gone, and the Vectorscope diagonals are wider. Every remaining grid is painted in the color the theme gives it.
- Focus is consistent: default focus outlines are gone everywhere, replaced by a themed focus ring on every focusable element.
- Theme editor: every Advanced section is collapsed by default, and the Interface palette moved to the end of Palettes.
- Existing custom themes migrate to V2 automatically on load.
- Radii settled on a three-rung ladder; hover and active settled on two states.

### Fixed

- Stereo Map y axis labels no longer overlap on short rails.
- Floating editors scale with Interface Size, and the rule selects fit their labels at any Interface Size.
- Popovers inside the settings sheet stay clickable.
- Corrected the modal scrim and kept the discard confirmations dimmed.

## [0.13.1] - 2026-08-10

### Added

- Loudness Profile editor's rule list is drag-to-reorder, with a ring highlight on the row being dragged.

### Fixed

- Dialogue Integrated no longer shows the same warn color as an actual rule breach when dialogue coverage is too low to judge it; it's now evaluated the moment the engine has a value, the same as Integrated.

## [0.13.0] - 2026-08-05

### Added

- Spectrogram gained a 3D Surface view mode alongside 2D and 3D Ridges, with adjustable height scale, elevation, floor grid, and a dB floor shared with the 2D view.
- Toolbar and Dock highlight the Presets trigger while its popover is open, matching the active-preset highlight.
- Spectrogram settings sliders apply live while dragging, instead of only on release.

### Changed

- Shortcuts/help popover dropped the axis letter chip; axis gestures and range controls are now named after the axis they act on.

### Fixed

- Toolbar Presets icon no longer highlights while dirty, and correctly highlights when a preset is active.
- Dock's module settings accessory no longer inherits the wrong Loudness Profile provider.
- Fullscreen overlay no longer shows a default focus ring.

## [0.12.2] - 2026-07-29

### Fixed

- Presets and Loudness Profile drag-to-reorder now reliably commits the new order instead of sometimes reverting or leaving other views showing a stale list.
- Spectrogram in file mode no longer paints spurious blank gap stripes between frames.
- High-frequency setting changes (e.g. dragging in Presets/Loudness Profile lists) no longer trigger a full-file rewrite on every pointer move.
- Loudness HUD hover tooltip's Momentary/Short-term readouts now match the Stats panel when paused on a snapshot.

## [0.12.1] - 2026-07-28

### Added

- Each panel tab now has its own close control, so a single tab can be closed without hiding every tab in a shared slot.
- Add Module rows in Workspace mode support drag-to-place, dropping a new panel exactly where you release it instead of only at a fixed default split.
- Presets and Loudness Profile lists support drag-to-reorder.

### Changed

- Add Module (Workspace and Dock) now swaps into a picker view instead of opening a nested or floating popover, and wording is unified as "Add Module" in both modes; Dock's Modules editor gained a Reset to defaults control.

### Fixed

- Adding a panel via Add Module now gives it a modest ~30% slice instead of collapsing the existing layout to half the window.
- Dock's flexible-growth modules (Spectrum, Waveform, Spectrogram, Stereo Map) no longer auto-grow past their defined preferred max width.
- Dock preset drag-reorder now syncs to the main window instead of being silently dropped.
- Dock module list icons are now consistently sized with normal mode.

## [0.12.0] - 2026-07-28

### Added

- Stereo Map: a new frequency-domain stereo-analysis panel (Workspace panel and Dock module) showing where each frequency region sits in the stereo field, channel-pair correlation, mono fold-down phase cancellation, and Mid/Side energy dominance, with live capture, file analysis, history, and snapshot support.

### Changed

- Renamed Vectorscope Polar Level's `Peak hold` to `Max hold` and Stereo Map's `Hold` to `Max hold`, matching Vectorscope's always-on running-maximum behavior; renamed Spectrum's `Max hold` to `Max decay` to distinguish its decaying peak from the other two panels' non-decaying hold.
- All panel settings labels now use Title Case.
- Stereo Map rendering and history performance improved (canvas-based curve drawing, chunked hold reconstruction, cached hold summaries).

### Fixed

- Stereo Map no longer shows its mono-only message before capture has started.

## [0.11.3] - 2026-07-25

### Added

- Tray menu now includes a device switcher and preset selection.
- The update dialog shows every version's notes across a multi-release upgrade.

### Fixed

- Tray menu no longer freezes while audio devices load, and now marks the active preset.
- Update dialog heading fits multi-version notes.
- Native right-click menu is suppressed in dock accessory windows.
- Popover panels no longer pre-highlight their first option.

## [0.11.2] - 2026-07-24

### Fixed

- Dock Modules and Presets menus now use the same adaptive, capped width as the header popovers, so long custom module names no longer burst the panel; overflowing names truncate with a clipped-only hover tip.

## [0.11.1] - 2026-07-24

### Changed

- Unified all editor rename forms behind one shared component.
- Unified add/new entry points behind a single AddButton.
- Rule metric order in the profile editor now derives from the Stats panel.

### Fixed

- Long names no longer truncate incorrectly in capped popovers.
- Rename inputs no longer widen w-max list panels.
- Profile editor rule columns align on a shared grid; Reference is folded into the grid to reclaim metric width.
- Clipped metrics now show a tooltip.
- Number fields are sized in ch and settle at metric precision.

## [0.11.0] - 2026-07-23

### Added

- Loudness Profile: a rule-based profile editor (per-metric tolerances, reference line, watched-metric marking) replacing the old single numeric reference, with active-profile status surfaced in Stats, the footer, and the Level Meter TP Max marker, and profiles snapshotted into layout presets.
- History storage keeps an exact min-max summary index so zoomed-out views stay accurate without rescanning raw samples.

### Changed

- Loudness, Spectrum, Spectrogram, Vectorscope, and Waveform history rendering now scale to long capture sessions (chunked storage, binary-search timestamp resolution, ring buffers) instead of scanning or copying the full retained history on every frame.
- Toolbar popovers use tighter adaptive layouts.

### Fixed

- Waveform envelope keeps full vertical resolution and no longer flickers while idle, and preserves non-finite gaps correctly.
- Spectrogram and Spectrum history correctly preserve gap boundaries and retained tail rows.
- Stats metric labels no longer clip descenders.
- Numerous Loudness Profile editing edge cases (blank thresholds, half-typed rules, draft persistence across presets and Dock mode, renaming).

## [0.10.0] - 2026-07-21

### Added

- Vectorscope Polar display modes (Polar Level, Polar Sample) for both the panel and Dock, including click-to-reset Peak hold and Peak hold reconstruction while scrubbing snapshots.
- In-app updater now shows a changelog confirmation dialog before installing and relaunches automatically after install.

### Changed

- Polar Level now reads on a consistent Ozone/PAZ-style scale instead of shrinking whenever Peak hold is enabled.
- Snapshot Peak hold reconstruction uses ~25x less memory on long retention windows.

### Fixed

- Vectorscope pair-label alignment, spacing, and Dock behavior are unified across display modes.
- Snapshot Peak hold no longer shows a look-ahead of future samples.
- Updater release notes stay focused on actual changes.

## [0.9.4] - 2026-07-20

### Added

- CLI commands for probing media tracks and applying opt-in loudness and true-peak quality-control thresholds.
- CLI device listing and richer doctor diagnostics for capture devices, bundled VAD engines, and build capabilities.
- Dialogue-gated CLI analysis with selectable VAD engines, dialogue metrics, reference offsets, and batch-analysis support.
- CLI profile validation, export, and import for managing desktop configuration without launching the UI.

### Changed

- Dock mode is now limited to Windows and disabled on macOS.

### Fixed

- Keyboard shortcuts are captured consistently regardless of the currently focused control.
- Dock accessory windows remain open reliably while moving the pointer between related windows.
- Hidden Dock editors are measured before display, preventing incorrect initial sizing.
- Dock loudness history continues advancing after the retained history ring reaches capacity.

## [0.9.3] - 2026-07-17

### Changed

- Loudness, vectorscope, waveform, and spectrum trace stroke widths are now driven consistently by their theme tokens and rendered at true CSS-pixel widths, instead of some curves scaling incorrectly or ignoring the configured width.

### Fixed

- Window chrome (decorations/shadow) and geometry are now applied in the correct order across Dock, presets, and relaunch, fixing window drift and shadow inconsistencies.
- Dock accessory windows size correctly under Windows Text Size scaling instead of clipping their content.
- Panel settings menu stays within the viewport.
- Update status in Settings now reflects the latest check instead of a stale state.
- Popovers close when the window loses focus.

## [0.9.2] - 2026-07-16

### Fixed

- Restored macOS packaging by aligning the direct `window-vibrancy` dependency with Tauri.
- Kept the Dock AppBar anchored to its original monitor work area when Windows temporarily moves a minimized window offscreen.

## [0.9.1] - 2026-07-16

### Added

- Dock Mode with top and bottom placement, Windows work-area reservation, resizable modules, accessory editors, and preset integration.
- Dock modules for transport, level, loudness, stats, correlation, spectrum, vectorscope, waveform, and spectrogram monitoring.
- `plvs-cli capture` for recording live input into the shared summary metrics JSON contract.
- Small, Default, Large, and Extra Large interface size profiles for normal mode.
- Fractional-octave spectrum smoothing, tracked peak labels, and Max Hold controls.

### Changed

- Standardized normal-mode typography, iconography, and chart-axis geometry on semantic design tokens.
- Made the Settings drawer width and layout adapt to interface size and narrow application windows.
- Renamed Spectrum temporal `Smoothing` to `Speed` and `Peak hold` to `Max hold`.

### Fixed

- Stabilized Dock startup, edge transitions, AppBar reservation, accessory windows, and preset restoration.
- Kept Dock history, waveform, spectrogram, stats, and level displays responsive across module sizes.
- Improved Spectrum peak-label tracking and synchronized octave-smoothing analysis requests.
- Corrected History Length unit labels and optical alignment of panel pin controls.
- Made Windows-only Dock smoke tests platform-independent in Linux release verification.

## [0.9.0] - 2026-07-16

### Added

- Dock Mode with top and bottom placement, Windows work-area reservation, resizable modules, accessory editors, and preset integration.
- Dock modules for transport, level, loudness, stats, correlation, spectrum, vectorscope, waveform, and spectrogram monitoring.
- `plvs-cli capture` for recording live input into the shared summary metrics JSON contract.
- Small, Default, Large, and Extra Large interface size profiles for normal mode.
- Fractional-octave spectrum smoothing, tracked peak labels, and Max Hold controls.

### Changed

- Standardized normal-mode typography, iconography, and chart-axis geometry on semantic design tokens.
- Made the Settings drawer width and layout adapt to interface size and narrow application windows.
- Renamed Spectrum temporal `Smoothing` to `Speed` and `Peak hold` to `Max hold`.

### Fixed

- Stabilized Dock startup, edge transitions, AppBar reservation, accessory windows, and preset restoration.
- Kept Dock history, waveform, spectrogram, stats, and level displays responsive across module sizes.
- Improved Spectrum peak-label tracking and synchronized octave-smoothing analysis requests.
- Corrected History Length unit labels and optical alignment of panel pin controls.

## [0.8.1] - 2026-07-10

### Added

- Vectorscope hold now shows a phosphor-style persistence trace of recent samples instead of a smoothed live trace.

### Fixed

- Loudness history curve no longer freezes once a session exceeds the configured retention window.
- Timeline hover no longer shows Loudness/Waveform values over regions without real data.

## [0.8.0] - 2026-07-10

### Added

- History Length control in System Settings to configure how much history is retained.
- Vectorscope hold-to-slow: holding the plot briefly activates a smoothed trace display.

### Changed

- Loudness history and vectorscope rendering now scale to long capture sessions without degrading frame rate when zoomed out.

### Fixed

- Timeline zoom and live capture now stay aligned with the configured history retention window.
- History rings rebuild immediately when the retention capacity setting changes.

## [0.7.5] - 2026-07-09

### Fixed

- Windows Rust tests no longer panic when pre-expiring `Instant`-based meter timers.
- Vectorscope traces are easier to read during live monitoring.
- Live snapshot timestamps now stay aligned with the active transport session.

## [0.7.4] - 2026-07-09

### Added

- A header notice now surfaces transport errors directly, replacing the removed status broadcast path.

### Changed

- The runtime context value is memoized so meter-frame-rate re-renders no longer cascade to every consumer.

### Fixed

- Clearing peaks and history now also resets the live timestamp origin.

## [0.7.3] - 2026-07-08

### Fixed

- macOS DMG smoke verification now accepts the per-platform agent discovery manifest format.

## [0.7.2] - 2026-07-08

### Fixed

- macOS release builds now use the same `window-vibrancy` version as Tauri, avoiding duplicate symbol failures during DMG packaging.

## [0.7.1] - 2026-07-08

### Changed

- PLVS CLI now ships as a thin forwarder into the main binary, reducing duplicate installer weight.
- Added a size-focused release profile.
- Refactored shared BS.1770 DSP math into reusable gating and filter modules.

### Fixed

- Agent discovery manifest now reports truthful per-platform CLI paths.
- File history selection is clamped to the available sample range.
- Version bumps now regenerate the agent discovery manifest automatically.

## [0.7.0] - 2026-07-08

### Added

- In-app auto-update: check, download, verify, and install updates directly from Settings, backed by signed release artifacts and a published update manifest.
- PLVS CLI: `analyze` (single file), `analyze-batch`, `doctor`, and markdown/JSON report output.
- CLI added to the user PATH via the Windows installer, with a Settings control to add/remove it.
- File-mode analysis report export.

### Changed

- Polished vectorscope correlation marker smoothing.
- Polished file analysis summary and source transport chrome.

### Fixed

- Rejected unexpected bundled executables and slimmed the CLI installer to avoid stray PATH hooks.
- Windows-only Path/PathBuf import gating for the CLI path module.
- Shortened the report export button in file mode.

## [0.6.4] - 2026-07-05

### Added

- RMS mode for the Level Meter panel.
- macOS Glass effect support with a Views switch, settings persistence, and preset capture / apply support.

### Changed

- Polished range slider styling and moved the Glass switch below the Opacity slider.

### Fixed

- Kept macOS vibrancy setup idempotent and macOS-only, with Glass disabled on Windows.
- Corrected transparent window opacity and reduced Acrylic tint interference.

## [0.6.3] - 2026-07-03

### Added

- In-app feedback entry in Settings with a feedback dialog and submission client.
- Docs link in the Settings footer.
- Latest-edge hint on the timeline.

### Changed

- Enhanced vectorscope stereo metrics and aligned the correlation axis styling.
- Polished panel help and the loudness HUD.
- Kept panel resizing local when pinned sizes are active.
- Softened landing-page typography.

### Removed

- Removed vectorscope display toggles.

### Fixed

- Mounted the feedback dialog outside the Settings sheet so it opens correctly.
- Reserved Level Meter TP Max marker axis width.
- Matched Level Meter M / ST sentinel readouts to Stats formatting.

## [0.6.2] - 2026-07-02

### Added

- Level Meter playback max readout with per-metric TP Max reset.
- Landing-site docs entry and newsletter subscribe form.

### Changed

- FireRedVAD is now the default dialogue VAD engine.
- Loudness reference control now lives in Loudness panel settings.
- Landing page visuals, copy, and docs navigation were refreshed.
- Level Meter TP Max marker and readout toggles now default off.

### Fixed

- Disabled the spacebar start / stop shortcut.
- Preset edits now preserve the active preset id and track panel divergence.
- Settings, modules popover, shortcut rows, and small-screen docs navigation were polished.
- Replaced stray native title tooltips with HoverTip.

## [0.6.1] - 2026-06-30

### Changed

- Tightened narrow-panel metric labels in Stats and Level Meter panels.
- Polished Level Meter markers and mode labels.
- Replaced the vectorscope correlation footer with a rail and removed the marker glow.

### Fixed

- Corrected loudness hover guide layer selection.

## [0.6.0] - 2026-06-29

### Added

- File analysis now decodes through a bundled FFmpeg / ffprobe sidecar (replacing Symphonia), with wider file-picker format support.
- Dialogue VAD engine selection — choose among multiple voice-activity-detection adapters for dialogue gating.
- File-list popover gains a stop control and progress indicator; the pill follows the active file and disables analyze during background work.
- Local configuration profiles in settings.
- Trimmed file-mode summary region (filename, metadata, three delivery chips) and a clearer file-list trigger icon.

### Changed

- Optimized request-keyed file analysis; polished the file-analysis summary UI and aligned level-meter axis label styling.
- Greyed-out transport action when it cannot run.

### Fixed

- Preserve history cadence during file analysis — the time axis no longer compresses on large FFmpeg read chunks.
- Stop background analysis from driving the active file's panels.
- Hide FFmpeg sidecars from the file picker, reuse probe metadata, and reject unexpected Windows bundle executables.

## [0.5.3] - 2026-06-27

### Changed

- Close confirmation dialog now uses a more compact layout
- Pinned panel state now uses the PinOff icon instead of accent fill
- Range endpoint labels now use `-` as the separator

### Fixed

- Persist the close dialog "don't ask again" setting reliably
- Preserve dialogue-active state in snapshot playback history
- Scope pinned panel size changes to the nearest matching-direction split

## [0.5.2] - 2026-06-26

### Added

- Interactive zoom/pan axes with adaptive nice-number ticks
- Spectrum hold smoothing
- Chart help moved into panel toolbar
- Refined panel range controls and axis viewport interactions
- Live chart hover probe refresh

### Fixed

- Smooth waveform fullscreen interactions and reduce resize stalls
- Sync package-lock.json version in bump script

## [0.5.1] - 2026-06-21

### Added

- Panel size pinning for workspace panels
- Hide Chrome toggle with native context menu suppression

### Fixed

- Preserve subpixel panel pin sizes
- Bold value marker now hidden when below scale range
- Lower default spectrum display shaping
- Tuned multiresolution spectrum smoothing

## [0.5.0] - 2026-06-25

### Added

- File mode: local audio-file analysis with probe, decode, media-time history, scrub support, and in-memory session history.
- Analysis: per-instance panel controls, request-keyed live results, and over-cap analysis panels.
- Theme: custom themes, theme editor, derived instrument colors, and theme-driven spectrogram colormap.
- Views: opacity control for panels, presets, meter bars, spectrogram canvas, and transparent window support.
- Spectrum: display controls, y-axis range controls, slab-backed visual history, and timestamp-positioned rendering.
- Panels: unified panel settings entry, level meter value marker, and Stats panel abstraction.

### Changed

- UI: renamed Focus View to Views and tightened app chrome, headers, panels, settings, and compact layouts.
- Settings: centralized defaults, persistence, and reusable settings primitives.
- Spectrogram: read history through slab/frozen view interfaces instead of rebuilding arrays per tick.
- File analysis: active source is modeled as a single backend source and shares decode/probe helpers.

### Fixed

- Release: build macOS DMG by limiting transparent-window builder setup to Windows.
- Spectrogram: preserve history across capture restart, align live timeline rendering, and mark missing data inside gaps.
- File mode: keep history selector visible, isolate live/file history, and render panels correctly during file analysis.
- Views: panel opacity now reaches headers, footers, fullscreen state, auto-hide borders, and shell backgrounds consistently.
- Panels: align neighboring axes, preserve per-instance controls, and fix compact/label behavior.
- Persistence: seed custom themes in release builds and ignore minimized persisted window bounds.

## [0.4.0] - 2026-06-18

### Added

- Loudness: replace reference line with over-reference gradient on M/ST curves
- UI: add Focus View controls
- Layout: lower panel drag-resize minimums to reduce stuck feeling
- Release: auto-append bilingual install guide to GitHub Release notes

### Changed

- UI: unify Devices toolbar picker with other popover buttons

### Fixed

- Settings: allow free editing of the loudness reference input
- UI: keep Focus View controls visible during popovers
- UI: allow Focus View frameless window controls

## [0.3.7] - 2026-06-18

### Added

- Presets: settings-managed view snapshots
- Presets: toolbar popover for preset management (moved out of Settings)

### Changed

- Presets: remove Presets block from SettingsPanel (moved to toolbar)
- UI: update icon tooltips

### Fixed

- Presets: clarify rename and active row layout
- UI: restore missing PresetsPopoverContent import in App.jsx
- UI: improve presets popover accessibility
- Engine: reduce retained history memory

## [0.3.6] - 2026-06-17

### Added

- Window: persist window geometry on move/resize
- Window: inject persisted state pre-paint and restore window bounds
- Window: add window-bounds clamp helper with tests
- Persistence: select plugin-store backend under Tauri
- Persistence: add sync-cache plugin-store backend
- Persistence: clean up legacy storage keys on boot
- Persistence: add one-shot legacy-key cleanup helper
- Persistence: add settings/workspace domain stores and exportAll/resetAll
- Persistence: add createDomainStore factory
- Persistence: add localStorage backend

### Changed

- Persistence: single-source panelControls in workspace state
- Persistence: move theme/referenceLufs/channelLabelOverrides to settings domain
- Persistence: move closeAction/windowPinned to settings domain
- Workspace: remove focusId from the state model
- Layout: remove vestigial ratio layout (PanelSet, useLayoutDrag)

### Fixed

- Engine: bound UI frame backlog with ack-based backpressure
- Panel: stabilize updatePanelControls to stop render loop on Start
- Window: restore bounds in physical pixels to stop HiDPI growth
- Window: store windowBounds under its own Rust-owned key

## [0.3.5] - 2026-06-16

### Added

- Waveform: sub-block precision with pixel-decimated envelope rendering
- Waveform: column-indexed hover dBFS with window-based time label
- Waveform: absolute-anchored pixel-width decimation for scroll stability
- Spectrogram: absolute-anchored column-range mapping for anti-flicker
- Loudness: drag-reorder and reset for stats popover
- Loudness: configurable stats metric ordering via panel controls

### Changed

- Waveform: grow envelope from the right like loudness history
- Spectrogram: emit exactly W columns (1:1 pixel) to fully anchor scroll
- Workspace: make all panel bodies non-selectable at the leaf shell

### Fixed

- Vectorscope: hide center dot until capture starts
- Loudness: restore m max / st max / dialogue stats in snapshot mode
- Loudness: prevent text selection while dragging stat rows
- Spectrogram: derive bandCount from newest snap, not oldest visible
- Shell: make app chrome non-selectable at the shell inner container

## [0.3.4] - 2026-06-15

### Added

- Spectrum: M/S + L/R channel overlay with dual-curve display
- Spectrum: peak-hold filled-area rendering (replaces dashed line)
- Spectrum: peak-hold toggle chip in panel header
- Spectrum: combined / L/R / M/S view toggle in panel header
- Spectrum: color-coded hover dB rows in overlay mode
- Spectrum: secondary curve legend and 2-row hover tooltip

### Fixed

- Timeline: stabilize initial history viewport
- Workspace: show panel header chip in fullscreen overlay
- CI: resolve clippy errors on Windows

## [0.3.3] - 2026-06-15

### Added

- Spectrum: multi-resolution PSD bank with crossfaded crossovers
- Spectrum: single-size STFT analyzer producing per-bin PSD
- Spectrum: log-frequency render grid
- Spectrum: drive display from multi-resolution bank with 4.5 dB/oct slope
- Spectrum: calibrate display offset to 0 dBFS reference
- Spectrum: timed peak-hold default (1.5s hold, 8 dB/s fall)
- Spectrum: show note name in spectrum and spectrogram hover

### Fixed

- Audio: reset meters on format restart
- Loudness: tighten value-to-unit gap in stats rows
- Spectrogram: reuse live-frame grid centers for visual ticks
- Spectrum: remove octave smoothing + level fudge for honest, consistent dB
- Spectrum: reference display so full-scale sine reads ~0 dBFS
- Spectrum: pivot display slope at 1 kHz to avoid inflating the curve

## [0.3.2] - 2026-06-13

### Fixed

- Prevent split resize overflow in layout
- Remove refs lint warnings in hooks
- Unify max stats on frame payload in loudness panel
- Reset Silero VAD state on dialogue gating toggle
- Portal hover tips outside scroll containers for better UX
- Reduce stats value size in loudness panel

### Changed

- Documentation updates for dialogue-gated loudness feature and acknowledgements

## [0.3.1] - 2026-06-13

### Added

- Dialogue-gated loudness metering with VAD speech sidechain
- Four dialogue metric rows: Coverage, Range, Avg. Offset, Active Now (with live speaking indicator)
- Hover hints on loudness stats panel rows and picker options
- Unified stats label/unit/hint registry as single source
- HoverTip component for consistent tooltips across the app

### Changed

- Consolidated plvs.ui persistence into one adapter
- Extracted two-timeline reconciliation into resolveSnapshot
- Unified displayed text casing across the app

### Fixed

- Clipped descenders and tight row gap in loudness stats
- Idle channel labels unified to L/R across all panels
- Stats/Layers popover sized to content so labels don't wrap
- Dialogue rows placed after Avg. Dynamics, not mid-list
- Empty placeholder unified to '-' for dialogue coverage/offset
- Build compatibility with tauri-utils (pinned time crate)

### Removed

- Dialogue singing-counts-as-speech footnote hint
- Unwired meter-health and footnote dead code

## [0.3.0] - 2026-06-12

### Added

- Auto channel layout detection with loudness weights for 5.0, 5.1, 7.0, 7.1 surround formats
- Channel label overrides in Settings for custom channel naming
- Refreshable update checks with manual refresh button
- Global keyboard shortcut for Clear action with customizable combo
- Keyboard shortcuts section in Settings
- ShortcutCapture key-recording control for recording custom shortcuts

### Changed

- Removed manual Channel layout setting (now auto-detected from audio stream)
- Settings panel layout improvements (labels and controls on same line for dropdowns)
- Removed Settings title from panel header for cleaner UI

### Fixed

- Channel labels for quad/LCR/5.0 layouts in auto mode
- Global hotkey now freed while recording a new combo
- Clear combos now reject collisions with in-app shortcuts

## [0.2.3] - 2026-06-10

### Added

- System behavior settings (Open at login and Close behavior)
- Automatic theme-aware tray icon switching
- PLVS P lettermark icons replacing placeholder icons

### Changed

- Waveform envelope outline now strokes once to match line weight of other panels
- Landing page hero screenshots updated with new app captures

### Fixed

- Prettier formatting for CI

## [0.2.2] - 2026-06-09

### Performance

- Removed dead meter_history ring buffer and export command from engine
- Stopped storing per-row spectrum/vectorscope SVG paths in intake
- Shared RTA band arrays across history rows for better memory efficiency

## [0.2.1] - 2026-06-09

### Added

- Unified hover HUD for all chart panels (Spectrum, Vectorscope, Spectrogram, Loudness History, Waveform)

### Changed

- README now documents ASIO limitation and WASAPI workaround for DAW users

## [0.2.0] - 2026-06-09

### Added

- Visual history ring buffers at 25Hz for Spectrum and Vectorscope panels, enabling smooth scrubbing playback
- O(1) RingBuffer data structure for efficient visual history storage
- SVG reconstruction helpers for visual history scrubbing
- Loudness history depth extended to 2 hours
- System tray icon with P-shape PNG icon
- HelpPopover tooltip to WaveformPanel
- Visual history support for Spectrum and Vectorscope scrubbing

### Changed

- Time axis and scrub data now use visual history sample counts for better accuracy
- Default workspace preset renamed from "PLVS Full" to "PLVSSW"
- Spectrogram viewport parameters scaled to visual 25Hz units for canvas range

### Fixed

- Spectrogram blank display fixed by using buildRtaBands for visual spectrum bands
- Visual history and chart axes alignment across all panels
- RingBuffer bounds check, zero-capacity guard, and capacity getter
- Loudness/Waveform time axis alignment with Spectrogram
- Waveform zero line and fill using theme grid-line token
- Tray icon StrictMode/race bugs

### Performance

- Spectrum history memory reduced by caching band objects in spectrumDataSnap

## [0.1.6] - 2026-06-05

### Fixed

- WASAPI loopback capture now stays active when no audio is playing by playing a silence stream on Windows. This keeps the loudness history and spectrogram time axis scrolling consistently with the session timer.
- CI builds now correctly gate Windows-specific loopback code behind platform cfg attributes.

### Changed

- README revamped with badges, features overview, quick start guide, and development instructions.

## [0.1.5] - 2026-06-05

### Fixed

- Clear now resets the current measurement window and timer without stopping active capture.
- Release links continue to open in the system browser, and obsolete float-metering remnants were removed from the release path.

## [0.1.4] - 2026-06-05

### Added

- App startup now checks GitHub Releases for newer PLVS versions and surfaces available updates in the footer and Settings.
- Settings now links to the current release notes from the version row.

### Changed

- Settings version information is shown as a compact single-line status: current version, update state, and release link.

### Fixed

- Release links now open through Tauri's system-browser opener instead of relying on WebView link navigation.

## [0.1.3] - 2026-06-04

### Changed

- Loudness history chart traces now distinguish Momentary and Short-term as sibling primary curves using theme-owned color and stroke-width tokens.
- Chart snapshot traces now use a consistent theme-owned snapshot color family across Loudness, Vectorscope, and Spectrum.
- Spectrum live peak overlays now use the live spectrum token instead of consuming snapshot state colors.

### Fixed

- Panel header controls remain visible in all panel sizes so channel, stats, and layer controls are not hidden by narrow panel layouts.
- Snapshot color tests now guard built-in themes against barely distinguishable or inconsistent chart snapshot traces.

## [0.1.2] - 2026-06-04

### Added

- Auto channel layout detection now recognizes mono, stereo, 5.1, and 7.1 streams for loudness routing.
- 7.1 loudness metering now follows the BS.1770 channel weighting path in the backend.
- Spectrum and spectrogram panels now support explicit channel selection from panel header controls, with persisted selections and snapshot metadata.
- Spectrogram history now marks channel changes so captured spectrum views can be interpreted in context.
- Panel header controls now centralize channel selectors and display toggles, including loudness stats visibility and loudness history layer controls.

### Changed

- Panel control state is now captured in workspace presets and restored through the app state path.
- Channel layout settings copy is simplified, and legacy channel preference keys are no longer used.

### Fixed

- Spectrum state now resets when the selected channel changes, avoiding stale spectral history.
- Restored vectorscope and spectrum channel selections are guarded against stale or invalid channel metadata.
- Snapshot mode no longer rewrites live vectorscope selections.
- Peak meters keep multichannel fill bars visible in narrow panels by scaling channel spacing with channel count.
- Peak channel labels are separated from fixed-width live values so changing dB text does not trigger wrapping jitter.
- Help icon and panel control hover states no longer add unintended visual backgrounds.

## [0.1.1] - 2026-06-03

### Added

- 7.1 surround channel layout preset (FL, FR, C, LFE, BL, BR, SL, SR); selectable in Settings alongside the existing 5.1 preset.
- Peak meter now displays ITU channel labels (L, R, C, LFE, Ls, Rs, Lb, Rb) when a layout is explicitly selected in Settings.
- Peak meter shows numbered labels (Ch 1, Ch 2 …) in Auto mode when the channel layout cannot be determined.
- Footer prompt "Multichannel detected (N ch) · Select layout in Settings" appears when a multichannel device is active in Auto mode.
- Peak meter capped at 16 channels; devices beyond that display the first 16 channels.

### Fixed

- macOS: Peak meter now correctly meters multichannel audio (5.1, 7.1) delivered as non-interleaved Core Audio buffers — previously all channel bars showed −∞ due to each channel being forwarded as a separate mono call.

## [0.1.0] - 2026-05-29

### Added

- Landing page now uses real product screenshots for appearance, history, multichannel, and system-audio sections.
- Snapshot scrubbing behavior is covered by a dedicated hook regression test.

### Changed

- Remaining user-facing app and tooling labels now use PLVS branding.
- Tauri debug logging dependency is declared with a supported Cargo configuration while keeping the plugin on debug builds only.

### Fixed

- Audio capture buffer handling is hardened against unbounded growth and dropped-buffer cases.
- Tauri desktop security configuration is tightened for the 0.1.0 release.
- Snapshot scrubbing no longer reads or mutates React refs during render.

## [0.0.18] - 2026-05-29

### Added

- Settings panel now shows the current app version.
- Landing page regression coverage for download fallbacks, mobile layout, release links, and system requirements.

### Changed

- Audio device picker now formats long device labels into a concise two-line display and uses the same formatter for the footer device summary.
- Settings panel now uses a direct LUFS reference value instead of loudness reference profile objects.
- Landing page download links now fall back to GitHub Releases, mobile layout stacks cleanly, and release notification points to GitHub Releases instead of a fake email form.

### Fixed

- Device toolbar icon visual size now matches neighboring toolbar glyphs.
- Clearing the LUFS reference input no longer writes `0`.

## [0.0.16] - 2026-05-19

### Added

- Four new built-in themes: **plvs-light** (warm cream / deep orange), **Phosphor** (CRT phosphor-green on near-black), **Tungsten** (incandescent amber on warm near-black), **Abyss** (bioluminescent cyan × volcanic coral).
- Keyboard shortcut change: pressing 1–6 now toggles fullscreen for that module; pressing the same key again or `Escape` restores the previous layout.

### Changed

- Peak panel: channel labels (name + dB) and **TP MAX** footer now centered within their respective columns; labels auto-hide when the panel is narrower than 220 px (container query).
- Vectorscope panel: **CORRELATION** footer now centered and auto-hides below 220 px.
- Peak panel footer alignment derived from layout structure via CSS `calc()` instead of a hardcoded 5.4 rem magic number.

### Fixed

- Bottom-edge gap appearing after panel resize or window scale.
- Header and footer border colour now uses `border-border` semantic token instead of hardcoded `border-white`.

### Removed

- Float mini-window feature.

## [0.0.15] - 2026-05-16

### Changed

- Header/footer minimal chrome redesign: replaced brand name, device dropdown, preset dropdown, and visibility popover with a compact `StatusPill` (READY / LIVE / SNAP) + `TransportButton` (START / STOP / LIVE) + four icon buttons (Clear, Audio Device, Layout & Modules, Settings) (#110–#118).
- Footer simplified to two context fields only: **DEVICE** and **REF**; removed status text, meter health badge, footnotes, and build version string (#113).
- Audio device selector and module visibility + preset controls now accessed through icon button popovers in the header (#116–#117).
- Session timer tracks elapsed time with a rAF loop (~10 Hz) decoupled from React state; clock displayed inside the status pill, survives window blur/focus (#114).
- Keyboard shortcuts: `Space` start/stop, `Cmd/Ctrl+K` clear, `Cmd/Ctrl+,` open settings (#118).

## [0.0.14] - 2026-05-15

### Added

- Split-tree workspace layout: panels are arranged in a recursive binary split tree (`SplitLayout` + `LeafView` + `SplitDivider`); each leaf holds a tab stack; splits can be horizontal or vertical and are resized via drag dividers (#105–#107).
- `treeUtils.js` — pure tree manipulation helpers (`insertLeaf`, `removeLeaf`, `movTab`, `setSizes`, …) with 325 unit tests (#105).
- `WorkspaceState.tree` reducer with storage format v2, `reducer-tree.test.js` with 316 unit tests; replaces the previous dock-slot reducer (#106).
- Dock+Tabs workspace foundation: `AudioDataContext` (audio state lifted to context, no prop drilling), `WorkspaceContext` + `useReducer` with localStorage persistence (`audiometer:workspace:v1`), `WorkspaceToolbar` (Modules visibility popover + preset dropdown with save-as), keyboard shortcuts 1–6 toggle, Ctrl+1–6 focus, F fullscreen, Esc exit (#93–#103).
- `LoudnessStatsPanel` split out from `LoudnessPanel` as an independent dockable module (#93–#103).
- Spectrogram panel: time axis below the canvas chart using `buildHistoryTimeAxisLabels`, matching the Loudness History X-axis style.

### Changed

- `ActivityBar` replaced by a Modules visibility popover inside `WorkspaceToolbar`; icon bar removed from the layout (#104).
- Tab pill now shows the module icon alongside the module name for visual consistency with the Modules popover.
- Slot highlight shown only while the Modules popover is open, not persistently.
- `MODULE_REGISTRY` `minWidth` / `minHeight` wired into drag-drop size constraints.

### Fixed

- Spectrogram canvas background unified with other panels: Inferno alpha scales with signal level (`t × 255`) so silence is transparent and `bg-muted` shows through, matching the SVG-on-`bg-muted` pattern of Spectrum and Vectorscope panels.
- `MOVE_TAB` reducer: guard against stale leaf path after a single-tab leaf is removed.
- `insertLeaf`: use flex-fill sizes (`0`) instead of fixed `200px` for newly created splits so panes share space proportionally.
- Module area edges aligned flush with header and footer; removed erroneous `max-w-*` constraint that prevented full-width layout.

## [0.0.13] - 2026-05-14

### Added

- Spectrogram panel: full-width waterfall below the 4-panel grid, synchronized zoom/pan/scrub with Loudness History; Inferno colormap, log-frequency Y-axis, `ImageData` rendering (~10 fps cap via data-change guard), resizable height splitter persisted to `localStorage` (#63–#66).
- Design token system documented in `docs/design-tokens.md`: 7-role font scale (`--ui-fs-*`), 6-namespace spacing tokens (`--ui-panel-*`, `--ui-chart-*`, `--ui-metric-*`, `--ui-modal-*`), `--ui-signal-*` meter-colour tokens; tabular-nums applied to all live-changing numeric displays (#67–#75).
- `Meter` trait (`push_pcm` / `reset`) in `dsp/meter.rs`; `LoudnessMeter`, `SpectrumMeter`, `VectorscopeMeter` all implement it; `meter_pipeline` now uses a uniform ctx-push loop (#81).
- `FrameIntake` class owns all live-data rings (`loudnessHist`, `audioSnap`, `corrSnap`, `vectorSnap`, `spectrumSnap`, …); `buildSpectrumDataSnapshot` absorbed into `FrameIntake`; 13 unit tests (#85).
- `PanelSet` component extracts the 4-panel grid from `App.jsx` (`~800 → 637` lines) (#86).
- `resolveDevice` / `buildDeviceStatus` extracted to `lib/audioEngineCommands.js` with 12 unit tests (#84).
- Vitest explicit config (`environment: 'jsdom'`, `globals: true`), `@vitest/coverage-v8`, `test:coverage` script, CI coverage lcov artifact upload (#76).
- Rust unit tests added to `engine/channel_layout.rs`, `dsp/filters.rs`, and `dsp/vectorscope.rs` (22 → 36 tests) (#78).

### Changed

- Design tokens: retire `--ui-color-*` bridge aliases; components now use shadcn tokens directly; `--ui-radius-card` replaced with `var(--radius)` (#67–#75).
- `tauriFrameApply`: parameter count reduced from 18 to 11 via `FrameIntake.pushFrame()` (#85).
- `getCurrentWindow()` moved into `ipc/floatWindowPrefs.js`; IPC seam fully isolated (#82).
- Non-hook utilities (`floatHistorySeed`, `tauriFrameApply`, `resetFloatMeteringState`) moved from `src/hooks/` to `src/lib/`; domain data (`scales`, `loudnessReferenceProfiles`) moved to `src/config/` (#79).

### Fixed

- `aria-describedby={undefined}` added to `SettingsPanel` `<DialogContent>` to clear the Radix accessibility warning (#77).
- Legacy web artifacts (`public/worklets/`, `public/CNAME`, `.nojekyll`) removed from `main` branch (#80).

## [0.0.12] - 2026-05-11

### Added

- Appearance settings: Light / Dark / System toggle and fixed-colour-theme picker with `audiometer-dark` and `audiometer-light` builtins (#53, #54, #56).
- Prettier code formatter with CI enforcement (`npm run format:check`) (#62).
- `SettingsPanel` smoke tests covering system vs fixed appearance branches (#60).

### Changed

- `App.jsx`: capture device list, migration, and default-route preview extracted into `useAudioDevices` hook; shared `buildHistoryTimeAxisLabels` and `usePeakVis` between `App.jsx` and `FloatApp.jsx` (#57).
- `App.jsx` / `FloatApp.jsx`: loudness history viewport, display paths, HUD state, and metrics consolidated into `useLoudnessHistory` hook (#57).
- `LoudnessPanel`: history chart area extracted to standalone `LoudnessHistoryChart` component; panel reduced ~485 → ~210 lines (#61).
- `cpal_backend.rs`: device enumeration and ID resolution moved to `audio/device_enum.rs`; capture file retains only the I/O loop (#61).
- `tauri-plugin-log` gated to debug builds only via `[target.'cfg(debug_assertions)'.dependencies]` (#62).

### Fixed

- `needless_range_loop` clippy errors in `dsp/spectrum.rs` replaced with `enumerate().take().skip()` iterator form.
- `react-hooks/set-state-in-effect` and `react-hooks/purity` ESLint errors in `useLoudnessHistory`.
- `rustfmt` import ordering and function-signature formatting in `audio/device_enum.rs`.

### Documentation

- English README (#58).
- Release workflow reads matching `CHANGELOG.md` section via `scripts/changelog-release-body.mjs` (#58).

## [0.0.11] - 2026-05-11

### Added

- GitHub tracking issues for post-audit work (#57, #58, #59, #60, #61, #62).
- Vitest + `@testing-library/react` coverage for `useSettings` system→fixed theme seeding (#60).

### Changed

- Shared loudness history time-axis label builder (`buildHistoryTimeAxisLabels`) and peak-meter
  visual helper (`usePeakVis`) between `App.jsx` and `FloatApp.jsx`; hoisted static `buildVersion`
  / `STORE_KEY` in `App.jsx` (#57 partial).
- Chart stroke widths, vectorscope halo/opacity, and spectrum inner stroke are driven from builtin
  themes via CSS variables; removed duplicate chart colour blocks from `UI_PREFERENCES` in
  `preferences/data.js` (#59). Vectorscope grid inset follows the active theme in `App` / `FloatApp`.

### Documentation

- Root `CHANGELOG.md` and release-note extraction for tag builds (#58 partial).
