# Panels

The meter panels read the same signal at once. Each panel's settings menu holds the options listed
here.

Main traces, including Spectral Centroid, use a 1.5 px line. Waveform edges use 1 px, as do grid lines, reference lines and selection markers.
Changing Interface Size leaves these widths unchanged. Rotating a Waveform, Loudness or 2D
Spectrogram panel preserves the Snapshot marker's width and dash spacing. Spectrogram 3D Lines keeps its dense
mesh at one device pixel for performance.

The question mark sits immediately left of **Close Panel**. In fullscreen, it sits immediately right of **Exit Fullscreen**.
Hover it to preview the panel's gesture reference. Click it to keep the reference
open; the question mark stays highlighted. Click it again, click outside, or press Escape to close.
Enter or Space also pins the reference and focuses it for keyboard scrolling. Long references
scroll inside the window, and each row pairs an operation with its effect. Mouse icons distinguish
left and right buttons from the wheel; Ctrl and Shift appear as keycaps. Target areas are part of
the operation text, such as **Time Axis · Wheel**, rather than separate secondary labels.
The reference sizes its columns to their contents, with effects aligned across sections. Operations
wrap only when the window is too narrow to fit the complete reference.
Section headings use Primary Text; operations, effects, keycaps and gesture icons use Secondary
Text to keep the reference visually quiet while making its sections easy to scan.

The reference follows the panel's mode, enabled features, Live or Snapshot state, and axis
visibility. Inapplicable operations and empty sections disappear; panels with no applicable
gestures have no question mark. Silence and empty history do not change the reference. Stats
explains each metric through its own hover tip.

Range settings show the unit once after the values. Time Range uses seconds even when axis
labels show minutes. Frequency Range uses Hz even when the axis abbreviates thousands.
At a fixed frequency range and orientation, growing the 2D axis adds labels as space
allows and keeps the existing ones in place at their frequencies. Hardware displays reserve the range
ends and main frequency labels before fitting additional ticks.

Single-choice settings open floating dropdown menus, like System Settings, without moving the
rows below them. Use the arrow keys to navigate, Enter to select, or Escape to dismiss the menu.
Channel choices retain their group headings, including All Pairs, in one scrollable menu.
Multi-choice layers, metric ordering, and other detailed editors continue to expand within the panel.
Their expanded surface matches the floating menus, while only the hovered or keyboard-focused row
uses the neutral interaction highlight.

| Panel         | What it shows                                           |
| ------------- | ------------------------------------------------------- |
| Spatial Scope | RMS balance across the speaker layout                   |
| Level Meter   | Per-channel level bars                                  |
| Loudness      | Momentary and Short-term loudness history               |
| Stats         | Configurable numeric readouts                           |
| Spectrum      | FFT-based real-time analyzer                            |
| Spectrogram   | Time-frequency history                                  |
| Vectorscope   | Phase and correlation of a channel pair                 |
| Stereo Map    | Stereo image across the frequency spectrum              |
| Waveform      | Per-channel amplitude envelope over the session history |

Line traces, reference guides and event markers use their resolved Theme
colours directly. Filled areas and time-, level-, or energy-based fades can still use transparency
when it carries measurement meaning.

File Loudness on a hardware display uses the recorded sample times, including a partial final interval.

Hovering Loudness, Spectrum, Spectrogram, Stereo Map, or Waveform shows the readings under the
pointer in a translucent box in the plot's top-left corner, in the window and in the Dock. When the
pointer comes near that corner, the box moves to the top-right one so it never covers what you
are reading. A reading that belongs to a channel starts with that channel's name: Spectrum's
L / R and M / S curves (for example `L -47.6 dB`) and Stereo Map Position (`L 42%`; equal energy
reads `0%`).

In the Workbench, switching tabs, opening a panel fullscreen or minimizing the window
keeps Live measurements running while capture is active. You can inspect a Snapshot
and return to the peaks measured in the meantime. Clearing a panel's local trace
leaves other panels and Snapshot history intact. Dock and Workspace panels keep separate
traces even when they use the same channels and settings. Level Meter **Hold** follows the
shared **Sample Peak Max**, so clearing that measurement affects all its displays.

