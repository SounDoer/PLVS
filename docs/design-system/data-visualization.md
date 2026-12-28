# Data visualization

[Design System](README.md)

Keep measurement cues and response in the instrument. Render positions, values
and colors together. For example, correlation position and band color update without
CSS interpolation in both the workspace and Dock. Share rendering with Theme Preview.

Use [compiled instrument colors](theme.md#instrument-colors) for live and Snapshot data.
Use [typography](foundations.md#typography) for type combinations and
[layout](layout.md#dock) for native window dimensions.

## Axes and readouts

Use proportional Inter S and Tertiary for resting numeric ticks, including the default
3D spectrogram axes. Highlight interactive rails with Primary. When changing fonts,
update text measurement, axis reserves and native geometry together. Check the same
signal at full width and at the narrowest supported size.

For adaptive 2D frequency axes, rank labels by their distance from higher-priority
labels in log space. Keep named endpoints and prefer the 1–2–5 series. Reserve
24px between interior labels and their neighbours. A longer axis may add labels
without replacing earlier ones. Unlabelled endpoints take no label space.

Leave 4px between ticks and plot. Prefer steps of 6 and 12 dB (6 LU for a 30 LU range) and adjust to available length. Keep the regular zero-based scale independent of the reference. See [panel alignment](layout.md#workspace-and-panels).

Use the full selected duration for Live time rails, even with partial history. Apply the same time scale within the frozen range for Snapshot. Place point samples by timestamp and waveform blocks by their time bounds. Time rails choose natural time steps from the usable length. Place each label at its timestamp, including irregular file rows. Split complete vertical times into unit lines. Reduce density to preserve complete values.

For split plots with a bottom axis, reserve the measured row, gaps and panel insets.
Vectorscope also reserves its correlation rail and, in Polar mode, the pair label.
If less than one CSS pixel of plot height remains, use the panel's existing axes-hidden
presentation locally until it fits again. Preserve the saved Views choice and the plot instance.

- Level Meter uses M for readouts. When channels narrow, step down together
  to S and then hide the optional readout if necessary. Keep the bars.
- Workspace Stats fits each full label independently. If any short label
  needs more room, hide the shared unit column and keep all names abbreviated
  until the units fit again. Metrics without units still fit names individually
  when the list has no unit column to begin with.
  Preserve the number column and vertical scrolling. Show Panel Too Small when
  even a minimum identifying label and number cannot fit. Centre the complete message in
  the content area and hide it if a word or line would be clipped. Off uses M like units,
  including in Dock Stats.

- [Dock Stats](../../src/dock/modules/DockStats.jsx) uses compact labels and omits
  units. Reserve measured label width and five Mono characters per value. Fit columns
  to the measured width and fill left to right, then top to bottom. Recalculate
  when width, labels or fonts change. Scroll vertically for additional rows.
  Keep values complete. Ordinary numeric fields retain their units.

## Grid lines

Every optional panel Grid and every always-visible Vectorscope guide resolves from `data.grid`.
The default recipe mixes the resolved Panel Surface 10% toward Primary Text,
independently from interface Border. Render the resolved color directly at full opacity.
[Theme contract tests](../../src/components/ui/themeColorContract.test.js) guard this separation.

Use 4px dashes and 4px gaps for every dashed measurement guide, including events,
selection, crosshairs, spatial guides and timeline edge hints. Keep ordinary grid lines solid.
Crosshair and latest-time lines draw Primary Text at 40% opacity. Off-window selection lines draw the resolved Selection at 60%. If both edge cues point to the same side, show Selection alone. Preserve both on opposite sides.

Optional Grid is available in Loudness (Y axis), Spectrum (X and Y axes), Stereo Map (one choice
shared across modes), and the two 3D Spectrogram modes (one shared choice). It defaults off. The
Vectorscope's orientation geometry is classified as Guides and stays visible. Waveform has neither
a Grid nor a centre reference line. Stereo Map has no unconditional zero reference line.
Dock's shared Loudness, Spectrum, and Stereo Map panels carry their Grid controls through
[Dock module controls](../../src/dock/dockModuleControls.js).

## Chart line widths

Shared across panels, Dock and Theme Preview. All three values are unitless CSS pixel counts
from [UI_PREFERENCES.chart](../../src/preferences/data.js) and stay fixed across Interface Size settings.

```
--ui-chart-trace-width      1.5   Main data curves, Spatial Scope outlines and Spectral Centroid
--ui-chart-envelope-width   1     Waveform edges
--ui-chart-guide-width      1     Grids, reference lines and selection markers
```

Polar Level uses the trace width for the current outline. The single fan reaches the current,
decaying or held boundary. Stereo Map and Spectrum draw Max Hold as a fill without a stroke.
A collapsed area has no outline or clear target.

SVG uses non-scaling strokes. Canvas converts the widths to its backing scale. The dense
Spectrogram 3D Lines mesh retains its one-device-pixel performance exception.

## Area fills

[CHART_FILL_OPACITY](../../src/lib/chartFill.js) is 0.16 per series for Spectrum,
Polar Level, Stereo Map and classic Waveform across live and Snapshot views, Dock
and Theme Preview. Constant alpha keeps levels equally visible at different heights
and preserves overlapping Spectrum curves without a separate history layer on
each live fill. Spatial Scope uses the same 16% for its speaker field.

## Measurement markers

Use Primary Text for unevaluated markers, including Sample Peak. A Profile can color
an evaluated reading. Keep Level Zones independent. Level Meter peak lines are 1.5px.
Keep the dynamic marker anchored and fade nearby tick labels continuously as clearance
decreases. Preserve the readout's priority over the peak line.
Use a 2px diameter for Polar Sample and lone Spatial Scope points, 6px solid data dots
for Spectrum peaks and 8px outer diameters for Spatial Scope energy centers. Keep the
main bed solid and the upper bed hollow with a 1.5px stroke.

## Inspection and clipping

Use JetBrains Mono S with tabular numbers and Secondary Text for context. Use series colors
for valid readings. Spectrum peak labels share the HUD's 40% Control surface and 2px backdrop blur.
Keep only enabled layers and applicable Hold readings. Show a dash for invalid or unavailable
values. A missing history frame can suppress the whole HUD.

Connect finite samples in plot coordinates before clipping. Break at missing samples. This
keeps the interpolated level independent of zoom. Hide the value guide when neither trace
is visible at the pointer. Preserve the time or frequency guide and valid readings outside
the range. Align straight rails to device pixels where practical. Preserve measured positions.

## Instrument details

### Spectrum and Spectrogram

Interpolate Spectrum in log frequency. The value guide follows Primary, then Secondary.
Hide a peak dot and its label together outside the plot before collision layout. Anchor dots
to the current curve at the tracked frequency and displace labels only. Keep a 10px click
target on visible Hold edges. Exclude clipped closures and zero-area fills.

Use post-Tilt levels for both instruments. Spectrogram uses the painted column and reports
the frequency, note and adjusted level of the same cell winner. Check validity
before Tilt. The calibrated bank floor represents a saturated measurement, so it cannot
distinguish exact silence from a weaker signal.

When archived rows arrive in Live, fill missing 2D Spectrogram columns using the same
time grid as the scrolling image. Preserve painted columns and leave real time gaps blank.

### Loudness

Momentary (M) uses Primary Data and Short-term (ST) uses Secondary Data. Give
them equal screen-space stroke widths. Preserve the widths through SVG viewBox
scaling. Do not distinguish the pair with extra opacity or dashes.

Draw the selected Profile reference only within the inclusive range. Label the
dashed guide on the value axis in its own color, using the ordinary tick font
and weight. Preserve meaningful decimals and keep the complete number inside
the rail. Reserve its measured box first, then the range endpoints, then the
ordinary ticks. Leave at least 4px between boxes along the axis. Omit the grid
line with each suppressed label. At equality show just the reference label and
guide. Hiding the axes leaves the grid independent, still excluding the exact
reference value. Profile rules control trace gradients independently.
Connect finite samples before clipping to the plot. Inspect enabled layers only. The value guide follows the first visible in-range trace (M then ST). Keep the time guide and readings when both values are outside the range.

### Vectorscope

Polar Sample draws the newest samples at full Trace opacity and fades linearly
to transparent over the panel's **Persistence** duration. A Snapshot uses the
Snapshot color at full opacity. Persistence belongs to the display setting.
Lissajous Hold Slow affects only the trail and fades linearly over its own duration.
Display correlation immediately in Primary Text. Keep the signal gate and the 2px center and 4px endpoint dots. Stereo Map retains its independent color mapping. Keep stroke width product-owned.
See [Dock width limits](layout.md#vectorscope-readable-width).

### Stereo Map

Connect finite dB values before clipping. Maintain separate signed Hold lobes, break at invalid samples and reserve boundary inequalities for true formula infinities. Apply the 5px hit tolerance on each side of visible Hold segments only.
All four modes share the area fill and trace width. Position blends the local
Primary and Secondary data roles over **Color Blend**. Correlation and Mono Loss
use Critical, Warning and Safe ranges. M/S Ratio uses Primary for Mid and Secondary
for Side. **Energy Fade Strength** transforms each measured per-band opacity during
drawing. Keep both display settings out of the analysis request key.

### Waveform

Use the envelope stroke on both maximum and minimum edges. A Snapshot colors
the frozen window without adding a second trace over live data. Apply the shared
fill only with **Frequency Color** off. Frequency Color is fully opaque because
its palette defines the waveform body. Spectral Centroid is unaffected.
