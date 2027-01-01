# Layout

[Design System](README.md)

Use [Foundations](foundations.md#interface-size) for sizes and [Components](components.md)
for control behavior. Use native thin scrollbars with a muted thumb and transparent track.

## Workspace and panels

Use a 4px gap between measurement panels and 4px vertical and 8px horizontal
panel insets. Preserve internal chart geometry, including the centered square
in Spatial Scope. Keep workspace panels and shell bars unframed.

Start the first panel title at the 8px content inset, aligned with the metric names in Stats.
Apply the same inset in fullscreen and Web Display. Keep plot geometry independent of the title.
Use the shared [panel header](../../src/workspace/PanelHeader.jsx) in all three views.
A single title has no tab stop. Multiple titles use foreground contrast for selection
and the neutral hover fill on inactive tabs. Allow horizontal scrolling when
tabs would shrink to just their close controls. In Web Display, a hidden header can
float over the chart on keyboard focus or on entry or tap within the top 12px.
Use Delay on pointer exit and a three-second preview on touch.

With left labels visible, Waveform, Spectrogram, Spectrum and Stereo Map share a plot start
at 28, 32, 36 or 40px from the panel edge across the four profiles. This includes the 8px
inset and 4px gap. Keep the start fixed when zooming so stacked plots stay aligned.
Loudness can reserve more space for a fractional reference. Level Meter may widen the rail
for a dynamic marker, reserving five Mono M characters plus 4px on each side (44, 50, 53 or
62px in total). Keep the common start when disabled.

The app header uses Height L, including 4px above and below Height S controls.
The footer uses Height L as its minimum. Both use 8px horizontal padding.
A panel header uses Height S. Popover and dialog title rows use Height S as a
minimum inside their own padding.

Use [ShellHeader and ShellFooter](../../src/components/ShellBars.jsx) for
Workspace bars. The caller supplies the available actions and values. A locked
source without a primary action shows only the source and status. On small
displays the footer can opt into compact labels below 32rem of available width.
Keep Source, Loudness and Preset labels accessible when only their values fit.
An optional connection indicator comes before Source. Web Display uses the shared
locked transport without measurement actions, the Desktop Footer and the passive
File Summary. Its fullscreen button controls only the browser. Replace stale
readings with the connection screen when disconnected.

Keep [File Summary](../../src/components/FileSummaryRow.jsx) in its own row
above the Workspace, including during history restoration. Auto-hide Controls
affects only the bars. A temporary reveal overlays the row without moving the
plots. Fit whole metric columns in the selected order and truncate long file
names in the middle. Desktop supplies file management, details and settings.
The passive variant accepts only display text and formatted readings.

[Shell layout](../../src/lib/shellLayout.js) keeps panels, bars and File Summary
free of permanent outer borders and header underlines. Floating variants keep their
Raised shadow. Reserve usable hit regions for resize rails. Show the line in Border
on hover or keyboard focus and in the accent during drag. Keep temporary location
and drag rings.

In panel settings, place Compact axis links and single-value resets after the
control at the right edge. Rows without an action use the full width.

## Auto-hidden bars

On primary press in empty [toolbar](../../src/components/AppHeader.jsx) or panel
header space, dismiss open [popovers](../../src/components/ui/popover.jsx) in that
window. Include the top reveal zone and native editor title drags. Use the
[shared dismissal signal](../../src/lib/popoverDismissal.js) before native dragging
can consume the click. Leave buttons, popover content and modal dialogs to their
own handlers.

[Bar visibility](../../src/hooks/useViewsChromeReveal.js) uses the shared
[Delay](foundations.md#motion) and a separate Esc preview.

- Reveal each bar independently on entry into its 12px edge zone. Hide it after
  Delay away, including window exit. Cancel on return. Keep the toolbar visible
  during a window drag or while any toolbar menu, including LIVE/FILE, remains open.
- Route Esc through the active field, child menu or popover, containing dialog or
  editor, then workspace. Stop at the first handler. Preserve unsaved-change guards.
- The first unhandled Esc previews both bars for three seconds, even when both
  edge reveals overlap. A second during the preview hides both, even if one has
  already disappeared. Hover and menu holds suspend timed dismissal. Leave
  permanently visible bars alone.

## Forms

Keep complex forms on one line while their contents fit. Reflow related
fields together when the available width cannot accommodate the controls
and an identifiable label. Use the component's measured space and active
font metrics. There is no global breakpoint. In a narrow Loudness Profile
rule, put the drag handle, metric and remove action on the first line.
Keep the operator, value, unit and severity together below it. Allow further
wrapping between groups if necessary, keeping the value and unit together.
Restore the single row when it fits again. Preserve the same draft, focus,
tab order, selection and drag identity during resize. Scroll the form body
as needed and leave Save and Cancel reachable.

In Settings, align title, labels and trailing controls 12px from the edges.
Allow 4px between rows and 8px on each side of a 1px section divider.

## Surface selection

Use preferred outer widths within the available space. See
[shared surface styles](../../src/components/ui/surfaceStyles.js) and
[dialog variants](components.md#dialogs).

| Surface                                        | Width               | Height and scrolling                            |
| ---------------------------------------------- | ------------------- | ----------------------------------------------- |
| Ordinary tooltip                               | Fit content up to S | Wrap full text inside the window                |
| Compact popover, including Presets and Sources | Fit content up to S | Use available space on the placement side       |
| Status popover                                 | M                   | Same placement rule as compact popovers         |
| Settings drawer                                | S                   | Full height, fixed title and close action       |
| Short confirmation                             | S                   | Dialog cap                                      |
| Remote Display and USB Connection              | S                   | Dialog cap, scroll the device list or guide     |
| Feedback                                       | S                   | Check anchored placement in a short window      |
| Review, standard dialog and item picker        | M                   | Dialog cap, scroll the body                     |
| Theme, Loudness Profile and Source Mix editors | M                   | Editor cap                                      |
| Update details and crash report                | L                   | Dialog cap                                      |
| Theme Preview                                  | Viewport dependent  | Preserve dedicated preview and restore behavior |

- Leave 8px to the window edge for ordinary popovers. Account for the trigger
  location. Popovers and Settings keep existing titles and action areas visible
  while the body scrolls independently. In Presets the list scrolls between
  the title and Add Preset. In very short windows ensure every action can
  still be reached, even if a fixed region must become scrollable.
- For a dialog or editor, take the smallest of natural height, the [profile cap](foundations.md#derived-dimensions)
  and available height minus 16px. Include all chrome in that budget.
  At Default a 400px window allows 384px and a 900px window allows 600px.
  Keep titles, tabs and actions reachable. Scroll the body.

- Use [dialog insets](components.md#dialogs) around a simple dialog or each distinct
  editor header, body and footer. At Default the padded header occupies 42px before
  dividers. Retain the existing tab strip.

## Overflow

| Content                              | When space runs out                                                                                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User names for saved items and paths | Middle ellipsis, preserving both ends and version suffixes                                                                                                           |
| Ordinary labels and menu options     | End ellipsis on a single line                                                                                                                                        |
| Explanations, errors and tooltips    | Wrap, including unbroken paths when necessary                                                                                                                        |
| Measurements                         | Never truncate the number. Keep units by default and follow the explicit Stats and Dock exceptions in [Data visualization](data-visualization.md#axes-and-readouts). |

Use [tooltip disclosure](components.md#tooltips-and-popovers) for clipped identifiers
on hover or keyboard navigation. Provide an equivalent keyboard route for unfocusable
labels. Preserve the full accessible name, stored value and editable text. Help opt-outs
must leave identifiers accessible. Test both ellipsis styles.

## Stacking

| Layer        | Order | Purpose                                                 |
| ------------ | ----: | ------------------------------------------------------- |
| Floating     |    50 | Menus, tooltips, Settings, ordinary dialogs and editors |
| Confirmation |    60 | Shared confirmations above the originating surface      |
| Priority     |    70 | Theme Preview, crash report and transfer status         |
| Conflict     |    80 | Cross-workbench Library conflict                        |
| Indicator    |    90 | Passive recording and locate indicators                 |

Use shared layer constants. Keep the scrim and its dialog together. Within
a shared stacking context, portal order lets later menus cover their parent.
Keep panel-local overlays below 50. The separate close dialog uses Floating. See [layers.js](../../src/components/ui/layers.js).

## Dock

### Strip geometry

Apply the shared font, icon, spacing and height scales in Dock. Keep 4px
between Stats rows. Center three adjoining Height S square actions vertically
in a quiet toolbar with transparent resting fills. Derive the rail, minimum
strip height and native header window from the actual layout. Allow for
three complete Stats rows and three full action targets. Preserve monitor
constraints and verify the native window and web content together.

Use the larger of the Stats and toolbar height requirements. Include the
actual horizontal scrollbar height where it consumes row space. For centered
targets reserve the 3px outline clearance at both ends and on both sides.
At Default the toolbar needs at least 3 × 26 + 6 = 84px before any other
insets. Verify that focus on either end remains fully visible.

[dockTokens.css](../../src/dock/dockTokens.css) reserves 5ch for readouts and
Height S + 7px for the rail, including a divider and two 3px clearances.
The first-run height is 150 CSS px. The stored height retains a 68px lower bound.
[dockMinHeight()](../../src/dock/dockSizing.js) computes the larger runtime minimum.
Native display fitting sets the upper bound. Convert CSS lengths with the reported
WebView scale once. Stored window geometry remains in physical pixels.

### Native menus and editors

- For native Dock menus, measure intrinsic content before fitting it to the
  monitor. Avoid a width limit based on the menu's own viewport. Authoring
  windows request their profile width even when the old viewport is narrower.
  Verify growth and shrinkage when changing profiles.
- For native Dock authoring, use the containing monitor as the height
  reference. Count the transparent 16px frame gutter once. Recalculating
  against a window being resized can make it shrink repeatedly.

### Vectorscope readable width

With axes visible, the correlation rail reserves 0.65em per Inter tabular digit or
sign for `-1`, `0`, and `+1`, plus two 1em gaps. This gives a 5.25em floor at Font S. With axes hidden, the floor fits three 4px reference dots and two
axis-font-sized gaps. Both calculations reserve 16 CSS px of horizontal clearance.
[Dock panel sizing](../../src/dock/dockPanelSizing.js) applies the current floor while preserving
the saved preferred width.

### Shared panels and Stats

Dock wraps the shared [Level Meter](../../src/dock/modules/DockLevel.jsx) and
[Loudness](../../src/dock/modules/DockLoudness.jsx) with Dock sizing and panel controls. Level Meter
uses the shared orientation, PB Max, and value/TP Max marker controls. Loudness uses the shared
history chart, Layers, Ref, and axis controls. Use the shared panel for rendering changes that
apply to both surfaces.

See [Dock Stats](data-visualization.md#axes-and-readouts) for column fitting and unit handling.