In File mode, **Hold** on Spectrum, Stereo Map and Polar Level includes peaks
from the start of the file through the latest analyzed position. Turn Hold on
at any time, add a panel or switch Presets to see those peaks. Turning Hold off
hides them. You can clear them manually only in Live. In Snapshot, Hold stops
at the selected time. Leaving Snapshot restores the result. Spectrum Peak
Markers follow the displayed curve and the panel's frequency range and tilt.
If the file lacks the requested analysis, the panel stays blank. Changing the
display does not analyze the file again.

## Spatial Scope

Spatial Scope shows how signal energy is distributed across the monitored speaker layout. It uses each channel's unweighted RMS level over the last 400 ms. The coloured contour uses a fixed scale from -84 to 0 dBFS.

Speaker positions follow the detected layout. Changing a channel role in **Sources → Channels** updates the label on its spoke. For example, assigning L to the right input of a detected 7.1 source shows L on both front spokes. Each spoke continues to show its own input's signal at its original position.

If all automatic channel roles are unknown, choose a complete standard layout in **Sources → Channels** to supply the speaker positions. Choose the layout whose channel order matches your inputs, for example **7.1.4** for a 12-channel source wired in 7.1.4 order. A source with a mix of known and unknown automatic roles still shows **Speaker directions unavailable**.

Each bed has its own coloured outline enclosing the centre and the tips of its active speakers in the current view. The outline stays convex, so a speaker adds a corner only when its level extends beyond the other spokes. For example, with only L, C and R active, a quiet C ends inside the triangle formed by L, R and the centre. As C rises past the L-R edge, the outline gains a corner at C.

Read each speaker's RMS level at the end of its solid spoke. At or below -84 dBFS RMS the spoke stays dashed, even where the outline crosses it. A single active direction draws a segment from the centre. A bed seen edge-on can also form a line, and an active bed projected to a single location shows a dot. Where projected spokes overlap, rotate the view to separate their level readings. Silence clears the outline while the ring and any visible labels remain in place.

Speaker names move slightly to avoid overlaps as you rotate the view. If the names cannot fit near their speakers, they disappear together and return when space allows. This keeps the ring at the same scale. Turn on **Hide Axes & Labels** to enlarge the ring from 80% to 90% of the plot width.

Each bed's marker tracks its centre of energy. The calculation weights each speaker direction by its channel's mean-square level, including C in the main bed. Channels carrying sustained energy therefore have more influence than brief transients of the same peak level. Use **View** in the panel settings to switch projections.

- **Top** (default) overlays the main and upper beds on a shared horizontal scale. Equal channel levels have the same radius at either layer. A directly overhead speaker projects to the centre.
- **3D** shows the elevation of the upper bed. As you tilt the view, the speaker layout stays centred. Changing signal levels leave its position unchanged. Right-drag to rotate any layout, including 5.1 and 7.1. Double-click the right button to reset the camera. Each panel remembers its 3D camera when switching views or reopening the Workspace. Agent Control can read or set either angle in degrees with `threeD.azimuthDeg` and `threeD.elevationDeg`, including while Top is active. To restore only the camera, apply the default angles from the panel schema. Left-click to capture a Snapshot or double-click the left button to return to Live.

Enable **Energy Centers** to see each bed's marker. The main bed uses the theme accent and a solid dot for its energy centre. The upper bed uses Secondary Data and an open ring of the same diameter. In Snapshot, both beds use their respective snapshot colors for the contour, marker and frequency fill. Each marker disappears when its bed falls to the display floor. To monitor LFE, use Level Meter.

**Frequency Bands** adds a uniformly shaded frequency profile along each speaker's full spoke. Distance from the centre runs from 20 Hz to 20 kHz across 30 bands spaced at one-third-octave intervals. At low frequencies, adjacent bands can share energy from the same FFT bin. The width of the fill indicates band RMS on a fixed -84 to -12 dBFS scale, reaching its maximum width of 9% of the outer ring diameter at -12 dBFS. The contour continues to show broadband RMS. Both overlays start off and can be toggled independently in either view. An open Spatial Scope collects bands even with the overlay off. For a file previously analyzed without Spatial Scope, open the panel and reanalyze to see its bands.

During Live startup, the speaker plot stays in place while the first frequency
bands arrive. If bands are unavailable at a selected time, the panel shows
a message over the plot and keeps the broadband contour visible.

