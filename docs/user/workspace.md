# Workspace

The PLVS Default Preset uses a compact left column sized for stereo monitoring, with Level Meter
above Spatial Scope in an even split. Spatial Scope starts with Energy Centers and Frequency Bands
enabled. Waveform and Loudness sit side by side at the top of the wider middle column.
Spectrum, Stereo Map and Vectorscope (Polar Level) start with **Max Hold** set to **Decay**.
Arrange panels into the layout your session needs.

## Multiple workbenches

Multiple workbenches are supported on Windows and macOS. On macOS, launching PLVS again while a
workbench is visible opens another workbench; launching it while all PLVS windows are hidden brings
an existing workbench forward instead.

Choose **New Workbench** in the Tray when you need to meter another Source. It opens a fresh
workbench with its own layout, Stopped with Automatic selected, so its Transport behaves like the first workbench without
starting capture by itself. Press **Start** to meter the default output, or choose another Source
first. It then keeps its own Source, layout, active Preset, active Loudness Profile, Theme, window
position and Dock state. There is no workbench naming or profile-creation step: PLVS uses the
selected Source as the operating-system window and target name, adding `(2)`, `(3)` and so on while
identical Source names are running.

Saved Presets, Themes and Loudness Profiles remain one shared Library, so importing or saving an
item makes it available to every workbench without automatically applying it to their active
measurement.
If another workbench changes a shared list before your reorder or bulk edit is saved, choose
**Reload**. PLVS restores the saved list order and saves compatible item edits. For each item that
both workbenches changed, you can keep the committed version with **Reload** or keep your edit with
**Save as Copy**. Repeat any reorder or bulk removal you still want after reviewing the list.
Other Workspace changes continue to save while the conflict is open.

## Split layout

Drag panel edges to resize, and split or merge panes to change which meters are visible at once.
When moving a panel, PLVS fills the space it will occupy after you release the pointer and labels the
placement direction. Dropping on a panel title adds it as a tab; moving outside a valid panel shows
**No Drop Target** and leaves the layout unchanged.

Each panel header has **Pin Panel Size** and **Fullscreen**. Pin locks the panel at the size it has
when you press it, so resizing the window or dragging neighboring edges leaves it unchanged; press
**Unpin Panel Size** to release it. A pinned panel also locks its slot, so the other tabs in that
slot show it as locked. Fullscreen fills the Workspace with one panel and uses the Theme's Panel
color at the same **Surface Opacity** as in the split layout. Press the exit button in its header or
Escape to return to the split layout. PLVS starts in the split layout on the next launch.
Use the split layout to pin or unpin a panel. Entering and exiting fullscreen preserves its pinned size.

**Close Panel** closes the panel and all its tabs. Use **Close Tab** on a tab to close it individually.

## Panels and presets

The **Panels** menu adds panels, including a second instance of a meter you want to watch two ways
at once. In fullscreen, selecting a panel in **Add Panel** or starting to drag it restores the split
layout. Select a panel to add it on the right, or drag it to choose where it goes. Dropping on the
edge of an unpinned panel divides that panel’s space evenly with the new panel. If you cancel the
drag, the split layout stays open and no panel is added.

When a pinned panel leaves too little room for a panel selected from the list, the header shows a
Status warning. Open Status and choose **Unpin and Add** to release the indicated pin and add the
selected panel, or choose **Dismiss** to keep the layout. Dragging over a pinned panel’s edge shows
**Panel Size Is Pinned**. Releasing there keeps the layout and explains the result in Status.
Dropping on its tab bar still adds a tab.

**Reset Layout** in the **Panels** menu opens a confirmation to restore the default panels,
layout, and panel settings. Removing every panel leaves an empty Workspace that stays empty when
PLVS reopens.
The **Presets** menu saves and switches between whole layouts. To save the current layout as a new
Preset, enter a name at the bottom of the menu and select **Add Preset**. The selected Preset shows as modified
while anything it restores differs from the current layout, and the mark clears as soon as you
return to the same settings.

