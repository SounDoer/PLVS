# System Settings

Everything for making PLVS fit into how you work day to day.

In the normal window, opening Settings softly blurs and dims the workbench behind it while the Settings drawer stays
opaque and clear.
The drawer keeps a single border along its inner edge against the workbench. Floating menus and
dialogs retain their full outlines and shadows.

In Dock, **Settings** in the expanded toolbar opens the same controls in a separate window without
leaving Dock or restarting capture. Its width follows the same Interface Size setting as the normal
drawer. After closing, its window stays ready for one minute after pending operations finish, then
releases its resources. Reopening within that minute reuses it. Saved Items export uses that window. Theme and Loudness Profile editors and Feedback open in
a separate, draggable authoring window with their ordinary rounded surfaces and content sizes.
The authoring window opens next to the Dock toolbar at its current height. Dragging it sets the
position shared by authoring windows until PLVS restarts.
If a Dock Settings action times out, reopen Settings to check its current state before retrying.
Closing an authoring flow destroys its native window after the existing save/cancel decision settles.
In both modes, Theme and Loudness Profile editors keep short pages compact and limit long pages to
600 CSS pixels or 80% of the available height, whichever is smaller. Available height means the
application viewport in the normal window and the editor's monitor in Dock. Long content scrolls
inside the editor while its title, tabs, and Save / Cancel controls remain visible.
In both modes, opening Theme Preview temporarily hides the Theme editor without dimming the
background. Closing Preview restores the editor with its draft, selected page, scroll position, and
position intact. In Dock, Preview temporarily expands the same authoring window and closing it
restores the editor's window bounds; it adds no extra WebView. Preview remains modal. Unsaved-change
confirmation dialogs retain their usual dimming.
Scroll restoration also waits for the Dock window to finish returning from Preview size, including
when the editor was scrolled to the end of a long page.
Switching between Dock and the normal window preserves the open editor, unsaved draft, and Theme
Preview. Clicking another application leaves authoring open; Close or Escape uses the
current surface's normal close or cancel rules, including unsaved-draft confirmation. Updates and
import review use their existing accessories, temporarily hiding Settings until the flow finishes.
**Quick Tour** asks before returning to the normal window.

## Control feedback

Settings rows move their controls below the label when the text and controls need more room.

Most dialogs open without highlighting a control. Press Tab to reach the first available
control or Shift+Tab to reach the last. Some prompts focus a safe action such as **Cancel**
or **Deny** immediately. A name field can also take focus so you can start typing.

Ordinary dropdowns and setting fields are transparent with hidden borders at rest. Hovering shows
a contrasting neutral background without revealing the border. Opening, editing, or using
keyboard focus adds the border. A focus ring appears around the focused control only while you move
between controls with Tab; shortcuts and pointer use never show it. Single- and multi-choice checks use the
accent color. Expanded dropdown options use the same neutral highlight for pointer and keyboard
navigation. Disabled controls use the standard arrow pointer. Dark / Light selection in the Theme Editor uses a neutral selected background.

To read a control's tooltip, hover with a mouse or trackpad or move focus to it with Tab.
Touching the screen dismisses these tips. Sliders still show values during adjustment.

Settings-page transfer actions such as Export and Import use the same transparent base and neutral
hover feedback as toolbar actions. The final confirmation action inside a dialog remains filled.

Switch thumbs gain a subtle border on hover or keyboard focus. Slider thumbs use a neutral
hover fill and an accent fill while dragging or holding an adjustment key. Sliders without an
adjacent value show a value tooltip during hover, focus, and dragging; those with a visible value
do not duplicate it. Disabled controls are dimmed and do not show interaction feedback.

Numeric and color text fields commit on Enter or when focus leaves. Escape cancels the draft.
Invalid required numeric entries restore the valid value rather than becoming zero. Loudness
Profile rule fields retain their special empty value, meaning the bound is not judged. Color
picker gestures and sliders still preview immediately, except analysis parameters that commit
when adjustment finishes.

## Remote Display

On macOS or Windows 10/11 (x64), open **PLVS Remote** on an iPhone or iPad.
On the computer, exit Dock mode and open **Settings** in the Workbench you want to share.
Find **Remote Display**, **Web Display** and **Hardware Display** together after
**Agent Control** and before **Saved Items**. Choose the gear beside **Remote Display**
to open **Remote Display Settings**. You can set **Connection** before enabling sharing.
**Enable** and the switch in Settings control the same Workbench. Changes take effect
immediately. Closing the dialog leaves sharing as you set it.

- **Auto** (default) allows USB and Wi-Fi. A cable takes priority when available.
- **USB Only** keeps the cable connection and disables wireless access, discovery and
  QR pairing for this Workbench. Unplugging disconnects the device even with Wi-Fi on.

Sharing starts off. Each Workbench remembers both settings on restart.
If PLVS cannot open saved pairings, the switch still shows your saved choice.
If sharing is on, PLVS retries even with Settings closed. Paired devices can
reconnect when access returns. Turn sharing off to stop automatic retries.

Stable, preview and dev apps have independent settings and pairings. Pair each app separately.
The computer appears under its system name with **· Preview** or **· Dev** where applicable.
A name you set in Remote takes precedence. Updating the same app preserves its pairings.
If a connection asks for an update, update the indicated app and try again.
Desktop and Remote version numbers can differ.

Use your own devices and a trusted network. The paired device can see
the meters, visible history, audio source, Loudness Profile and Preset names.
File mode shares a read-only summary with the file name, media details, warnings
and whole-file results. The file path and audio file stay on the computer.

**Pairing grants Live control** on each supported connection, including existing
pairings. The device can start, stop and clear Live measurements and return
from a Snapshot to Live. Clear resets the Workbench measurement. Only the desktop
can switch between Live and File, select a history position or manage files.
Use Web Display for a read-only guest.

In **Auto**, a spinner beside **Enable** means PLVS is checking the local network.
Choose the QR icon there to pair over Wi-Fi. If wireless pairing is unavailable,
the icon explains the network requirement. You can also plug in a USB data cable
directly. Warnings below the dialog title explain which connections are available.

- **Wi-Fi (Windows and Mac)**. Connect the phone or tablet to Wi-Fi on the
  same trusted IPv4 network as the computer. The computer can use Ethernet.
  Choose **Pair Using QR Code** on the computer. The popover shows only the
  code. In PLVS Remote, tap **Scan QR Code** and scan it within two minutes.
  Allow camera and local network access. Keep the code private. Closing the
  code or its settings dialog, or losing access to saved pairings, cancels the invitation.
  If pairing is interrupted after a scan, PLVS closes the scanned code
  when it detects the disconnect or confirmation times out. Scan a fresh
  code to try again. If you already opened a new code, it stays open.
  If PLVS cannot save a new pairing or update a paired device's name,
  the scanned code expires immediately. For a new pairing, open a fresh
  code and scan again once access returns.
- **USB (Windows and Mac)**. Unlock the device, open PLVS Remote and connect
  one iPhone or iPad using a data cable. Only trust a computer you control.
  If Remote already knows another computer, tap **Pair Using USB** in Remote.
  Click **Allow** in PLVS only for a device you recognize. If you close Remote
  before approving, reopen it to request pairing again.
  After **Deny**, unplug the cable, tap **Pair Using USB** in Remote, then
  reconnect the cable to request approval again.

**Windows USB setup** is optional. If USB already works, plug in directly.
While Remote Display is on, PLVS checks for Apple support locally. If your
device needs setup, **USB Connection** opens automatically after a few seconds,
even with Settings closed. Choose **Set Up USB** in the warning to reopen the guide
while setup is needed. The link stays available if a settings change fails.
The guide closes when PLVS asks you to approve a device or a USB connection starts.

- If **Install** appears, review the component and download size. Choose
  **Install** only if you have permission to install software on this PC.
  Confirm **Set Up USB Connection** in the native prompt to let WinGet
  download Apple Mobile Device Support (about 40 MB) over the internet.
  This installs a background service and may add drivers. Review the Apple
  license and the Windows administrator prompt yourself. Cancel to keep
  using Wi-Fi without setup. If another Workbench is already setting up USB,
  finish there first.
- **USB Connection** shows progress and switches to cable instructions
  when the service is ready. If setup fails, choose **Try Again** or follow
  the **Apple Devices in Microsoft Store** link if offered and permitted.
  If WinGet is unavailable, use Apple Devices directly.