## Level Meter

**Mode** selects what the live bars measure. Peak and RMS show one bar per channel. Momentary
and Short-term show one loudness bar.

In Peak mode the bar rises immediately to a higher sample peak. **Release** sets the fall
speed in dB per second: Slow (12), Medium (24, default) or Fast (48). A 6 dB fall takes
half a second, a quarter second or an eighth of a second respectively. RMS uses a 400 ms
window. RMS, Momentary and Short-term show their measured values directly, without extra
smoothing that would delay the windowed readings.

**Max Hold** controls the horizontal line in Peak mode. **Off** hides it. **Decay** holds
each peak for one second, then falls from rest toward the current level. The speed
approaches 18 dB/s. The bar's **Release** speed is independent.
A new peak restarts the timer, including brief peaks received between screen updates.
Click a Decay line to clear the lines in this panel only. Entering or leaving fullscreen
preserves this panel’s peaks and any reset made there.
**Hold** shows each channel's **Sample Peak Max**. Turning the line off leaves the measurement
and the number selection intact. When an independent display reconnects after Stop,
it shows the last current reading alongside the held peak.

The line appears above the bar and fades near a number. Hover over the number to reveal
the line. A Decay line's tooltip follows its current position. The line uses the Theme foreground.

**Readout** chooses the numbers independently of the bars and lines. Peak mode offers
these choices in order.

- **Live** shows the current sample peak in dBFS and is the default.
- **Sample Peak Max** shows the highest sample peak per channel in dBFS.
- **True Peak Max** shows the highest true peak per channel in dBTP. Use this reading to
  check a true-peak limit.
- **Playback Max** shows the highest reading of the latest playback. After at least 0.35 s
  of silence, returning signal starts a new playback. The last maximum stays visible during
  silence. Live tracks Peak and RMS per channel and Momentary and Short-term across the mix,
  even when you choose another readout or close Level Meter. Switching modes preserves the
  current playback's maxima. In File mode, Playback Max
  follows the selected file's history through the cursor or the end of the file in Result.

Sample Peak Max and True Peak Max accumulate throughout the measurement, even when hidden.
During Live measurement, click either maximum's number to reset that metric for all channels
in every Level Meter in this Workspace and its Dock. Clicking a Hold line performs the same
reset as clicking Sample Peak Max. The other maximum and Playback Max stay intact.

Snapshot and File show each channel's readings at the selected time, including its maxima
up to that point. They hide the lines and disable resets. Each panel remembers Release and Max Hold
when you switch modes.

**Axis Marker** defaults to **Off**. **Readout** marks the highest of the displayed channel numbers
in Peak and RMS and places the single reading on the scale in Momentary and Short-term.
Axis markers use the Theme foreground unless a Profile evaluates the reading.
Sample Peak and RMS retain the foreground with any Profile.
In Peak mode, **TP Max** shows the highest True Peak across all channels independently of the
selected readout. The active [Loudness Profile](loudness-profiles.md) evaluates the True Peak
marker. Hover to see its value and unit immediately. Click it during a Live measurement to reset both the all-channel and
individual True Peak maxima. This reset is unavailable in Snapshot and File views or after stopping
the measurement. If it fails, PLVS keeps the current readings and shows a notice.
Workspace and Dock remember the two selections separately for each mode and panel.

**Orientation** chooses the direction from lower to higher level: Left to Right, Right to Left,
Top to Bottom, or Bottom to Top (the default), in both the workspace and Dock.
Reversing growth keeps channel order unchanged and places readouts at the high-level end.
Readouts use a smaller size in narrow bars and hide where even that does not fit.
In a vertical meter with a 4 px gap, each reading can extend 1 px beyond either side of
its bar, leaving at least 2 px between adjacent readings. All channels use the same size.
Each panel saves its own choice. The meter reduces spacing and bar thickness in small panels to
keep channels visible together. When the bottom row is visible, every channel keeps its label cell.
Clipped names end in an ellipsis, and hovering over a cell reveals the full name. When names run
down the left, the meter keeps an evenly spaced subset as rows get too close. Names there show in
full when they fit, or show the beginning with an ellipsis and the full name on hover. See
[Workspace](workspace.md) for how the label column is sized. The label row or column collapses when it can no longer show
at least the start of the mono label, both stereo labels, or at least three labels covering half
the channels in wider layouts. The bars use that space until the labels fit again. Views **Hide Axes & Labels**
controls this rail together with numeric axes in Workspace and Dock. Momentary and Short-term use
the same rail for M/ST and follow the same visibility choice. Enabling TP Max keeps the per-channel
readings available in both orientations. Horizontal meters show the marker in a row under the bars.
Enabling a dynamic marker can widen the scale to keep readings stable as digits change.
In every direction, axis markers use
the smaller axis font when their full label, including any arrow, needs more room. If it still
cannot fit, the marker hides. Horizontal markers stay inside their rail at either end of the range.