Workbench windows share the Preset list. When another Workbench updates the selected
Preset, the Presets menu flags the change. Your layout, Dock and Loudness Profile keep
their current settings, even after a restart. Select the Preset again to apply the saved version.
If PLVS uses another monitor because the saved one is unavailable, the Preset in the
Library stays unchanged. That fallback alone does not trigger an update warning.
If you choose **Update Preset** while a newer version exists, **Reload** applies that version,
**Save as Copy** prepares a new name for **Add Preset**, and **Overwrite** replaces the
saved version with your current settings. You can also cancel.
Independent display Presets still receive saved changes. **Follow Desktop** follows the
settings of the connected Workbench.
If another Workbench saves the same Preset during **Update Preset**, PLVS refuses the conflicting update. Review the latest version before trying again.
If PLVS applies a Preset while you are saving or updating one, wait for the layout to settle and try again.
Deleting the selected Preset keeps your current layout and clears the selection.

Hover over a Preset's icons to identify **Update Preset**, **Export**, **Rename**, and **Delete**.
The six-dot handle reorders the list. The same tips are available in the Dock Presets menu.

Locally saved Presets also remember the normal window's position, size, and maximized state.
Applying a Preset prefers the original display if PLVS can identify it, then the display with
the current window, then the primary display. On the original work area at the original scale,
the stored position and size are restored exactly. When the work area or scale changes, a
centered window stays centered and a window against an edge stays at that edge. The window keeps
its logical content size or shrinks to fit the work area. **Update Preset** captures the current
placement, including the display. Older Presets keep their original pixel-based behavior until
updated. Sharesets and other portable Presets carry the layout without window placement.
If PLVS cannot restore a Preset's normal window placement after changing its frame, it attempts to
restore the previously configured frame. Workspace and Dock panel layouts are applied after their
window operations succeed. If a blocking editor opens during those operations, PLVS preserves
your draft and both layouts. Window placement or Dock mode may already have changed. Close the
editor before applying the Preset again.

Toolbar configuration entries such as Loudness Profile, Views, and Presets remain neutral while
closed, even when their configuration is active. Hover and an open menu use the same neutral
background and brighter icon. Inspect the menu for the selected configuration and modified state.
The same convention applies in Dock. Direct feature toggles retain their on/off indication;
Dock window placement and screen reservation are configured in Views.
Both states use the same neutral icon color at rest, without a persistent highlight.

## Status Notices

The top toolbar groups current measurement warnings, operation errors and update state into one
status entry. It names the highest-priority condition and shows a count when several are active.
Hover for a short explanation; click for the full list, including affected readings and available
actions. Click outside or press Escape to close the list. Resolved conditions disappear; the list
is not a notification history. The footer shows Source in Live, plus the active Loudness Profile and Preset in either mode.
**Stop** pauses a Live measurement and **Start** continues it. Integrated loudness, Loudness Range,
the maxima and the dialogue readouts keep accumulating, so a break, or a visit to File Mode, does
not cost the time already measured. Momentary and Short-term readings begin again from the new
audio rather than spanning the pause. Start begins a fresh measurement instead when the Source or
its format changed while stopped, or when the previous capture ended with an error.
These rules also apply if the desktop view reloads while PLVS stays open. A running
measurement keeps its Source and elapsed time across the reload.

During a Live measurement, **Clear** waits for the audio engine to reset the measurement before
clearing the displayed history. After stopping, **Clear** removes the retained history, and the
next **Start** begins a fresh measurement. If clearing the Live measurement fails, the history
stays visible and you can retry **Clear**.
If you stop or switch to File immediately after **Clear**, PLVS checks whether the audio
engine applied the reset. Only readings and audio drops after a successful reset carry over.
Even if you stop before the first screen update, you can review readings already recorded
in Live history. On Linux, switching to another application keeps the previous readings
until the new application has supplied audio, even if you stop before the display updates.

In Dock, the toolbar button in the right control column shows a status icon while closed. Open the
toolbar to see the summary, then click it for the same list in a floating window toward the inside
of the screen. Capture interruptions and failures of enabled dialogue detection show the toolbar
automatically. Channel-layout limits, screen-space reservation failures and update state do not.
Opening Settings from the list opens the Dock Settings window and keeps Dock active.
Toolbar hover tips clear when the toolbar loses focus or hides; reopening it starts with no retained
tip from the previous presentation.
On macOS, button hover tips are available as soon as the Dock toolbar opens, without an initial
click inside it.