- If Apple software is already installed, follow the guidance for that
  installation. Open Apple Devices or iTunes and check that it recognizes
  your device. If the Apple service is unavailable, contact your administrator.
  PLVS does not replace or upgrade an existing installation.
- If **Setting up USB…** appears, keep the device connected. Windows may
  take a moment to load its USB driver. After about a minute with the Apple
  service running and the driver still missing, **Open Windows
  Update** takes you to Windows Settings. Check for Apple driver updates and
  reconnect the device. PLVS does not start an update. If you connect a
  second device, the guide pauses until only one remains. If you closed the guide for the
  first device, it stays closed when you unplug the second. Detection continues.

PLVS keeps checking for USB support. You can close the Apple Devices
window once its background service is running. The photo access prompt
alone does not establish trust. USB setup and device pairing are separate.

Pair each device once per desktop app. Paired devices appear
in **Remote Display Settings** even when disconnected. Hover over a shortened
device name to see the full name. Once connected, each device shows **USB**
or **Wi-Fi** on its own row. Screen readers announce the number
of connected devices. Pairing checks the device in the current
Workbench. All Workbenches in that app share this list. Hover over a checkbox or focus it
with Tab to see how changing the assignment will affect this Workbench. Check a device
marked **Other Workbench** to move it here, or uncheck it to keep it paired
and **Unassigned**. Use **Rename Device** to change the label across Workbenches. Clear the label
to restore the device name. If two Workbenches edit the same label, the first
save wins. Check the new name before trying again. The **Forget Device**
dialog follows the current name of the selected device.
Duplicate names are numbered. Hover over a shortened
name or focus it with Tab to see the full name. A pairing from
the single-device build goes to the first Workbench that enables sharing.

Several devices can view the same Workbench at once. Each has the same Live
controls and its own layout choice. All see the same measurement and Snapshot
position. While one Remote's Live action is running, PLVS refuses new Live
actions from other Remotes in that Workbench, even if the first device
disconnects or moves to another Workbench. Check the current state before
trying again.

Windows uses Wi-Fi pairing without Apple Devices, iTunes or a separate Bonjour
installation. If Windows Firewall prompts you, allow the PLVS app only on a trusted
private network. PLVS picks one active physical Ethernet or Wi-Fi adapter.
A VPN or virtual adapter alone will not enable wireless sharing. **Offline**
on a device row means the assigned device is disconnected. You can still forget
it. In **Auto**, the app prefers USB and can resume over Wi-Fi when unplugged.

After a network change or wake, PLVS checks the connection and keeps your
pairing and selected view. A paired Remote may briefly wait while the network
recovers. With the same IP address, PLVS tries to reuse the previous port
while sharing stays on. A pairing code that was open closes when the
connection changes. Open a fresh code to finish pairing. Turn off sharing
before moving to an untrusted network. After sleep, start Live manually.

Remote tries the saved address and local service discovery. If sharing stops
or the assigned Workbench closes, the device waits for it to return. Restarting
or disconnecting keeps the assignment. If the devices cannot connect, check that
both can reach each other on the same network. Check local network permission
on the phone or tablet, VPN settings and firewall access on the computer.
Direct QR pairing still works when only service discovery is unavailable.
If the saved address has also changed, scan a fresh code from the assigned
Workbench. A saved pairing keeps its assignment when scanned again.

PLVS Remote remembers several computers. On launch it prefers a paired USB
connection, then the last computer if available, then the only available
computer. Choose one if several remain. After a drop it retries the selected
computer only. Disconnect to pick a different computer, rename it or forget
it. Use **Pair Using USB** to add another computer by cable.

Choose **Follow Desktop** or a saved Preset in the app. PLVS remembers this
choice for each device and Workbench on this computer. The first connection
and a missing Preset on restore use **Follow Desktop**. If a desktop editor
blocks Preset changes on reconnect, the device temporarily follows the desktop.
Closing the editor restores the saved Preset if it is still available.
Deleting a Preset during a session keeps its current layout as **Custom**.
Drag a divider, switch tabs or enlarge a panel locally. These changes leave
the desktop layout, transport and saved Presets untouched. The Footer shows
the connection before Source.
Auto-hide Controls follows Desktop or the chosen Preset. Tap unused space to
reveal the bars briefly. As on Desktop, the toolbar overlays the top of File
Summary without moving the plots. The full summary is visible again when
the toolbar hides. Disconnect leaves the measurement running and keeps the pairing.

Turning off **Remote Display** pauses sharing for this Workbench. You can still
rename or forget a device while sharing is off. **Forget Device** revokes access
across all Workbenches in this app. Other devices keep their pairings. Choose **Forget Desktop**
in the app before pairing again (**Forget Mac** in earlier builds). Web Display
links are separate.

## Web Display

Web Display starts off each time you open a Workbench. To share its meters with a phone,
tablet or computer, open **Settings** in that Workbench and turn on **Web Display**.
The browser tab shows the PLVS icon and the title **PLVS Web Display**.
PLVS serves the view directly to the browser. It does not stream audio or send the source file.
Select the QR icon to scan the code or use the copy icon to share the browser link. Press Esc
or click outside the code to hide it while sharing continues. Up to four browser tabs
can watch each Workbench at once. Extra tabs wait for a free slot and retry automatically.
The computer and browser need a route to each other on a private IPv4 network.

**Use a trusted network only.** The link and readings travel unencrypted. Anyone on the network
with the link can view this Workbench and forward the link. A person monitoring the traffic could
also see it. Only share material you have permission to show.

Viewers see all tabs in the shared layout, including custom titles, channel labels, readings,
Hold values and the history covered by each chart. Custom colors are shared while your
custom theme name stays on the computer. Switching tabs, inspecting a reading or
enlarging a panel stays local to that browser. If you enter Snapshot, move through history,
change the layout or switch to File, viewers follow. They cannot control the Workbench.

The Header follows the desktop's mode, clock and status. The Footer shows the same
Source, Loudness Profile and Preset names, including any custom names. In File mode
the Live source disappears. File Summary shows the file name, media details,
warnings and whole-file results. Check these names before sharing.

**Auto-hide Controls** hides the Header and Footer. Move the pointer to the top or
bottom edge, tap an edge or press Tab to reveal them temporarily. File Summary stays
visible. On supported browsers, **Enter Fullscreen** fills the screen with the page.
Use **Exit Fullscreen** to return. Both actions affect only that browser.
If the browser hides the fullscreen button, you can still use **Enlarge Panel**
to fill the available page with one panel.

Live Snapshot uses the same history colors as the desktop. If PLVS releases a file's
browsing history, viewers see the same status message. Use **Restore History** on
the desktop to bring the panels back.

When you enter the Dock, viewers keep the full Workspace layout and its last measured
pin proportions. If you start in the Dock, viewers see the saved split proportions
until you open the Workspace for the first time. Once the charts have filled in,
they should stay steady when you stop Live or leave a completed file open.

Web Display follows the Workspace settings for **Hide Panel Headers** and
**Hide Axes & Labels**, even while the host uses the Dock. To reveal a hidden
header, move the pointer to the top edge of the panel, tap that edge, or press Tab
to focus a header control. The header floats over the chart. It hides again
when the pointer leaves, after three seconds on touch, or when keyboard focus moves on.

If a panel says **Panel Too Small** or its tabs do not fit, use **Enlarge Panel**
to give it the full Workspace. Use **Restore Layout** or press Esc to return.
Hover over the button or focus it with Tab to see its label. Tapping the button
switches layouts without opening a tooltip.
When a tab has focus, Left and Right switch tabs. Home and End select the first
and last tabs.

When a viewer joins or reconnects, the newest readings appear first. Older points in the
visible charts fill in while Live updates continue for everyone. With **History Length**
set to **Off**, viewers can still see the rolling Live charts, including up to one minute
of visible data from before they joined. PLVS does not record this interval for Snapshot.

When a viewer falls behind, PLVS slows updates to that browser. Meters may skip ahead
as the connection recovers. Missing points still in the visible history fill in
automatically. Other viewers keep receiving updates. After a disconnect or 12 seconds
without an update, the page hides old readings and reconnects automatically.
Choose **Retry** to start a fresh attempt even if the automatic retry is still waiting.
The page restores local tab choices and enlargement when the same session and panels
return, even if the desktop reordered the tabs while the browser was disconnected.