**Bar Colors** chooses what the colours mean. **Gradient** (the default) is appearance only: one
Theme-defined ramp over the visible bar, in every mode, that zooms with the scale and ignores the
Loudness Profile. Live uses the Theme's Status ramp; a selected Snapshot uses the same Status
colours with the Theme's subtle Palette History tone. **Level Zones** use that
same palette treatment and colour by level, with a hard change at each threshold, so a level keeps
its colour at any zoom. In Peak and RMS, **Warning / Critical** sets the zones (defaults: Peak
−6 / −1 dBFS, RMS −18 / −9 dBFS); they are a reading aid for headroom, not a compliance check,
because the Peak bars show sample peak while delivery limits are judged on true peak by the True
Peak Max marker and Stats. In Momentary and Short-term the zones come from the active Loudness
Profile's upper limits on that metric or its Max; with no such rule the bar shows the metric's
Loudness curve colour, because nothing is judging it. The readout markers follow the Profile under
either option. The Dock's level strip has the same Bar Colors and its own Warning / Critical in its
settings.

## Loudness

Momentary and Short-term LUFS curves over time, following ITU-R BS.1770 measurement with EBU R128
gating conventions. The two curves use equal line weights and are distinguished by the Theme's
Primary and Secondary Data colours. Where layers overlap, Momentary is drawn above Short-term,
which is drawn above the reference line. The reference line comes from the active Loudness Profile.
The dashed line and its number on the loudness axis share a colour. If the number
would crowd another label, even a range endpoint, the reference takes priority.
The other label and its grid line return when there is room or you turn off the
reference. A reference outside the range disappears. Turning off **Grid** leaves
the reference visible.
Hover shows enabled traces, including values beyond the range. The guide follows Momentary,
then Short-term when only that trace is visible at the pointer.
**Grid** adds guides at the visible loudness-axis ticks and is off by default.

**Orientation**, above Loudness Range, chooses how live history moves: Left to Right,
Right to Left (default), Top to Bottom, or Bottom to Top. New data enters from the opposite edge.
For example, Top to Bottom introduces new data at the top and moves older data downward. Hover
over Orientation for this explanation.

In Live, Loudness, Waveform and Spectrogram show the full selected time window.
After 8 seconds in a 30-second window, the first 22 seconds stay blank.
Snapshot keeps the selected window and its blank space on every display.
The History Length in effect when you enter Snapshot limits how far you can zoom out.
Time labels adapt to the space available. Vertical scales can split a complete time across lines.
Horizontal time puts the time axis below the plot and loudness on the left, increasing upward.
Vertical time puts time on the left and loudness below, increasing to the right. Reversing time
keeps these rails in place. Drag along the time axis to move history; zoom stays anchored at the
pointer. Existing modifier gestures keep their meanings.

Each panel saves its own direction in Workspace and Dock. Changing direction preserves history,
the selected time, ranges, and running/paused state. Linked time views stay linked across mixed
directions. Resizing never changes the chosen direction automatically.

## Stats

Numeric readouts you choose and reorder: Momentary, Short-term, Integrated, Momentary Max,
Short-term Max, Loudness Range, Short-term Dynamics, Integrated Dynamics, True Peak Max, Correlation,
Side/Mid, and the dialogue readouts described in
[Dialogue-Gated Loudness](dialogue-gated-loudness.md). The active Loudness Profile colours readouts
that breach its rules. Correlation and Side/Mid measure the channel pair of the first open
Vectorscope, or channels 1 and 2 when no Vectorscope is open; a mono source shows `-`.