An unknown Live channel layout means loudness uses channels 1–2 only until you set a layout in
**Sources → Channels**. Use **Open Channels** in the status list to go there.
This condition and **Audio Dropped** appear in the shared status list rather than inside individual
panels. Metric threshold colors remain attached to their readings.

Live reports dropped audio even when no usable audio reaches the meters. A final count can
arrive when capture stops. Reloading a stopped Workbench restores the drop count even if
the previous capture failed and cannot resume. Resuming the same measurement keeps its
accumulated drop count.
If the device format changes while stopped, the new measurement starts with a fresh count.
During automatic reconnection, the count includes losses from retry attempts until the first
usable frame arrives. It then shows only losses from the successful connection.

On Windows, **Possible Audio Interruption** means Windows reported a break and
the capture timestamps also show a gap. Some audio may be missing. A startup
notice or late delivery alone does not trigger this warning. Live keeps measuring.
Check the device connection and repeat the measurement if the result is critical.
The warning applies to Windows device inputs and continuously active system
loopback capture. It does not monitor individual application streams or Mix.
The event count survives Stop and resume. Clear starts a fresh count.

Use **Dismiss** on **Audio Dropped**, **Possible Audio Interruption** or **Incomplete Mix Measurement** to hide that warning
from the toolbar. If other notices remain, **Status** still shows details of the dismissed warning.
Dismissing the last notice closes **Status** and removes it from the toolbar. PLVS retains readings,
history, and recorded drops.
Another drop, possible interruption or Mix outage brings the relevant warning back. **Clear Measurement** in **Audio
Dropped** does the same thing as the toolbar's **Clear** and starts a fresh measurement.

## Snapshot

All displays following the same Workbench share one Live history cursor. Selecting a moment,
moving the cursor or returning to Live updates that Workbench. Other Workbenches and File
playback keep their own positions. Visiting File Mode leaves your Live Snapshot in place.
If you return immediately and press Start, PLVS waits for the previous capture to
finish stopping before resuming the same measurement. A change to Live settings
that requires a reset still clears the previous measurement.
Switch back to Live Mode to see it again.

Clearing the measurement or turning history off returns all following displays to Live.
If the desktop cannot load a Snapshot, it reports **Snapshot Unavailable**. Select a moment
again to try with the latest history. The notice clears when a Snapshot opens successfully.
If a seek fails while you are returning to Live,
PLVS completes the return unless another display has changed the shared selection.

Click or drag on a Live history chart to inspect a moment. The cursor stays where you placed it,
even between loudness readings or in the newest part of the Waveform. Each panel uses the nearest
available sample for a point reading. Integrated loudness and peak maxima include only measurements
up to the cursor. Playback Max uses the playback history still available in the frozen view.
In Live, this includes brief peaks between loudness updates. In File, seeking backward
reconstructs Playback Max from the measurements up to the selected time.

After a display stall, PLVS tries to restore missed readings from the retained Live history.
If only the newest readings are missing from the display, Snapshot can retrieve them
even when no further Live readings arrive.
Capture continues during recovery. If a reading was never recorded, has expired, or cannot
be loaded in time, a gap may remain. Clear starts a new history.

When you jump to a distant point, Spectrum, Stereo Map and Vectorscope keep the previous Snapshot
visible until the new reading arrives. A longer wait shows **Loading history…** over the previous
reading. Wait for the update before interpreting the new position.

Dragging uses the same frozen history while Live capture continues. Click **Live** to see the
latest measurements again. The Live Snapshot clock shows the same elapsed time for a given
point whether you select it on a chart or through Agent Control. Offsets count back from the end of the frozen history.
An offset of zero selects the latest retained moment. When the Workbench display reloads
during Live capture, it reconnects to the running measurement and restores the selected moment.
A Dock layout change also keeps that selection. Any warning about lost audio remains with
the measurement until you clear it or begin a new measurement.
File analysis uses its recorded media checkpoints, including the final partial visual block.