If a viewer cannot join, see [Web Display troubleshooting](troubleshooting.md#web-display).
If a viewer repeatedly reconnects, check the PLVS log for **Web Display disconnect**.
Each entry shows why the connection ended, how long it lasted and the slowest data
write. **deferred_updates** counts updates the host postponed because the viewer's
queue was full. The count alone cannot identify the cause of a delay.

Stable and Preview never request browser performance reports. For a local performance
test, launch the dev app with `PLVS_WEB_DISPLAY_STATS=1` before enabling sharing.
With this option, each foreground viewer sends timing and count totals to the
sharing Mac or PC every five seconds over the existing unencrypted connection.
The dev log labels each connection by number. Reports exclude audio, meter
readings, device names, addresses and invitation links. Tell viewers before
testing. Quit and launch without the option to return to the default.

Compare **Web Display page** entries during Live. **received** counts data
messages. **updates** counts browser refresh callbacks with at least one newly
committed view. A quiet or frozen view can have few updates. A busy browser
can delay both message handling and refresh callbacks.

Sharing continues when you minimize or hide the Workbench, even after you stop Live.
On macOS, Live updates can become less smooth in the background. Restore the
Workbench window for smoother updates.

Turn off **Web Display** to disconnect everyone and retire the link. Sharing ends
when the Workbench exits. Start again for a fresh link if the old one was forwarded
or the network changed. Stopping cannot remove copies a viewer already saved.

## Hardware Display

**Hardware Display** connects a compatible USB screen running PLVS Firmware.
It starts off. PLVS scans for these displays only while the setting is on.
Choose a **Device** and, when several are running, a **Workbench**. The first
connection uses Main and **Follow Desktop**.
When you unplug the selected display and leave just one previously selected
screen connected, PLVS [switches to that screen](hardware-display.md#switch-between-displays)
after about two seconds.

Use **Preset** to choose what this screen shows.

- **Follow Desktop** mirrors the Workbench's current layout, Loudness Profile and
  panel Holds. In Live, clearing a panel's Hold on Desktop clears it on the screen too.
- A saved **Preset** gives the device its own layout, active tabs, supported axis
  ranges and Loudness Profile. Theme and Interface Size still follow Desktop.
  Supported P4 displays use the desktop text sizes in display pixels. Interface Size
  also adjusts the space for axis labels. The Header
  pairs Start, Stop and Live with their desktop icons. Channel names use the Theme’s annotation
  color. Axis ticks and Stats units use the secondary text color.
  Edit the Preset on Desktop and save it to update the screen. Deleting the
  Preset leaves the last layout on the screen as **Unsaved Layout**. Choose
  another Preset or Follow Desktop to replace it.

Both choices share the Workbench's measurement, Transport and Snapshot position.
In File mode, choose the file and move through it on Desktop. Changing the screen
layout keeps the current analysis. An independent Preset uses its own Spectrum
range and tilt for Peak Markers. Spectrum, Stereo Map and Polar Level Max Hold
include earlier recorded peaks even when you connect after analysis. Selecting
a time shows Hold through that point. You can switch Hold off and on without
losing peaks. Manual clearing is available only in Live. Missing data stays blank.

When Dialogue Detection is off for the displayed Live source or file, compatible
USB displays show **Off** for the four dialogue metrics in Stats. Older firmware
shows **—**. Silence alone does not turn detection off.

On the opaque display, translucent panels blend with the theme background.
Compatible USB displays mark estimated Live Stats readings with **≈**, just like
Desktop and Web Display. Older displays show **—** until the estimate settles.
Both keep the selected Loudness Profile's status color.

Loudness, Waveform and 2D Spectrogram choose time labels to fit the screen.
The interval can differ from Desktop when the plots have different sizes.
Spatial Scope keeps the plot clear when frequency data is missing. Only the
Frequency Bands shading disappears.

An independent screen keeps compatible Hold peaks when you reconnect USB or
turn Hardware Display off and on during the same measurement. At Stop, the screen
and Desktop share the same Live Stats readings. Each keeps its own Loudness
Profile for warnings. Stopping and resuming the same measurement keeps
the charts visible. When you reconnect after Stop, PLVS can show the Workbench's
last levels, elapsed time and Loudness chart while the screen's history loads.
PLVS stops work needed only by that screen while it is disconnected. A measurement
reset or a different Workbench clears the old peaks.

PLVS remembers your choice when the screen reconnects. Closing the selected
Workbench leaves the display waiting. Choose a running Workbench in Settings to
resume. Hiding or minimizing the window keeps the Workbench running.

Use the LCD V2 boards with PLVS Firmware. Connect **Guition ESP32-P4 7"** to
its HS USB-C port or **Guition ESP32-P4 10.1"** to its middle USB-C port.
Hover over the device name to see its USB serial number. If two displays have
the same model name, **Device** adds the end of each serial number to tell them
apart. If those endings match, it shows both full serial numbers.

Under **Display**, use **Turn Display Off** or **Wake Display** without
stopping measurement. Under **Firmware**, use **Check** or **View Update**.
PLVS asks before installing. See [Hardware Display](hardware-display.md)
for supported models, USB setup, updates, first installation and recovery.

When troubleshooting a disconnect, look for `current boot reason` in the PLVS connection
log. It describes the display's most recent startup. If USB reconnects without a restart,
the reason stays the same and the frame count continues. Older firmware may show `not reported`.

On Guition, horizontal Live traces in Loudness, Waveform and the 2D Spectrogram
move in whole pixels. A shorter time window makes each pixel cover less time,
so the trace can move more often.

## Startup and closing

**Open at Login** launches PLVS when you sign in. It is one shared preference when several
workbenches are open; the current coordinator owns the operating-system registration and restores
the saved workbench set. If a change fails to save, Settings shows an error and PLVS restores the
saved login setting. If PLVS cannot read or apply **Open at Login** at startup, **Retry** checks
the system setting and reapplies the saved preference when one exists. **Close Behavior** chooses whether closing the window keeps PLVS running in the system tray or quits it.
With **Ask Each Time**, **Close PLVS?** opens when you close the window. **Close Action** chooses
**Quit** or **Minimize to Tray** for that close, and the main button shows the selected action.
Turn on **Remember This Choice** and confirm to save the action as **Close Behavior** in Settings.
Before either action, PLVS finishes saving pending settings. If saving fails, the window stays open
and offers **Retry** or **Cancel**.
If PLVS cannot hide or quit the window after saving, the close dialog offers the same retry.
Quitting waits for capture and File cancellation to settle before checking whether measurement is
still active. A completed stop does not require a second Quit; a newly started measurement blocks exit.

Quitting one workbench while another remains open removes the closed workbench and its local
workspace state. Even with **Quit** remembered, the selected Workbench asks for
confirmation. **Save as Preset…** lets you name the current layout before **Save and Quit**.
Cancel keeps the Workbench open. Minimize to Tray keeps it running. Use **Quit PLVS** to
restore all open Workbenches together on your next launch.
Quitting the last window keeps its workspace for the next launch. A crash also keeps the
workspace available for restoration.
An open draft blocks Quit from the window and Tray. If Quit fails, PLVS keeps the workspace
available.
An unresolved Library conflict also blocks Quit, updates and scene replacement until you choose
Reload or Save as Copy. Dock entry checks again after any queued window operation finishes, so an
editor opened during that wait remains protected.

With several workbenches open, only the current coordinator checks for and installs application
updates. Before installation, every workbench must have no open draft editor, stop capture and
finish saving. The update package downloads before that interruption. A refusal or timeout cancels
the update; a successful update closes the workbench set and restores it after relaunch. If the
installer fails after peer workbenches have already closed, PLVS relaunches the current version so
the saved set is restored instead of leaving those workbenches closed. If the coordinator itself
disappears while workbenches are waiting at the save barrier, they attempt to resume any capture
that the barrier stopped. If the source cannot restart, the workbench leaves the save barrier and
reports the capture error. A workbench that is installing an update refuses a new request to
prepare for shutdown from another workbench.
If preparation expires, measurement resumes, or a draft opens before a workbench closes, it
refuses the old close request. If the final save fails before any workbench is told to close,
PLVS stays open and reports the error. When an operation is canceled, workbenches that are still
open can resume even if another workbench has already closed.

PLVS also keeps one system Tray. On Windows and macOS, left-clicking its icon shows the main
window, brings it forward when another app's window covers it, or hides it when nothing does.
With **Always on Top** enabled, a click also brings PLVS in front of another pinned window
on the same level. A click cannot raise an ordinary window above a pinned one.
Right-clicking opens the menu. On Linux, the desktop's AppIndicator host
opens the native menu and controls submenu placement, appearance and dismissal. Source groups
open as submenus in the native menu. The menu includes
**Show** and **Hide** on all three platforms.
On Windows and macOS, the Tray menu follows the current Theme and Interface Size. The main menu
sizes to its visible items, up to the compact width for the selected Interface Size. When the menu
scrolls, its fitted width accounts for the scrollbar. Names that exceed the available width are
truncated.
Dragging across menu items leaves their labels unselected. **Locate**, **Show** / **Hide**,
**Start** / **Stop**, and selecting a Source, Loudness Profile or Preset leave the menu open.
**Show** and **Hide** update when the Workbench completes the action. Quitting another
Workbench removes its entry while the menu stays open. Opening Settings, checking for updates,
and opening a new Workbench dismiss the menu. Quitting the Workbench that owns the Tray or
quitting PLVS closes its menu.
On Windows and macOS, click a Workbench to expand or collapse its controls in place. The arrow
points down when collapsed and up when expanded. On macOS, the menu stays beneath the Tray icon
on the display where you opened it. On Windows, the menu opens beside a side-mounted taskbar.
Pause over **Source**, **Loudness Profile** or
**Preset** to open its side menu, or click to open it immediately. A brighter arrow marks the open
side menu. The side menu stays open as you move into it and closes after a short delay when you
move away. All three side menus size to their
visible items, with the same minimum width and the compact width for the selected Interface Size
as their upper limit. Expanding or collapsing a Source group can change its side menu's width.
The fitted width includes room for a scrollbar when the list scrolls. When the side column is too
narrow for Source, it opens above or below the main menu if there is room for a wider layout at
the same height.
You can browse Sources while capture starts or stops. Source choices become available once the
transition finishes.
Source groups such as **Output**, **Input**, **Applications**,
and **Mixes** (when available) start collapsed and expand when selected. Long lists scroll inside
the side menu. As in the main window, a filled dot marks the current Source, Loudness Profile or
Preset. Devices show their name and any secondary label on separate lines. **Loudness Profile** lists
**Off** first, then the profiles in library order. Finish editing an open Loudness Profile before
switching. Presets also appear in library order. Press **Esc** to close the side menu, then again to
collapse the Workbench controls, then once more to dismiss the Tray menu.
Click outside the Tray menu to dismiss it.
Agents can inspect the menu on all three platforms and operate the PLVS panel on Windows and
macOS using [Tray Control](cli.md#commands).
**Settings…** brings the owning workbench forward and opens Settings. In Dock mode, it shows the
Settings window while keeping Dock active.

With one workbench open, its window, Start / Stop, Source, Loudness Profile, Preset and Settings
controls appear directly in the Tray menu. With several open, each workbench's Source-derived name
appears at the top level. Its submenu begins with **Locate** and ends with **Quit Workbench**. **Locate**
brings the selected workbench forward and briefly lights its inside edge in its theme's accent
colour, even with **Hide Window Frame** enabled. The outline and glow fade together. With reduced
motion enabled, the outline appears briefly and stays static. A visible Dock strip lights up in
place. A hidden workbench or a minimized window is restored. Source, Loudness Profile and Preset
show that workbench's choices and current selection, and Settings opens in that workbench.
**New Workbench** is available at the top level with one or several workbenches open. It opens
another with **Automatic** selected and its Transport **Stopped**. Update actions and **Quit PLVS**
also remain at the top level.
**Show** brings the selected workbench to the front, restoring it if minimized. A workbench with
an open editor or dialog refuses to quit and comes to the front so you can finish or close what is
open first. **Quit PLVS** flushes and closes the complete
workbench set; quitting one workbench does not close its peers. PLVS checks again for open
editors before closing prepared workbenches. If a remote Quit Workbench fails before closing,
PLVS keeps its workspace and attempts to resume capture if it had been running.
If Live capture is still starting or changing devices, coordinated quit can be retried after
the transition finishes. The same applies when preparing to install an update.
On macOS, the application menu's **Quit PLVS** command (⌘Q) also quits the complete workbench set.
The Tray keeps the Workbench listed until it exits. If only one workbench
remains, its controls return to the top level. A refused quit keeps the workbench in the menu.
Tray actions use the latest workbench state, including when background status changes while the
menu is open.

The Tray also offers **Check for Updates…** when updates are enabled for the running app identity.
It opens Settings at the version and update status row and starts a manual check, even when
automatic checking is off. The menu shows
checking or retry status, **Update Available: vX.Y.Z…**, **Downloading Update…**, or
**Update Ready: vX.Y.Z…** as appropriate. When an update is known, selecting its entry opens the
existing update details instead of installing immediately. In Dock mode, details use the existing
update accessory; a hidden Dock is shown first. Portable copies retain the manual download flow,
and Preview has no update entry. During installation or restart, Settings and update entry points
are disabled along with window hiding, preset switching and quitting.

## Updates

Near the bottom of Settings, the version, update status, and action appear below the two update
preferences. **Quick Tour** and **Feedback** share the first footer row. **Docs**, **Sharesets**,
and **Releases** are on the second row and open in your browser.
The question-mark icon beside **Auto Download Updates** explains download availability, the **Auto Check for Updates**
dependency, and installation confirmation on hover or keyboard focus. The version status row shows
background download progress, a ready package, or a failed download. Expand **Download Error Details** to read or copy the entire error, including long paths.
A failed replacement download does not erase an older verified ready package. Update details use **What’s New in vX.Y.Z** for a
single release and **What’s New Since vX.Y.Z** for notes covering multiple releases since the
installed version. The title and actions appear while the release notes load. If formatting is
unavailable, the notes are shown as plain text. User guide links in **What’s New** open the
current guide in your browser. For the guide that matches a particular release, follow the
links on its GitHub Releases page.
**Auto Check for Updates** and **Auto Download Updates** also apply to
[firmware for a connected Hardware Display](hardware-display.md#update-plvs-firmware).
Hover over **Auto Check for Updates** to see what PLVS checks.
Desktop and firmware installations each need your confirmation.

For the desktop app, **Auto Check for Updates** controls startup and twelve-hour checks. **Auto Download Updates** requires checking to be enabled. Turning checking off also turns downloading
off; turning checking back on leaves downloading off. When there is no known update, **Check**
starts a manual check even if automatic checking is off. If the check fails, **Try Again** repeats
it. With **Auto Download Updates** on, a check also downloads a newer version in the background.
When there is a known update, **View Update** opens its details. Preferences are shared across
workbenches and are not imported from a configuration profile.

Turning automatic downloading off cancels background work and removes the staged update. If update
details are open, **Update and Restart** downloads the package again on request. If cancellation
reports an error, PLVS checks whether the package is still ready to install. When installation finds
a missing or damaged package, **Update and Restart** can download it again. With **Auto Download
Updates** on, a later check can also download the same version again. A manual update you have
explicitly confirmed is separate from this preference. Installed Windows, macOS
and stable Ubuntu `.deb` copies support verified local staging; Portable copies use the
release-page download instead.
Preview does not offer the updater. On macOS, automatic updates are unavailable on a read-only
volume such as a mounted DMG; Settings shows the reason directly below **Auto Download Updates** so you can
move PLVS to Applications and reopen it. A protected directory on a writable volume can still use
the system authorization flow.

On Ubuntu, **Update and Restart** uses the system Polkit prompt and a small package-owned installer;
PLVS never collects an administrator password. The installer authenticates the package again,
checks its version, package name and architecture, and asks APT to install it without downloading
or removing other packages. Canceling the prompt, a missing authorization service, or a dependency
problem reopens PLVS and keeps the verified package for retry. Update details retain the manual
release download when the installed package predates this support or system tools are missing.

Downloaded updates are offered on a later fresh launch. **Skip This Time** or closing details keeps
the package without installing it. Details keep their selected version even if another check
finishes, with one exception: when details offer an already downloaded package and automatic
downloading finds a newer version, details switch to the newer version, which replaces the older
package. If the selected version is still downloading, details show its progress and temporarily
disable **Update and Restart**. When verification finishes, **Update and Restart** becomes available.
If that package has been replaced or removed,
confirmation fails safely and asks you to reopen details. A previously downloaded package can be
installed without another network check.
If a background check fails while those cached details are open, the offline installation remains
available; the check failure does not replace the installation status in the dialog.
An unavailable update feed does not mean installation failed. With no known update, Status shows
**Update Check Failed** and offers a check retry; a successful check clears that condition. A known
update remains available when a later check fails. Download and installation failures retain their
own recovery status.

At startup, PLVS may remove downloaded update packages from other installation
locations after 90 days of inactivity, including packages from earlier versions.
The current installation and running copies keep their downloads. If you reopen
an inactive copy, you may need to download its update again.

The startup offer never stops another workbench to gain permission: if a peer starts before you
confirm, installation is deferred. A manual update still uses the workbench-wide save and editor
guards described above. New workbenches are prevented from opening while the confirmed installer
owns the installation. If another workbench has not closed within five minutes, the update is
not installed and PLVS reopens. If an installation is interrupted, for example by a power loss,
the next launch opens the version that is still installed and reports the interrupted attempt.
Failed attempts do not automatically retry on the next launch.
Reopening the failed version's update details shows the previous installation error. Failed update
details keep **Retry** as the primary action and also offer **Download Manually**. The manual action
opens that exact version's immutable GitHub Release page in the system browser; it does not close
PLVS, choose an installer or install anything automatically.

On macOS, PLVS 0.22.0 and 0.22.1 cannot complete an automatic update because their copied update
helper loses the application bundle's Developer ID signature. If you are running either version,
download the current DMG from GitHub Releases and replace PLVS in Applications once. PLVS 0.22.2
and later copy the complete signed application bundle for the helper, so later updates can again be
installed from update details.

On Windows, an automatic update from PLVS 0.22.0, 0.22.1 or 0.22.2 can fail with "The requested
operation requires elevation" (os error 740) because Windows mistakes their copied update helper for
an installer. If you see this error, download the current `x64-setup.exe` from GitHub Releases and
run it once; it installs for the current user and does not need administrator rights. Later
versions declare that they run without elevation, so their updates install from update details.

## Keyboard shortcuts

PLVS provides three configurable shortcuts: **Start / Stop** (`CmdOrCtrl+1`),
**Live / Snapshot** (`CmdOrCtrl+2`), and **Clear** (`CmdOrCtrl+3`). Select a shortcut to record
a replacement, press Delete or Backspace while recording to remove it, or use Reset to restore its
built-in key and turn Global off. PLVS rejects bare keys, reserved combinations, and combinations
already assigned to another configurable action. If the default key is in use by another action,
Reset keeps the current binding and shows the conflict.
Editing text or numbers in PLVS pauses these actions. Common editing combinations
(Ctrl or Command with A, C, V, X, Y or Z, including Shift+Z for redo) and printable
Shift-only combinations are reserved. An older reserved binding is disabled.

Each row has its own **Global** switch. An enabled action works even when PLVS is not focused; its
ordinary shortcut continues to work whenever PLVS is focused. When several PLVS workbenches are
open, the coordinator registers each global combination once and sends the action to the workbench
that was focused most recently. Clear acts on the source shown in that workbench. Saved changes also update what the coordinator runs for
combinations it already registered. A registration error affects only that row. If a combination
becomes unavailable, you can choose another one or toggle **Global** to try registering it again.
Shortcut changes appear after they save. If another workbench changes the shortcuts while you are
editing, the affected row reports the conflict so you can try again.

## Appearance

On Windows 11, the outer system window outline follows the window chrome: it is visible by default
and hidden in chromeless views. Native shadows, rounded corners, and window resizing remain
available in normal windows. Older Windows versions keep their default outline behaviour.

**Interface Size** scales the whole interface, including switches, checkboxes and slider thumbs.
Buttons and fields share a height, and icon buttons keep a square target.
Settings, editors, confirmation and import/export
dialogs, feedback, update details, and status lists adjust their widths with the selected size.
**Small** keeps 12px body text and reserves extra room for labels and controls to share a row.
Menus fit their content within size-aware limits. In short windows, the Presets list scrolls
between its title and Add Preset. Floating editors adjust their height to the window and
scroll long pages inside the frame. The timer reserves space for three hour digits and expands for longer sessions.
In a narrow header, the source and transport controls
switch to icons. If space gets tighter, the time or status disappears so both controls remain
accessible. Dock windows follow the same widths and remain
bounded by their monitor; the Dock strip layout remains independent. **Appearance** follows the system theme by default or
uses a fixed theme. Light and Dark use three levels of text emphasis. The theme editor lets you build and save
your own themes. The first time you open the editor in a window, it may briefly show a loading message.
PLVS uses Inter with equal-width digits for chart ticks. It bundles Inter for interface text and JetBrains Mono for numeric readouts,
so their layout does not depend on fonts installed on the computer.

New themes use **Auto** appearance. A darker panel than primary text selects Dark,
a lighter one selects Light. An exact tie keeps the previous appearance. Choose Dark or
Light to pin it without changing your colors. Duplicates keep the source mode and old
themes keep their explicit appearance. **Reset Core Colors** restores the displayed
appearance's defaults in one undoable edit.

**Core** sets the six main colors. **Palettes** sets shared data and feedback scales.
**Advanced** has optional overrides. Hover a name for its purpose or a mode for its
source. **Auto** follows the current default rule, **Follow** links to a selected color,
and **Custom** fixes the color. Click a swatch to edit it directly. The left half of
the comparison restores the opening color and mode. Copy the HEX value or choose
a Theme Color to copy its current value without linking. Fill opacity is fixed by the
app and is not stored in or exported with Themes.

Search and **Modified** work together. A section reset only affects matching overrides.
Clearing filters restores your expanded sections. Search, expansion, scroll positions
and preview choices last for the current editing session.

Inferno, Viridis, and Magma use eleven evenly sampled anchors from their standard Matplotlib color
maps; Monochrome needs only its black and white endpoints. Selecting a palette stores an editable
snapshot in the Theme, so later app updates do not recolor a saved custom Theme. After you edit the
Intensity stops, that Custom version remains available while you compare other presets; **Reset
Custom** is the explicit action that discards it. Click the gradient to sample and add a stop, or use **Add Stop** for the widest gap.
Drag a handle, enter its percentage or use the arrow keys. Stops stay ordered. Delete
removes an interior stop. Endpoint colors remain editable at 0% and 100%.
Status, Frequency, and Interface each offer one **PLVS** palette shared by Dark and Light. Changing
Dark / Light appearance does not rewrite an already selected palette. Their preset dropdowns stay
hidden because there is only one choice; after you customize one of these palettes, **Reset to
PLVS** restores it after an inline confirmation. Reset actions stay in place while defaults are
active, but appear dimmed and cannot be armed until there is something to restore.

**Advanced → Interface → Primary Text** also supplies ordinary text on panels, raised surfaces,
neutral controls, and selected surfaces. Text on solid Accent, Success, Warning, and Danger areas
has separate controls. **Secondary Text** covers units and compact annotations.
**Tertiary Text** covers axes, supporting labels and descriptions. Themes saved with the former
Annotation Text and Secondary Text names retain their overrides for the same elements.
Advanced opens with every role group collapsed. **Live & Snapshot** contains the shared History
Primary and History Secondary data colours plus the two transport indicators. A module's History
exception remains flat in that module's group, directly after its corresponding Live role; Auto uses the shared History color there.

**Advanced → Interface → Border Color** sets one opaque colour for ordinary interface separators
and control outlines, including input fields. It does not change chart Grid or Guides colours;
these mix 8% Primary Text into Panel Surface by default and retain their per-module Advanced controls. Older
themes preserve an authored border's appearance against Panel Surface and any inherited Grid
colours when imported or loaded. Input outlines now share the ordinary Border colour.
**Advanced → Interface → Effects → Focus Ring** controls the outline shown while navigating with
Tab. Its Auto value follows Interface Accent; pointer use does not show this outline.

Workspace panels use their surface colour, rounded corners, and spacing without permanent outer
outlines or lines below their titles. Header, Footer, and the File analysis summary also omit outer
outlines. The gaps between panels remain draggable: their resize line appears on hover and stays
highlighted during a drag, then disappears when idle. Workspace and Dock resize lines use opaque
Border Color on hover or keyboard focus and Accent while dragging. Dock resize lines also
disappear when idle. Panel-location outlines use opaque Accent. While moving a Workspace panel, its
prospective space is shown with a translucent Accent fill and no separate outline, leaving the panel
beneath visible. Directional placement and tab insertion share the same unframed two-line hint. The
preview itself identifies the dragged panel; invalid areas show a brief pointer label instead. Input
fields retain their
existing boundary cues. Hover on a transparent control mixes 10% Primary Text into the surface beneath it. The result stays opaque; disabled controls retain
their reduced opacity. Automatic borders mix Panel Surface 16% toward Primary Text. These interaction rules do not add Theme Editor settings.
Panel title-bar buttons use opaque secondary text by default, with primary text and a subtle
background on hover, matching the header toolbar. Disabled buttons retain reduced opacity.
The icons at the end of a row in the Presets, Loudness Profile, Theme, module, and file history
lists appear together when the pointer or keyboard focus is on that row; Delete turns red on hover.
When reordering Presets, Loudness Profiles, profile rules, Dock panels, or Stats and File Summary
metrics, pressing the grip immediately draws a 1px Accent outline around the row. Neighboring rows
slide aside as you drag. Release the grip to apply the new order.

Imports and edits from another workbench refresh the Theme Library without replacing this
workbench's applied Theme. Switch away and select the Theme again to apply its updated version.
Changing a different Library item keeps the applied Theme in place.
While the Theme editor is open, your unsaved draft remains visible; external changes mark an
existing draft as stale. **Cancel** restores this workbench's applied Theme, rather than applying
the peer edit or keeping the preview of an unselected Library item.

The built-in Light and Dark themes share the same orange Accent and Primary Data, blue Secondary
Data, Interface and Status semantic colours, Frequency palette, and Intensity scale. Their neutral
shell colours are tuned independently; in both, panels are the lighter surface on a darker
Workspace, and the raised, control, and muted surfaces step away from the panel.
Feedback messages, solid chips, and buttons use the Interface Palette colours directly. Loudness
Momentary follows Primary Data and Short-term follows Secondary Data; selected Snapshot traces use
the shared History Primary and History Secondary colours. The Live indicator follows Status
Critical, while the Snapshot indicator follows History Primary. Core Primary and Secondary Data
carry the clear History colour change. Status, Frequency, and Intensity palettes share one subtle
automatic treatment that changes only lightness toward the panel; it does not rotate palette hues
or create a separate Level Meter colour family. Both Level Meter Gradient and Level Zones therefore
continue to follow the Level Meter's Status colours in Snapshot. Per-module Advanced overrides
remain available for an intentional trace exception; the built-in Light and Dark themes use none.
Measurement colors therefore keep the same meanings and visual identity in both appearances.

**Open Theme Preview** starts on Overview with Draft and Live selected. Choose Original
to compare the draft against the start of the session. Use **Live / Snapshot** to compare
data states. The switches leave Workspace data and layout untouched and stay out of
the saved Theme.

Overview includes ordinary, selected and disabled controls. Panels shows optional Grid
lines, always-visible Vectorscope guides and the fixed fills on Spectrum, Stereo Map and
classic Waveform. Use real panels to judge geometry and data-dependent rendering.

**Visual Review** shows measured and recommended values for contrast, color separation,
surfaces and Intensity. It uses final colors, groups shared causes across panels and disables
the data switch. In Draft, follow a finding back to the relevant control. Findings never
block saving or sharing. Invalid Theme structure and unsupported versions remain errors.

## History and dialogue detection

**History Length** offers **Off**, **10 min**, **30 min**, **60 min**, **120 min** and **240 min**.
New workspaces start at 10 minutes. Existing workspaces keep their previous setting, including
the former 60-minute default.

**Off** stops recording Live history. Loudness, Spectrogram and Waveform still show up to one
minute of rolling data. You can zoom in. Trying to open a Snapshot from a chart briefly shows
**History Is Off** centred over the entire panel, including its title bar. Requests from the app header
show the message there instead. Enabling history starts recording from that moment.
You cannot review the interval when recording was off.

With existing Live readings, PLVS asks before changing History Length to or from Off,
toggling Live Dialogue Detection, or changing the detector while Live detection is enabled.
This includes changes made while viewing File results. Cancel keeps the current setting.

**Switching to or from Off clears the Live measurement and exits Live Snapshot.** The clock,
cumulative readings and charts start together from zero. Capture continues if running and stays
stopped otherwise. In File Mode, the file and its selection stay intact. PLVS clears Live when
you return to it. Reloading the window also applies any pending Live reset before restoring the measurement.

Switching between time limits preserves the clock, cumulative readings and any open Snapshot.
PLVS continues loading missing history that still fits the new limit. If an earlier gap
cannot be filled, later gaps can still be recovered when the data becomes available.
Shortening the window keeps the newest history. Increasing it lets more history accumulate
from now on. Expired data cannot be recovered.

Changing a panel's channel pair or analysis settings keeps earlier readings until they
expire. Switch back to the original settings to review those readings. If no panel used
those settings for part of the recording, that interval stays empty.

With history enabled, PLVS keeps Live measurements and waveform summaries in a temporary file in its local cache.
The file contains no audio recording. PLVS reuses space as history expires, so the file may
stay the same size even after you shorten History Length. Stop and Start keep the session available.
Clear discards the old history and releases its disk space once any reads in progress finish.
If Live is running, new history normally starts accumulating immediately. If PLVS cannot create
a replacement file, history recording may pause until the old reads finish. Quitting PLVS also releases the file.
On low disk space PLVS may shorten the available history or pause history recording.
A status notice tells you when this happens. Live metering continues.

**Live Dialogue Detection** is on by default. Turn it off to reduce processing load when you
only need programme measurements. Switching it on or off starts a fresh Live measurement.
The File toolbar has its own **Dialogue Detection** switch.

**Dialogue Detector** selects the engine for [dialogue readouts](dialogue-gated-loudness.md)
in both modes. You can choose a detector even with Live detection off. Changing the detector
starts a fresh Live measurement only when Live detection is enabled. File analyses keep
the detection settings they started with. If PLVS cannot apply a change, it keeps the
previous setting and reports the failure in Status Notices. If saving fails after the
change took effect, the new setting remains active but may be lost on reload.
When several edits share a failed save, PLVS reports the failure for each pending edit.

## Import, export, and reset

**Saved Items** exports selected Loudness Profiles, Presets, or Themes and imports any of their
shared file types, choosing the right review from the file's document kind.

**Complete Setup** saves one `.plvsconfig` file with the current Workbench settings, Presets,
custom Themes, Loudness Profiles and all saved [Mixes](signal-source.md#mixes). The file includes
the selected Source, device and application names and identifiers, input channels, Mix Format and
routing. Check these details before sharing a backup. Measurements and Live history stay out of the file.

Choose **Import** to compare **Current** and **Backup** counts. Matching counts can still
represent different items. A warning below the list tells you if the import will delete all
your saved Mixes. **Cancel** leaves your setup
unchanged. **Import and Restart** replaces the settings and saved items, including the shared Mix
library even when the backup lists zero Mixes. Older backups (versions 1 and 2) never recorded Mixes.
**Keep Current** means your saved Mixes will stay in the Library. Review the Source after import.
PLVS keeps unavailable Mix members so you can reconnect or replace them.

With several Workbenches open, PLVS checks each one for an open draft, stops capture and saves before
replacing shared data. If a saved item changes after you open the review, PLVS cancels the import.
Choose the file again to review the updated Library. The Workbench where you chose Import receives
the Workbench-specific fields.
PLVS refuses incomplete configurations before changing any Workspace or Library data.
When overwriting an export, PLVS replaces the existing file after the new contents are fully written.
**Reset PLVS to Default** also clears saved Mixes and uses the same coordinated restart.
The local Agent Control switch keeps its current setting.
Complete Setup includes the workbench's last normal window placement, the placement stored in
local Presets and your [keyboard shortcuts](#keyboard-shortcuts). Import restores the shortcuts
recorded in the file, even if an older export saved different defaults. If a legacy Clear shortcut
uses the default key for Start / Stop or Live / Snapshot, Clear keeps that key and the conflicting
action starts unassigned. To restore today's defaults, reset Clear first to free the key, then
reset the unassigned action.

For a one-item file, use **Export** on the saved Loudness Profile, Preset, or custom Theme itself.
In Dock, export individual Presets and Loudness Profiles from their toolbar menus. Both menus also
offer **Browse** to open their category on Sharesets. Failed exports appear in **Status Notices**.
In **Settings → Saved Items → Export**, select individual Items across Presets, Themes and
Loudness Profiles in one window. The checkbox beside a category selects or clears the whole
group. A minus means some Items are selected. Click the category name to collapse or expand it
without changing your selection. **Selected** counts the Items you checked. A Preset also carries
its referenced Loudness Profiles, even when you do not export them separately.

For one category, **Export…** opens a file save dialog. For several categories, choose a folder
once. PLVS writes a separate file for each selected category and adds a number to a name
that is already taken. Cancelling the picker keeps your selection. If a folder export stops
partway through, the message lists the files already saved. Cancelling a retry keeps that list.
Clear those categories before retrying to avoid extra copies. In the browser preview, export
one category at a time.

If an Item disappears from the Library, PLVS asks you to review the selection. If writing the file
fails, the exporter keeps your selection so you can retry. Each file can contain up to 256 Items and
be at most 2 MiB. Select fewer Items if an export exceeds either limit.

If storage fails or PLVS exits before the shared configuration commits, other workbenches keep
their saved Library. The next time the importing workbench opens, its recovery journal restores
its previous local settings. PLVS preserves recovery snapshots from older versions under the
application data directory in `multi-instance/transactions/` with a `.legacy-*.json` suffix.

If the configuration saves but PLVS cannot restart, the toolbar's **Status Notices** show
**Restart Required**. Open the notice and choose **Restart PLVS** to finish with the saved
configuration. In Dock, use the Status menu in the expanded toolbar.

New Loudness Profile exports use a strict portable format intended for sharing between installations.
Every exported rule must have a threshold, and a Profile must contain a reference or at least one
complete rule; PLVS reports an export error instead of silently dropping unfinished content. Older
`.plvsloudness` files remain importable.

New Preset exports use the same strict sharing boundary. A `.plvspreset` file carries the public
Workspace layout, module controls and axes, presentation choices, and Dock layout without local
panel IDs, monitor identity, window position, source/device selection, measurements, or history.
If a Preset selects a custom Loudness Profile, the file bundles that Profile as a dependency and
keeps the reference attached when both are imported. Import adds the content to the Library but
does not apply it. When you later apply the Preset, PLVS adapts optional Dock, reserved-space,
Glass, display-size, and channel choices to the current machine without rewriting the saved Library
item. Older Preset packs remain importable. PLVS converts their Max Hold choices on import.
New exports use Preset format 2 (PLVS 0.29.0 or later), even when you re-export an unchanged Preset.
A Preset with a custom Waveform **Amplitude Range** in Workspace or Dock requires PLVS 0.30.0
or later. Reset both ranges to 0 dBFS before exporting for PLVS 0.29.0. Keep the original
file for recipients using older versions of PLVS. An older app may report invalid content when it
receives format 2. Update the receiving app before trying again. If this version encounters a newer
format, it asks you to update and leaves the Library unchanged.

Before a shared file is added, the import review lists each Item as **Add**, **Already in your
library**, or **Import as a copy**, shows bundled Loudness Profile dependencies, and calls out safe
adaptations such as collision renaming or a missing legacy dependency. Confirming the review is the
only step that writes to the Library. A Preset and its bundled Loudness Profiles are saved together
in one operation. **Import Complete** lists the Items and their results directly under the title.
Each Item is marked **Added**,
**Already in your library**, or **Imported as a copy**. If the Library changed during review, open
the import again to refresh the review. Using an existing Item also checks whether the reviewed
content still matches. If it changed, the review refreshes before you choose what to apply.

Import only adds saved Library content, so it remains available while a Theme or Loudness Profile
draft is open and never discards that draft. After a single Item is imported, PLVS offers a separate
**Use Theme**, **Use Profile**, or **Apply Preset** action. That follow-up uses the same safety rules
as the normal Library controls; if it is refused, the successfully imported Item stays in the
Library.

With several workbenches open, Library changes appear in each one. A changed Theme, Loudness
Profile, or Preset does not silently replace the snapshot already active in another workbench; that
workbench keeps measuring with its current snapshot until you explicitly apply a selection.
If two workbenches edit the same Library item, the second save never overwrites the first silently:
choose **Reload** for the committed version or **Save as Copy** to preserve the local edit under a
new ID. If saving reports an error after creating the copy, press **Save as Copy** again to finish
saving that same copy. An open Theme or Loudness Profile editor keeps its local draft and shows a
warning as soon as PLVS observes that its saved source changed elsewhere. **Reload** preserves
other pending Workspace settings, such as custom channel names.
If an item changes while you are deleting it, choose **Reload** to see the saved version before
deciding whether to delete it again.

A `.plvstheme` file carries portable Theme authoring choices rather than device-local state. It
keeps the Theme's name, Dark/Light scheme, Core and Palette colors, and Advanced customizations;
local IDs and the palette preset originally used to choose those colors are not part of the shared
Theme. New Theme exports require PLVS 0.30.0 or later, even when you re-export an older Theme.
Keep the original file for people using earlier versions. PLVS still imports older Theme pack files.
If any Theme entry is damaged or incompatible,
the import reports the problem and adds nothing instead of silently skipping that entry.

A Theme, Preset, or Loudness Profile copied as text can be pasted straight into PLVS: press
**Ctrl+V** on Windows or **Command+V** on macOS outside a text field. In Dock mode, first focus the Dock strip, toolbar, editor, or Settings window; the import review opens in a separate window. The text is the
same content as the shared file, so anything **Import** accepts can also be pasted. PLVS opens the
normal import review before adding anything; it never applies or overwrites an Item just because
it was pasted. A copied or
downloaded Theme is recognized by its content: if an identical Theme, including its name, is
already in your library, the review says so and nothing is added. For a single existing Item, choose
**Use Theme**, **Use Profile**, or **Apply Preset** to use it directly, or **Done** to close the
review. Single `.plvstheme` files use
the same **Import** action as PLVS-exported Theme pack files.

## Sharesets

Open **Sharesets** in the Settings footer to browse all resources in your system browser.
The **Browse** action beside the Presets or Loudness Profile popover title opens that category
directly. In Settings, choose **Fixed Theme** to reveal **Browse Themes** below the Theme row;
it opens the Themes category. Browsing does not change your current setup or discard an editor draft.

In Docs, the chapter navigation underlines the current chapter. Select a chapter to jump directly
to it without a scrolling animation.
Docs and Privacy show a **Back to Top** arrow beside the reading column after you scroll past the
first screen. On narrow screens it sits at the bottom right. Select it to return immediately to
the top navigation.

On narrow screens, the PLVS homepage, Docs, Privacy, and Sharesets navigation show a three-line menu icon
next to **Download**. Select it to reveal **Sharesets**, **Docs**, and **GitHub**. Select the
close icon, click outside the navigation, or press Escape to close the menu.

The PLVS homepage showcases selected Presets and Themes. Use **Sharesets** in the top
navigation to browse and download resources.

The [Sharesets](https://plvs.soundoer.com/sharesets/) offers curated Themes, Presets, and
Loudness Profiles. Choose a category, search by name or description, and optionally narrow the
results by Tag under **Filters**. The selected tag remains visible when Filters is closed.
**Clear All** resets the category, search, and tag. Open an Item for its previews, contents,
compatibility details, author, and release history. The initial collection is authored by PLVS;
public submissions are not open. Theme pages display the same descriptive tags as their listing
cards beneath the summary, and show up to four selected previews. Select a thumbnail to switch images, or select the
large image to enlarge it in place. Use the arrow controls to browse and Close, Escape, or the
background to dismiss it. Usage instructions, details, and release history are shown on the page.
When a Theme has multiple releases, **Current** appears beside the current release number.
Use the download action near the title for that release. Older published releases have
**Download v…** text links alongside their version information.
Loudness Profiles use generated rule summaries instead of screenshots, on both catalogue cards
and detail pages. Each summary shows the reference loudness and the first three rules, with a
remaining-rule count when needed. The lower **Details** section shows every rule, grouped by
metric, with labels on the left and conditions and Warn or Fail outcomes on the right.
Comparisons use `>` (greater than) and `<` (less than). Values
come directly from the Profile definition. The built-in **PLVS Default** page is marked **Included with
PLVS** and omits download, import, file, and release controls. Downloadable Profiles retain those
controls and their release history.
Profiles based on published standards or platform guidance also show a **Sources** section. Each
entry identifies the publisher, document, version or edition when available, an official link, and
how that source maps to the Profile. A source link documents the curator's interpretation; it does
not mean the publisher endorses or certifies PLVS.
Preset pages show the workspace preview alongside the description, tags, copy and download
actions and import instructions. Select the preview to enlarge it in place; a single preview needs no
thumbnail strip. **Details** lists workspace panels, module names and Dock status, plus file
information and saved display settings. Loudness Profile shows its included name or **Off**;
applying a Preset with **Off** turns off the active Profile. Expand each row under **Panel Settings**
to inspect saved controls and axes for that panel. Omitted controls use PLVS defaults. Bundled
Loudness Profiles show their complete rules below the panel settings. Older published releases use text download
links in **Release History**, as on Theme pages. The built-in **PLVS Default** Preset page is marked
**Included with PLVS** and omits download, import, file, and release controls. On every resource
detail page, release history appears last, after all resource information and settings.
On narrow screens, **Menu** exposes the website navigation on both listing and detail pages;
**Download** remains visible.

Sharesets Items require PLVS 0.20.0 or later. The line beside the resource Release number shows its
minimum app version. Items that use panel orientation controls require PLVS 0.21.0 or later.
**Requires upcoming PLVS** means the saved content needs a feature that has not yet been assigned a
stable release.
For **Meter Bridge**, Release 2 pairs horizontal Peak and RMS meters with vertical Momentary and
Short-term meters. PLVS 0.20.0 users can download Release 1 from **Release History**.
Resource releases track changes to the saved content. Refreshing screenshots for the current
interface does not change the resource's release number or download, and does not require importing
an existing Library item again.

For an Item that is not already included with PLVS, download its `.plvstheme`, `.plvspreset`, or
`.plvsloudness` file, then open **Settings → Saved Items → Import…**. Review what will be added and
confirm. Importing adds to the
Library; applying the Item is a separate action. You can also use **Copy Theme**, **Copy Preset**,
or **Copy Profile** on the Item's page and paste into PLVS outside a text field to open the same
review. An identical Item already in your Library is recognized instead of being added again.

Sharesets previews use fixed example measurements, not your audio. A Theme gallery shows the
first-run Workspace, the 5.1 **Multichannel Monitoring** scene, a measurement Snapshot, and Theme
Colors. The Workspace and Snapshot use the Panel Settings saved as the PLVS Default Preset, with the
editable **PLVS Default** Loudness Profile active. Example verdict colours do not certify a delivery
standard; review a downloaded Profile's rules against your own requirements before using it.

Items do not update automatically. A withdrawn release loses its download actions; its history and
withdrawal reason remain visible. If every release is withdrawn, the Item leaves browsing and search
while its detail page remains available.

## Crash reports and feedback

If the terminal that launched PLVS disconnects its output, PLVS continues running and keeps
writing its local log files.

At startup, PLVS automatically cleans up older logs, including logs from earlier
versions. Each app identity keeps up to 14 days of history, 50 runs and 50 MB,
whichever limit is reached first. Logs from running instances and logs still
needed to complete pending crash reports are protected and may exceed these
limits. PLVS keeps up to five local crash reports separately. Startup also
removes diagnostic journals left behind by retired workspaces, including
those retired by earlier versions.

**Ask to Send Crash Reports** follows **Close Behavior** near the top of Settings.
PLVS saves crash reports locally. With this option enabled, it asks before sending
one after a crash; with it off, PLVS never asks and sends nothing. Turning it on does not ask about reports
saved while it was off until the next launch. With several workbenches open, only the current coordinator asks; choosing
**Later** keeps the report saved, and PLVS asks again at the next launch or when another workbench
becomes coordinator. **Don't Ask Again**, to the left of **Later**, discards this report and turns
off future prompts.
Feedback diagnostics are attached only when you choose to include them. Audio
samples are never attached. In a multi-workbench run, local crash records include random instance
and workspace identifiers so the matching per-process log can be diagnosed. See the
[Privacy Policy](https://plvs.soundoer.com/privacy/) for the exact contents, retention and
deletion-request details. Feedback and crash-report prompts also link to that policy before any
diagnostics are sent.
If the feedback connection stops responding, PLVS reports that delivery could not be confirmed
and keeps the draft available.

**Attach Diagnostics** includes a timestamped app and window-state snapshot, recent Dock operations,
and up to 500 log lines from the current run. The operation timeline can include the previous
recorded run, so recovering the window or restarting PLVS does not necessarily erase the evidence.
It records Dock entry/exit, height changes, screen-space reservation, hiding/restoring the strip,
and detected changes to screen geometry or scaling. A drag is summarized as one operation rather
than a stream of mouse movements. Window coordinates and native sizes are physical pixels; the
frontend snapshot separately reports its viewport and WebView scale.

Choose **View Diagnostics** to inspect the exact attachment before sending. **Refresh Diagnostics**
collects a new snapshot. Missing, failed or timed-out sections are marked explicitly; a partial
snapshot can still be sent. Size limits may shorten the log and timeline, with counts recorded in
the attachment. Diagnostics do not include audio, screenshots, complete settings, or custom names
in the structured snapshot. Free-form log messages can still include device labels.

## Agent Control

**Agent Control** lets AI clients and command-line tools inspect and change the running app. See
[Agent Control](agent-control.md) for both connection methods. It is off until you enable it.
Enabling it also makes `plvs-cli` available by name in a new terminal. Windows uses your user
`PATH` and macOS uses a link
in `/usr/local/bin` that may require administrator authorization. When enabled, UI Navigation can
open Settings or exact Panel Settings, begin Theme/Profile authoring, and open an unsent Feedback
draft. Exact Close and Cancel operations use the same visible UI paths. They cannot save, send,
confirm, or silently discard a draft; dirty cancellation opens a separate discard decision.
Agent Control can respond to choices in currently open dialogs. The Send choice submits Feedback
or a pending crash report. Temporary dialogs and editors use
a separate UI generation so automation can detect visible changes without treating them as saved
settings changes.

While Agent Control is on, two copy actions can appear under the switch. Hover over either question
mark or focus it with the keyboard for help.

- Under **MCP Setup**, **Copy** puts this installation's MCP connection details and a setup prompt
  on the clipboard. Paste the whole prompt into your AI client. It can register the server or help
  you complete setup in the conversation. See
  [Connect an AI Client with MCP](agent-control.md#connect-an-ai-client-with-mcp). After a call
  reaches PLVS, **MCP Setup** can show the last client's name and when it was used. PLVS keeps that
  information only in memory until it quits.
- Under **Prompt Starter**, select **Copy**, paste the prompt into your AI chat, and add your
  request. It tells the agent to inspect PLVS before it acts, using `plvs-cli` or the MCP tools.

## Licenses

Every package includes a `licenses` folder containing the third-party notices, the complete PLVS
MIT License and the license texts referenced by the notices. Portable users can open that folder
directly beside `plvs.exe`; in a macOS app bundle it is under `Contents/Resources/licenses`.

From v0.21.0, packages also include `COMPONENT-NOTICES.txt` with the original dependency notices
and version-specific source links, and `NATIVE-NOTICES.txt` for native libraries and models,
including the corresponding FFmpeg source and build-script download. These additional files are
not included in v0.20.0 packages. Third-party components retain their own licenses.

The retired Selected Surface theme setting is no longer shown or evaluated for contrast. Existing
themes still import; obsolete selection-surface overrides are discarded without changing the
remaining colors. Intensity palette position sliders retain focus while moving a stop and show
progress within the stop’s permitted movement range.