Stats keeps the number column steady and abbreviates only names that do not fit. If the
abbreviations and units still do not fit, Stats hides the unit column and keeps all names
abbreviated until the units fit again. **Off** uses the same text size as the units. A panel without
room for a readable row shows **Panel Too Small** centred in the content area below the title bar.
The message can wrap. It stays hidden if it cannot fit in full.

The dot after **Dialogue Coverage** fills when speech is detected in the displayed frame. The
percentage reports dialogue coverage over the measurement.

Integrated, Loudness Range, the Max readouts, and dialogue accumulations cover
the complete current Live measurement since Start or Clear; they are not limited by History Length.
Momentary Max and Short-term Max consider every position of the 400 ms and 3 s windows, not only
the ten readings per second, so a short burst that falls between two readings still counts in full.
Momentary and Short-term always measure their full 400 ms and 3 s windows: for the first moments
after Start or Clear, and for a file shorter than a window, the time before the measurement counts
as silence. A one-second sound therefore reads lower on Short-term than on Momentary. Integrated
follows BS.1770, which discards an incomplete 400 ms gating block: it has no value until 400 ms have
been measured, so a file shorter than that has no Integrated reading.

Live keeps Integrated, Loudness Range and Dialogue Range in a fixed amount of memory.
It keeps counting the whole measurement, even after old chart history expires. In rare cases
**≈** marks a less certain reading, including a value derived from Integrated. **≈ —** means
the estimate is too uncertain to show a number. Hover for an explanation. The mark clears
automatically when the estimate settles. File analysis retains exact statistics.

## Spectrum

Spectrum shows a multi-resolution FFT in **dB**. Level Range, hover and Max Hold use the same
display scale. With Tilt at 0 dB/oct and octave smoothing off, a full-scale 1 kHz sine at 48 kHz
reads near 0 dB. The analyzer keeps broadband noise continuous across FFT resolutions, so tones
with the same peak amplitude can read differently at different frequencies. Tilt and smoothing
also affect the displayed levels. Use Level Meter in Peak mode to check sample peaks in dBFS.

At 88.2 and 96 kHz the analyzer doubles its FFT lengths. At 176.4 and 192 kHz it quadruples them.
This keeps bass separation and response time close to those at 44.1 and 48 kHz respectively.
Brief changes can now appear slower at high rates, including moving stereo positions and
Waveform frequency colors. Hover reports levels after Tilt, including readings outside the display
range. The guide follows the first in-range curve. Unavailable readings show a dash.
A peak outside the plot loses both its dot and label. Only the visible upper edge of a Live
Max Hold fill can be clicked to clear it.

View the spectrum **Combined**,
as **L / R**, or as **M / S**; set **Max Hold** to **Off**, **Decay** or **Hold**; adjust tilt, octave
smoothing, and speed. Hover to read frequency, current level and musical note. Hovering over a peak
fill also shows the moving **Decay** level or the **Max Hold** reading. Paired channels
share one line, with each value in its curve colour.

**Decay** works only in Live. In a Live Snapshot and throughout File, including analysis,
Result and File Snapshot, the fill follows the current curve as it does with **Off**.
There is no Decay edge to inspect or clear. Your setting stays selected. Live peaks
continue updating while you inspect a Snapshot. **Hold** still shows peaks through
the selected time. This also applies to Stereo Map and Vectorscope Polar Level in the
Workspace, Dock and Hardware Display.

In Live, Decay keeps each band's peak for
one second, then accelerates smoothly toward 18 dB/s until it meets the current curve.

**Peak Markers** shows the frequencies of prominent peaks on the current curve. You can
turn it on with **Max Hold** off. The dots follow the current curve in all three modes.
In Snapshot, markers reflect the selected time even when you jump backward. Only peaks inside
the visible frequency and level ranges can appear. Higher-priority peaks get space first.
Labels sit above the dots or below them near the top edge. Each display skips markers that
would overlap, so a smaller panel may show fewer labels.

On a long file, markers may take a moment to appear the first time you turn them on
or change the frequency range or Tilt. PLVS can reuse recent marker results when
you return to the same settings. This does not analyze the audio again.