The default **Live / Snapshot** shortcut (`CmdOrCtrl+2`) freezes the latest retained Live
moment when history exists, or returns an active Snapshot to the Live edge. It does not start or
stop capture. The default **Start / Stop** shortcut (`CmdOrCtrl+1`) changes only the Live
capture lifecycle, so a Snapshot stays selected while capture starts or stops in the background.
Both actions are silent no-ops for a FILE Source; Start / Stop is also a no-op during an in-progress
start or stop, and Live / Snapshot is a no-op before Live history exists.

## Views

The Views menu pares the window down for monitoring: **Always on Top**, **Hide Panel Headers**, **Hide Axes & Labels**,
**Hide Window Frame**, **Auto-hide Controls**, **Surface Opacity**, and **Glass**. The **Dock** selector
below these controls offers **Off**, **Top**, and **Bottom** on Windows and macOS. Surface Opacity changes
the transparency of Workspace and panel fills; text, measurement data, states, focus rings,
controls, and borders remain opaque for legibility. The Dock has its own **Surface Opacity** in Dock
**Views**, which changes only the strip's fill in the same way. Over a full-screen window, lowering
it lets that window show through the gaps between meters.

**Reset View Settings** in the Views header restores the window's display settings after you
confirm beside the icon. Dock position and Dock-specific settings are preserved.

On macOS, setting **Surface Opacity** to 0 also removes the native window shadow. This prevents
AppKit from drawing shadow-shaped outlines around the remaining opaque text and meter graphics;
raising Surface Opacity above 0 restores the normal window shadow.
The slider keeps its latest setting while the system updates the shadow. If applying a change to
the window frame fails, PLVS attempts to restore the previous native frame.

On Windows 11, **Hide Window Frame** also hides the outer system window outline; turning it off restores
the system outline. **Auto-hide Controls** also uses a chromeless window, so the outline stays hidden
while that mode is enabled. Normal windows retain their native shadow in either mode.
Press an empty area of the top toolbar or a panel header to close an open popover
such as Panel Settings or gesture help. You can start dragging the window from the
toolbar in the same press. Dragging a Dock editor window by its title also closes
popovers in that window.

With **Auto-hide Controls** on, move to the top edge for the toolbar or the bottom edge
for the footer. Each bar hides 300 ms after you leave it or the window. An open menu
or a window drag keeps the toolbar visible. Escape shows both bars for three seconds.
Press Escape again during the preview to hide both, even if one has already disappeared.
The LIVE/FILE selector keeps the toolbar visible like other open menus. Editors, menus and
dialogs handle Escape first.

Hover over a control or use Tab to focus it for 300 ms to read its hint where available.
Clipped footer names also reveal their full text on hover or keyboard focus.
For panel gestures and file details, move into the preview within 300 ms to keep it open,
or activate the trigger to pin it immediately. Switching away from PLVS before the preview
opens cancels it. Slider feedback and chart readings are immediate.

When a split panel is too short to fit both the bottom axis and its plot, PLVS temporarily hides
the axes and labels for that plot. Making the panel taller restores them without changing Views.

**Hide Panel Headers** hides each Workspace panel's title, tabs and action row. **Hide Axes & Labels**
hides chart scales and channel/mode labels, including L/R, M/ST and Vector correlation tick numbers.
Readings, Stats metric names, hover information and graph reference geometry remain visible. Both
switches default to Off in Workspace. Dock has no Panel Headers and offers only Hide Axes & Labels,
defaulting to Off. Each surface remembers its annotation choice; switching surfaces does not copy
or reset it. Hidden labels give their space back to the plot.

When tabs do not fit, scroll horizontally over the titles to reach the other tabs.
Press Tab to focus the selected tab. Use Left and
Right to switch tabs, or Home and End to select the first and last tabs.

Panel titles start at the left content edge. Panel icons remain in the Panels and Add Panel menus.
With labels visible, Waveform, Spectrogram, Spectrum and Stereo Map share a fixed label column
width, so stacked plots stay aligned as you zoom. Waveform and Level Meter labels on the left
can use the panel padding and half the gap beside the plot. Numbered channels show only their
number (12 for Ch 12). In Level Meter and Waveform, hover over a label to
see the full name. When the Spectrogram's frequency axis is
zoomed above 10 kHz, it labels whole kilohertz values only (11k, 12k, ...), with fractional
kilohertz labels still available below 10 kHz. A range end such as
10.3k has no label.