**Grid** adds horizontal level guides and vertical frequency guides at the visible axis ticks. It
is off by default and follows the same pan and zoom ranges as the axes.

Each curve has a single fill at 16% opacity. **Off** fills to the current curve, **Decay**
to recent peaks and **Hold** to the highest levels since the last reset. Both curves keep
their own fills in L/R and M/S, including in Snapshot and Dock.
When the maximum trace lies on the lower limit, a thin line marks it at the edge.
In the Workbench, each Spectrum panel keeps its own **Hold** or **Decay** peaks. Live peaks keep
updating while its tab is hidden, another panel is fullscreen, or you inspect a Snapshot.
Opening or closing fullscreen preserves the same peaks. Click the Live **Max Hold**
contour to clear only that panel's peaks. This leaves Snapshot history intact.
Changing **Tilt** reshapes the held peaks along with the live curves. Clicking the plot away from the
contour uses the panel's normal Snapshot action when available.

## Spectrogram

Frequency content over time, as a **2D Heatmap**, **3D Lines**, or **3D Surface**, coloured by your
theme. Choose the channel, tilt, smoothing, and level floor.
The link buttons sit to the right of **Frequency Range** and **Time Range** when available.
In 3D, a changed **Elevation** or **Azimuth** has a reset button to its right after adjustment.

When you zoom out in Live, the 2D Heatmap can take a moment to load older history.
Columns already on screen keep scrolling as the missing columns fill in.

In 2D Heatmap, the hover age follows the cursor's time-axis position relative to the latest
history time, including any time scrolled out of view. It stays fixed when the history is frozen.
If Surface cannot render, the panel shows **3D Surface unavailable** and keeps the selected mode.
Each frequency row shows the strongest signal in its range after Tilt. This keeps narrow signals
visible in a small panel, though noise can look brighter when many frequencies share a row.
Hover reports the frequency, note and level after Tilt of the point that determined the color.
Zooming in interpolates between measured points. Hover uses the frame drawn in that column. Gaps in time
show no reading.

In Heatmap, **Orientation** appears above Frequency Range and offers the same four time directions
as Loudness, defaulting to Right to Left. High frequencies stay at the top with horizontal time and
at the right with vertical time. Lines and Surface hide this setting and keep their camera controls;
returning to Heatmap restores its saved direction.

In **3D Lines** and **3D Surface**, **Grid** shows the floor grid. The same setting is shared by both
3D modes, is hidden in 2D Heatmap, and is off by default.

In 3D Lines, the mathematically edge-on 0° and 180° azimuths receive a one-degree render-only camera
offset. The saved angle and control value stay unchanged, while the tiny offset prevents the
frequency and height directions from collapsing together and preserves the normal level colour and
opacity gradient. Adjacent angles and 3D Surface are unaffected.

## Vectorscope

Phase and correlation between a pair of channels, defaulting to Front L/R. Display it as
**Lissajous**, **Polar Sample**, or **Polar Level**, with **Max Hold** available in Polar Level. **Decay** keeps each direction’s peak for one second, then accelerates smoothly toward 18 dB/s until it meets the current level. In Live, **Hold** keeps the peak until cleared.

In **Polar Level**, the outline follows each direction’s loudest point in the last 180 ms.
It rises quickly (20 ms attack) and recedes more gradually (220 ms release).
**Hold** keeps the highest recorded point in each direction before that motion is applied.
A brief peak can extend beyond the moving outline. These peaks come from the plotted
stereo samples. Use Peak or True Peak for channel peak measurements.

The 16% fill extends from the centre to the current outline
when Max Hold is off, or to the recent or held levels when enabled. In Live, click the outer edge of the
fill to clear this panel. Snapshot and File use the current outline for **Decay**.
Snapshot restores the moving outline through the selected time. **Hold** includes only the
available peaks through that time and cannot be cleared. Leaving Snapshot restores the current view.

**Correlation** in Vectorscope and Stats measures the most recent 300 ms of audio at every
sample rate. During the first 300 ms it uses the audio available so far. The marker follows
the reading without an animated transition. Snapshot uses the recorded reading for the pair.
The plot and correlation rail form one centered instrument in both the workspace and Dock.
Lissajous fits a square; Polar fits a semicircle with a 2:1 plot area and labels below it. The
correlation rail follows the plot width, with a minimum readable width for its three ticks when
the plot is small. The group uses the largest size that fits while retaining
space for labels and the rail; top and bottom Dock positions use the same centered alignment.

The axes, diagonals, rings, and other orientation marks are always-visible measurement guides, not
an optional Grid setting.

In **Polar Sample**, **Persistence** controls how long the recent sample trail remains visible. It
defaults to 400 ms, ranges from 0 to 1000 ms in 50 ms steps, and updates the display immediately.
Samples fade linearly from the Theme's full Trace colour to transparent over that interval; 0 ms
shows only the newest samples. A captured Snapshot uses the full Snapshot colour without an
age-based fade. The setting is hidden in Lissajous and Polar Level, where it has no effect.

Lissajous **Hold Slow**
affects only the trail, which fades linearly from full strength to transparent. Persistence is a Polar Sample display
choice only: changing it does not restart analysis or create another history.

## Stereo Map

Hover follows the curve between visible, finite readings. Between bands, the Hold readout
follows the edge of the visible fill.

Stereo image plotted across the frequency spectrum, so you can see where the width lives. Switch
between **Position**, **Correlation**, **Mono Loss**, and **M/S Ratio**, and use **Max Hold** to compare each band with its recent or cumulative extremes.
All four modes share the same history. You can change modes in Snapshot to inspect the same
instant, even if you used a different mode during capture. Changing the channel pair, speed or
octave smoothing selects a different analysis.

On Hardware Display, **Mono Loss** and **M/S Ratio** readings beyond the visible range
stay at the nearest edge of the plot. Missing bands leave gaps in the curve.

**Off** shows the live curve and its fill. **Decay** holds each extreme for one second,
then accelerates smoothly toward the current value or back to zero when the band goes quiet.
Speed approaches 60 percentage points per second in Position, 0.6 per second in
Correlation or 18 dB/s in Mono Loss and M/S Ratio. Moving from either extreme to
the centre takes as long as a 30 dB fall. Zooming leaves the speed unchanged. In Live, **Hold** starts a
fresh interval when selected.

The fill starts at zero in each band. Hover to see the current value and, when enabled,
**Decay** for the moving edge or **Max Hold** for the held extremes. Each value follows its
own colour on the chart. A dash means that direction has no recorded value.
In Snapshot and File, **Decay** fills to the current value and adds no hover reading.

- **Position** tracks left and right separately. Moving between R 40% and R 80% fills from
  centre to R 80%. Reaching L 40% later adds a fill on the left.
- **Correlation** tracks the strongest positive and negative readings separately.
- **Mono Loss** extends down to the greatest loss.
- **M/S Ratio** tracks Side above zero and Mid below zero.

In Live, click within 5 px of a held outer edge to clear this panel alone. Clicking elsewhere
in the plot captures a Snapshot. In Snapshot, Hold shows history through the selected time.
Scrubbing and clicking the frozen plot leave the live capture intact.

**Grid** is one choice for every mode, off by default; the guides follow the visible frequency and
value axes of the mode on screen. With Grid off, no standalone zero line is
drawn.

**Energy Fade Strength** controls how strongly quiet frequency bands recede. It defaults to 75%:
lower values make quiet but valid bands easier to see, 0% gives every band above the analysis gate
full visibility, and 100% restores the original full-strength energy fade. It changes the display
immediately without restarting analysis or creating another history.

In **Position**, **Color Blend** controls how wide the transition is between the Secondary and
Primary channel colours. It defaults to 50%, blending from position -0.5 through +0.5. At 0% the
colours switch sharply at centre; at 100% they blend across the complete -1 through +1 range. The
setting is hidden in the other modes, where it has no effect.

All four modes use 16% fill opacity in Workspace and Dock, live and in Snapshot. The line
shows the current reading with energy fade. Held areas have no extra outline.
Hover retains finite dB readings outside the display range. Only infinite ratios show
an inequality at the range boundary.

## Waveform

A DAW-style per-channel amplitude envelope over the session history. Optionally colour it by
frequency content and show the spectral centroid.