## Axis Labels

Axis labels use the same collision rules in the workspace and Dock. Labels are measured at the
current text size, including their positions when tucked against an edge. When space is tight,
lower-priority text is hidden without changing the range, tick positions, grid, or plotted data.
Labels return when space becomes available.

- Peak and RMS dBFS axes prioritize the 0 dB reference, then range endpoints, then intermediate labels.
- LUFS, spectrum amplitude, and frequency axes prioritize endpoints. Frequency labels retain their
  logarithmic positions; zero has no automatic priority on these axes.
- Time axes prioritize the newest end of the visible window, including in Snapshot and reversed views.
- Stereo Map's M/S Ratio and Mono Loss modes prioritize their 0 dB reference.
- Fixed channel labels and correlation labels such as L/R and -1/0/+1 stay together: they show as a
  complete group when it fits and hide together when the panel is too small for all of them.

Live readout markers and loudness target lines keep their existing behavior; their own label
avoidance does not add extra axis ticks.

## Dock

The Dock toolbar offers **Sources** for the same live device, application, and Mix selection as the
normal window. **Settings** opens the same settings controls beside the strip, at the ordinary drawer
width. Theme, Loudness Profile, and Mix editing use a separate draggable window. Open drafts survive
switching between Dock and the normal window. Wait for an in-progress Mix save before entering Dock.
Opening these windows leaves capture and history running. **Views** starts with where the strip sits, **Dock: Off / Top / Bottom**, then **Reserve
Space** and **Above Full Screen** where supported, and ends with how it looks, **Hide Axes & Labels**
and **Surface Opacity**. Select **Off** to restore the normal window. Sources and Views open beside the strip;
opening either does not restart capture. **Reset View Settings** restores Dock's axis labels and
surface opacity after confirmation, keeping its position, space reservation, and full-screen policy.
Panel settings remain accessible through the panel editor.
For Dock and preset problems, open the status entry to see what took effect and what to try next.
Technical errors appear below that guidance. For example, **Dock Height Not Saved** means the
new height is in effect for this session. PLVS restores the last saved height when it restarts.

The toolbar is prepared when Dock starts; its shared panel window is created when first needed.
Returning to the normal window keeps these windows ready for one minute, then releases them. A quick
return to Dock reuses them. Capture, history, and open Theme/Profile drafts remain in the main
application throughout.

On Windows and macOS, Dock parks a slim, always-on-top meter strip against the top or bottom edge of
the screen, so the meters stay visible while you work in another app. A narrow column at the right
end of the strip holds three buttons, top to bottom: Start/Stop (Return to Live during a Snapshot),
the toolbar arrow, and Return to Normal Window (two outward arrows). The buttons are matching rounded chips; Start/Stop is tinted by its state. The arrow points to where the
toolbar opens and flips once it is open. The Dock toolbar lets you clear the session, switch the
Loudness Profile, edit which modules the strip shows, and manage Presets. The expanded toolbar also
shows the normal window's transport pill on the left, with the same elapsed time, Ready/Live/Snapshot
states and Start/Stop/Return to Live actions. Dock supports Live only, so the pill has no source-mode
dropdown. The strip's right-side transport shortcut remains available when the toolbar is closed.
Adjusting the system clock does not change the elapsed Live session time.
Beside the pill, read-only Source, Loudness and Preset names follow the normal footer, including the
unsaved Preset marker. Long names shorten to fit; hover to read the full name. Closing the toolbar
hides this context and the time display. Returning to the normal window preserves capture and history. The
toolbar closes when you click the arrow again, press Escape, or click anywhere outside PLVS; moving
the pointer over the strip never opens or closes it. While PLVS is showing an error, the toolbar
stays open until the error clears. On macOS, controls respond to the first click when switching
between the strip, toolbar, and editor windows, including the arrow that closes the toolbar.
On Linux, Dock is available when PLVS uses an X11 or XWayland window backend and the window manager
supports EWMH Dock windows and screen-space reservation. This includes XWayland in a GNOME Wayland
session. PLVS tries X11/XWayland first by default and falls back to Wayland when it is unavailable.
Native Wayland windows are not supported; the Dock selector is hidden on unsupported
backends. **Reserve Space** uses the system work area, including for native Wayland applications on
GNOME. Reservation requires an outer top or bottom display edge; use overlay mode on interior edges
in vertically stacked monitor layouts. **Above Full Screen** is unavailable on Linux, and full-screen
applications may cover the strip.
An explicit `GDK_BACKEND` setting takes precedence over this default. If Dock is missing because
your environment forces native Wayland, quit PLVS and launch `GDK_BACKEND=x11 plvs` from a terminal.
This changes PLVS's window backend without changing the desktop session and requires XWayland to
be available.
On Windows, the strip can also reserve its screen space so
maximised windows do not cover it. On macOS, it starts as an overlay within the monitor work area,
leaving room for the menu bar and system Dock. Enable **Reserve Space** in Dock **Views**
to automatically move or shrink the active application's window away from the strip. Grant PLVS
**Accessibility** access in System Settings → Privacy & Security, then enable the action again.
Without permission, Dock remains an overlay.

macOS avoidance waits for the window to settle after dragging or resizing. It affects standard,
resizable foreground windows primarily on the Dock's display; full-screen, minimized and unsupported
windows are skipped. An application's minimum window size may prevent avoidance. This feature does
not change the system work area. Full-screen presentation is controlled separately by **Above Full Screen**.
Turning reservation off, hiding Dock or quitting PLVS restores windows that remain where PLVS placed
them. Later user moves are preserved. After an abnormal exit, the next launch attempts guarded
recovery when Accessibility permission is available; unresolved windows retain local recovery data.

On macOS, **Above Full Screen** is on by default. The strip, toolbar and editors can appear over
another application's native full-screen Space without leaving it, including keyboard input in
editors. Clicking outside PLVS closes the toolbar and its editor. The strip overlays the content;
**Reserve Space** does not resize a native full-screen application. The top edge respects the
screen's safe area around a camera notch. Turning **Above Full Screen** off hides Dock in native
full-screen Spaces and restores it on returning to a desktop Space. Borderless windows occupying
a desktop Space remain subject to ordinary overlay behavior.

On Windows, the strip stays above full-screen windows on its display, such as a full-screen video
or a borderless full-screen game, covering an edge of that window. It moves to the very edge of the
display, where the hidden taskbar was, for as long as Windows keeps the taskbar hidden, and moves
back above the taskbar when it returns.
Clicking the meters, the Start / Stop button or the toolbar leaves the full-screen window in place,
and clicking anywhere outside PLVS closes the toolbar and any editor opened from it. Opening an
editor from the toolbar, such as the Source list or Views, may bring the taskbar back; the strip
then moves above it until you return to the full-screen window. A
full-screen window uses the whole display, so **Reserve Space** cannot make it leave room for the
strip. Turn off **Above Full Screen** in Dock **Views** to have the strip step aside for full-screen
windows the way the taskbar does; it returns when that window leaves full screen or another window
comes in front of it. To
watch the meters next to a video in that case, keep the player in a maximised window — with
**Reserve Space** on, it stops at the strip. Games that use exclusive full screen draw over every
window, including the strip.

Hover a Stats
readout or an icon-only Dock action for the same themed explanation shown in the normal workspace.

Dock's module-width and height resize lines stay hidden while idle, appear in Border Color on
hover or keyboard focus, and use Accent while you hold and drag them, matching Workspace split lines.
Drag the strip's inner edge to adjust its height; the outer edge stays anchored to the screen,
and the new height is saved when you release the pointer. Height starts at 150 CSS pixels. The
minimum fits three rows of Stats at the current **Interface Size**: 80 CSS pixels at the default
size, more at larger sizes. When the panels are wider than the screen, the minimum also leaves
room for the horizontal scrollbar. A strip shorter than the new minimum grows to it. The strip can grow up to the current display's available space minus room for the toolbar
and editor.
Oversized heights are fitted again when entering Dock on another display or restoring it.