While a Waveform panel is open, PLVS measures frequency content even when **Frequency Color**
and **Centroid** are both off. Turn either on to see it across the available history, including
in Snapshot. Live intervals captured with no Waveform panel lack these details. For a file
analysed without Waveform, open the panel and reanalyse the file to add them.

In Live, each meter update carries the latest completed waveform peaks at every Time Range.
Faster updates preserve the same history duration. Zoom in to see finer
detail in the same audio, including when panning or viewing a Snapshot. If audio stops arriving
during capture, that stretch stays empty.

In File mode, a short final interval takes up only its actual duration on the standard
100 ms timeline. The waveform, hover time and Snapshot marker use the same time scale.

Waveform uses WebGL2 by default and smooths the trace along the time axis to reduce
flicker while scrolling. It automatically switches to Canvas 2D if WebGL2 is
unavailable. If the graphics context is restored, Waveform resumes WebGL2 automatically.

**Amplitude Range** sets the level at both edges of each channel from -48 to 0 dBFS (default).
At -6 dBFS the waveform is about twice as tall. All channels in the panel share the same linear
scale around zero. Peaks beyond the edges are cropped. Hover reads the larger absolute peak in
each time column, including peaks outside the visible range. Audio and spectral centroid stay unchanged.
Hardware Display follows the same Amplitude Range and shows the non-default boundary only
on the first channel when space permits, even during adjustments.

Use **Ctrl + Wheel** over the plot or scroll over the channel labels. Both work even
before capture starts with an empty history. Scrolling up lowers the
boundary by 1 dB and enlarges the waveform. Drag the channel label area up (right for vertical
time) to enlarge the waveform, or in the opposite direction to shrink it. Double-click the
label area or enter 0 to restore 0 dBFS. When space permits, the first channel shows the
non-default boundary at its positive edge. All channels show it while you scroll or drag to
adjust the range and for one second afterward. Workspace and Dock panels remember their own ranges.

**Orientation**, above Amplitude Range and Time Range, offers the same four time directions as Loudness, defaulting to
Right to Left. Horizontal time uses stacked channel lanes with positive amplitude upward; vertical
time uses side-by-side lanes with positive amplitude to the right. Channel order is preserved when
reversing time, and labels remain upright. Vertical lane labels are centered below each waveform.
When space is tight, Waveform follows the [Level Meter](#level-meter) label rule. It gives the
space back to the waveforms when too few readable labels fit.

Waveform has no optional Grid and does not draw a centre reference line.

Waveform uses a fixed 16% envelope fill opacity while **Frequency Color** is off, shared by
Workspace, Dock, Live, and Snapshot. The outline remains opaque. Frequency Color continues to use a fully opaque body so
its Low, Mid, High, and Neutral colours do not change with the background; Spectral Centroid is
unaffected.

## Reading history

After a reader reconnects, interruption and dropped chunk totals include events during the gap.
Recovered Live readings retain their display channel labels when available. In Snapshot, a frequency
channel change is marked at the first affected reading, even when a display is catching up.
If Snapshot rebuilds history from the archive while Live is still catching up, queued readings
keep their channel labels and change markers. Later Live channel changes stay out of that Snapshot.

A Live window can span gaps between Stop and Start. Scroll back to see the earliest retained reading.
Web Display follows the same scroll limits as the desktop, including across pauses.
On a slow connection, Web Display keeps the visible Spectrogram columns it has already received.
New readings arrive first. Gaps fill in as bandwidth becomes available.
For large Live heatmaps, Web Display can use WebAssembly to speed up drawing.
If the browser blocks it, the heatmap continues to work without changing your browser settings.
In File mode the final interval can be shorter than a full measurement step. Loudness includes every
checkpoint inside that time window, including the first one after its left edge.

Every chart can be zoomed, panned, and scrubbed, with a live hover probe. How far back history goes
is set by **History Length** in [System Settings](system-settings.md). When the latest time and the selection lie beyond the same edge, only the selection arrow appears there. With **Off**, Live charts show up to one minute and new Snapshot selections are unavailable. Switching to or from Off exits Live Snapshot and clears the Live measurement. Switching between time limits keeps an open Snapshot intact.

Crosshair and latest-time edge guides use Primary Text at 40% opacity. Off-window selection
edge lines use the selection color at 60%. Their directional fading bands remain unchanged.