Dock text follows **Interface Size**, using the same readout and label sizes as the normal
workspace. Resizing the strip changes the available chart space and spacing, not the font size.
Stats labels leave room for descenders, including the “g” in **Dlg Rng** and **Dlg Cov**,
with a normal label line height. The strip reserves enough height for three complete Stats rows, the three centered
controls and their keyboard focus outlines. A horizontal scrollbar adds its actual height.
The toolbar height and panel settings follow Interface Size. Stats adapts its columns and
rows to the available space and text size, with scrolling when all selected readings cannot fit.
Stats automatically reserves enough width for three rows of its selected readings at the current
text size. Stats fills as many readable columns as its width permits, then wraps into additional rows.
Changing Dock height keeps both panel widths and Stats columns stable; it changes the space around
the readings and whether vertical scrolling is needed.
Automatic width measures the selected labels and reserves a stable five-character
numeric column. All cells share the same label and numeric widths. Dialogue Coverage's activity dot
sits inside its row before the label, matching the normal Stats panel, without extending beyond
the column's left edge. Live value changes do not
change column widths. Channel-layout warnings do not take space from the three rows.
Dragging a divider beside Stats sets a manual preference; double-click that divider to restore
automatic sizing. A narrow display can still require vertical scrolling inside Stats.
The default strip places **Stats**, **Loudness**, **Level Meter**, **Spectrum**, **Stereo Map**,
and **Vectorscope** from left to right. Stats starts at 400 CSS pixels and shows all 15 metrics
in three columns and five rows at the default Interface Size. Level Meter starts with its bars
running left to right. Loudness, Level Meter, Spectrum, and Stereo Map share spare space above
their preferred widths, with the widest chart reserved for Spectrum. Vectorscope starts at
180 CSS pixels. Waveform, Spectrogram, and Spatial Scope are available in **Add Panel**.

Time and frequency plots and horizontal Level Meter start with a 180-pixel minimum, increased
for larger axis text. Vertical Level Meter reserves space for each channel's reading, and
Vectorscope reserves its correlation ticks. On short Peak/RMS Level Meters, the 0 dB reference label takes
priority over a nearby range-end label such as +3 so their text does not overlap; the range is unchanged.
Stats in the default layout and automatically sized Stats have priority when space is tight,
but can shrink once other panels reach their minimums. If all minimums exceed the display width,
the panel row scrolls horizontally; the toolbar button stays visible outside that row.

Hover readouts use the same layout rules in Dock and the workspace. They appear above axes with
an opaque background. Short panels arrange fields horizontally and wrap whole readings when
needed. If space is still insufficient, lower-priority details are omitted with an ellipsis;
Waveform reports the number of omitted channels. Text size stays unchanged, and hover readouts
do not introduce their own scrollbar or intercept chart gestures.
Loudness hover readings use the matching Momentary and Short-term trace colors, including their
snapshot colors when inspecting a snapshot.
Spectrum and Stereo Map show Live Decay or Max Hold on one hover line. Each reading and its
unit use the matching curve colour. In a paired Spectrum reading, the shared dB unit uses
the same Annotation colour as the frequency, prefixes, separators and missing values.
Both panels use crosshairs without an extra hover dot.

Dragging a divider starts from the displayed widths and changes only the adjacent pair on screen.
Double-clicking restores the pair's module defaults. Display and text-size changes fit saved
preferences without overwriting them, so returning to a wider display restores the preferred
layout. **Reset Layout** in the **Panels** header opens a confirmation. Confirming restores the
default modules, order, widths, controls, and 150-pixel Dock height while preserving the selected
edge, monitor, and space reservation. Saved layouts and heights otherwise keep their existing values.

Spectrum shares the normal panel's range zoom/pan, press-and-hold smoothing, and Max Hold
contour-click reset. Grid, Peak Markers and hover readouts remain available at every Dock height. X/Y axes follow **Hide Axes & Labels** in Views.

Stereo Map also shares the normal panel's Grid, hover readout, frequency zoom and pan, and
click-to-Snapshot / double-click-to-Live gestures. Its axes and Position channel labels follow **Hide Axes & Labels**. Mono input shows the same explanatory message as the normal panel.

Choose **Panels → Add Panel → Spatial Scope** in the Dock toolbar to add it to the strip. Its
settings offer **Top**, **3D**, **Frequency Bands**, and **Energy Centers**. The Dock instance
keeps its own settings and camera angle, and its speaker labels follow **Hide Axes & Labels**.

Vectorscope can be narrowed to a minimum based on **Interface Size**, reserving readable correlation
ticks when labels are shown, or reference markers and spacing when hidden. Changing Dock height does not change this minimum.
Existing preferred widths are preserved; drag a divider to reclaim unused side space.
Vectorscope uses the normal panel layout at every Dock height: the plot above the correlation
rail, without a separate numeric readout. It shares Lissajous Hold Slow,
Polar Sample persistence, and Polar Level Max Hold with the normal panel. Hold the Lissajous
plot to slow its display. In Live, click the outer edge of the Polar Level fill to clear Max Hold. These gestures do not enter Snapshot.
Both panels display the shared Snapshot selection, and their settings remain independent of
normal workspace instances.
Dock keeps its own layout and panel settings, using the same Spectrum chart and interactions as
the workspace.

Click the Spectrum plot to enter Snapshot. Double-click the plot or use the right control area's
Return to Live action to return to live readings. Snapshot does not open the toolbar automatically.
The snapshot is shared by all Dock panels, and capture continues in the background. Switching between Dock and the normal window preserves the selected snapshot. A view
without retained data at that time shows an empty state instead of falling back to live data.
Loudness, Spectrogram and Waveform share the normal panels' renderers, settings and history
interactions, with X/Y axes controlled by Views. Loudness has no extra Dock readouts. Spectrogram offers 2D
and 3D at every height. Their Time Range is linked to the workspace by default, so switching forms
preserves the window and offset. Unlink Time Range to keep that Dock panel's own range; normal
panels with an unlinked range remain independent. Snapshot selection is shared regardless of linking.

Level Meter uses the same settings and layout in both forms, including Vertical or Horizontal
Orientation. Stats shows each reading on one line, label beside value, at every height. It fills
readable columns across the available width and wraps additional readings into rows; when the
height cannot fit those rows, scroll within Stats to see the remaining readings. No selected
metric is dropped. The separate Timecode module has been removed; transport actions remain in the
right control area, and the timecode is available in the normal window. Saved layouts automatically
discard old Timecode instances.

When several PLVS workbenches use Dock, only one can reserve a particular monitor edge on Windows,
or a particular monitor on macOS.
A second Dock on that same edge remains visible as an overlay and does not disturb the existing
reservation.
Top and bottom edges are independent on Windows. macOS allows one avoidance owner per display,
so two workbenches cannot resize and restore the same application window in competing orders.

The separate update window fits its content height; long release notes scroll.

When an update is available, downloading, ready, or has failed, a dot appears on the toolbar arrow
(red after a failure), and the toolbar shows the state in words beside its tools, for example
**Update Ready · v0.22.0** or **Downloading Update · 45%**. Clicking it opens the details in a
separate window, reusing the normal release notes and confirmation
actions. A failed installation also offers **Download Manually** on the left, while **Cancel** and
**Retry** stay on the right. Closing details keeps Dock active. The toolbar and any open settings editor retain their
state, and the strip keeps its width and height. Returning to the normal window transfers the same
selected update to its normal dialog. If the update window cannot open,
PLVS restores the normal window with the same details or unsaved update preferences.

### Frequency Linking

Dock Spectrum, Spectrogram and Stereo Map share the Workspace frequency range by default.
Their Frequency Range rows offer the same link toggle as ordinary panels. Changes from a linked
panel affect the group even when axes and labels are hidden. Unlinking keeps the visible range;
linking again adopts the shared range. Level and correlation ranges remain independent.

## Persistence

Your layout, presets, and view choices are remembered and restored the next time you open PLVS.
Each workbench restores its last saved normal window placement when reopened. If the workbench
has no saved placement, the active normal Preset can supply it. Applying a Preset restores its
own placement when it has one. Leaving Dock without applying a Preset uses the workbench's last
normal placement. Agent Control's `window move` saves the settled placement before returning
success. The same display adaptations apply after a display is removed or its work area changes.
The system may limit window positioning, for example under native Wayland.
Measurement history is not: each launch starts a new session.
