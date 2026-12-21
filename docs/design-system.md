# PLVS Design System

This reference covers desktop components, theme bindings and layout. The
[website design system](https://github.com/SounDoer/PLVS-Website/blob/main/DESIGN.md) has its own reference.

For a new control, start with [Components](#4-components). For a new surface, start
with [Layout](#5-layout). All dimensions are CSS pixels unless specified otherwise.

## 1. Principles

| Owner            | Responsibility                                          | Example                                   |
| ---------------- | ------------------------------------------------------- | ----------------------------------------- |
| Foundation       | Define reusable values and relationships                | Font M is 14 at Default                   |
| Shared component | Select values, combine states and implement interaction | Button uses Font M, Height S and Radius S |
| View             | Supply content, behavior and layout                     | An editor places Save beside Cancel       |

Name sizes by property and scale. A change to Font M reaches all its consumers.
A change specific to buttons belongs in the shared button variant. Keep semantic
names for meaning such as warning, focus, a theme override or an instrument trace.
Document recurring text combinations here. Do not add a second library of named
text styles for the same choices.

Protect the accuracy of measurements. A layout can adapt to limited space, but
it must never turn a clipped or interpolated number into a plausible reading.
Preserve the same interaction and feedback in normal, fullscreen and Dock views.

## 2. Foundations

### Typography

The four Interface Size profiles each supply three font sizes. Select the size
independently of weight, family and color.

| Use                                                                  | Size | Family | Weight | Line height |
| -------------------------------------------------------------------- | ---- | ------ | -----: | ----------: |
| Compact captions and footer status                                   | S    | Sans   |    400 |         1.5 |
| Numeric axis ticks                                                   | S    | Sans   |    400 |         1.0 |
| Panel titles, labels, controls, prose and ordinary tooltips          | M    | Sans   |    400 |         1.5 |
| Dialog and editor titles, primary transport action, file drop prompt | M    | Sans   |    600 |         1.5 |
| Metric names and units                                               | M    | Sans   |    400 |         1.5 |
| Numeric input                                                        | M    | Mono   |    400 |         1.5 |
| Level Meter readouts and markers                                     | M    | Mono   |    400 |         1.0 |
| Primary Stats values                                                 | L    | Mono   |    600 |         1.0 |

Use tabular figures for numeric ticks. Use Tertiary for resting chart ticks, including the default 3D spectrogram axes.
Interactive rails use Primary when highlighted.

The horizontal transport pill uses Height S and Font M. Size its three regions
from LIVE, a tabular 000:00:00 readout and CANCEL, including icons and gaps. Reserve
space through 999:59:59 and expand by one character per additional hour digit. The source has 12px left and 8px right
padding. Center the readout and action with 4px and 8px padding per side,
respectively. Use Sans 600 for source and action labels and Sans 400 for status text.
Measure and render timecodes with the same tabular digits and proportional colons. As space runs out, collapse the controls to icons first, then
hide the entire status readout.

Sans uses Inter. Mono uses JetBrains Mono. Use tabular figures for measurements.
Reserve Tight (1.0) for compact single-line technical text. Use Normal (1.5)
for wrapping content. Center text within fixed controls. Line height controls the
text box and does not set the control height.

Use Title Case for visible labels, sentence case for explanatory copy and the
established casing for units and abbreviations. Keep accessibility labels lowercase
where required by the component convention. Preserve the source chip's uppercase
visual treatment.

### Spacing and shape

| Spacing step | Value | Typical use                                            |
| ------------ | ----: | ------------------------------------------------------ |
| 0            |     0 | Adjacent header and management row icon buttons        |
| 1            |     4 | Icon to label, panel gaps, compact row gaps            |
| 2            |     8 | Field insets, text action gaps, surface safety margins |
| 3            |    12 | Dialog, editor and Settings horizontal insets          |

Spacing stays fixed across profiles. Count nested padding once. For example,
4 on a wrapper and 4 on its row give an 8px visible inset. Give a resize handle
a usable target independently of the visible gap.

Use Radius S (4) for controls, menu items and icon buttons, M (8) for standard
containers, and Full for pills, tracks and circles. Keep square edges where
adjacent regions meet. Use 1px borders and dividers across all profiles.

### Emphasis and elevation

- Use Primary, Secondary and Tertiary in descending order. Their default text
  contributions are 100%, 80% and 65% in both built-in themes. See [Theme](#7-theme).
- Use one disabled foreground at 50% strength for labels, counts and icons on
  the same surface. Apply it once. Preserve muted fill colors and checked cues.
- Flat omits the shadow. Define only one shared shadow. Raised uses the shared popover shadow for all standard
  floating surfaces, including Settings, menus, tooltips, editors and dialogs.
  Its two layers use x, y, blur and spread of 0 8 24 −8 and 0 2 8 −4. Keep
  geometry fixed. Default shadow opacity is 50% in Dark and 18% in Light.
- Keep the black modal scrim at 60%. Apply 4px backdrop blur to Settings only.
  Preserve each surface's existing modal behavior.

## 3. Interface Size

Small, Default, Large and Extra Large are user preferences. Default is the
startup choice. Font, Height and Width each use their own S, M and L levels.

### Five independent scales

| Property        | Small | Default | Large | Extra Large | Basis    |
| --------------- | ----: | ------: | ----: | ----------: | -------- |
| Font S          |    10 |      11 |    13 |          15 | Explicit |
| Font M          |    12 |      14 |    15 |          18 | Explicit |
| Font L          |    16 |      18 |    21 |          24 | Explicit |
| Height S        |    24 |      26 |    28 |          32 | Explicit |
| Standalone icon |    14 |      14 |    16 |          18 | Explicit |

### Derived dimensions

| Property                                      | Small | Default | Large | Extra Large | Basis                                                     |
| --------------------------------------------- | ----: | ------: | ----: | ----------: | --------------------------------------------------------- |
| Height M                                      |    28 |      30 |    32 |          36 | Height S + 4                                              |
| Height L                                      |    32 |      34 |    36 |          40 | Height S + 8                                              |
| Width S                                       |   288 |     336 |   360 |         432 | 24 × Font M                                               |
| Width M                                       |   384 |     448 |   480 |         576 | 32 × Font M                                               |
| Width L                                       |   480 |     560 |   600 |         720 | 40 × Font M                                               |
| Switch height, checkbox side and slider thumb |    16 |      18 |    18 |          22 | Two thirds of Height S, rounded to the nearest even pixel |
| Switch width                                  |    28 |      32 |    32 |          40 | Twice switch height − 4                                   |
| Switch thumb                                  |    12 |      14 |    14 |          18 | Switch height − 4                                         |
| Slider track thickness                        |     8 |       9 |     9 |          11 | Half the slider thumb                                     |
| Editor and dialog height cap                  |   560 |     600 |   640 |         720 | 20 × Height M                                             |

Store the explicit rows once. Compute the other rows from the active profile.
A local font override must not change a window width. At Default, a tooltip
with a smaller text fragment still has a width limit of 336.

## 4. Components

### Controls and actions

Use this table as a component guide. Keep the actual choices in shared components.

| Component                     | Font                  | Height    | Radius               | Horizontal inset                                 |
| ----------------------------- | --------------------- | --------- | -------------------- | ------------------------------------------------ |
| Button, Input, Select trigger | M                     | S         | S                    | 8                                                |
| Standalone icon button        | Standalone icon scale | S, square | S                    | Centered                                         |
| Menu option                   | M                     | Minimum M | S                    | 8 for ordinary text, reserve room for indicators |
| Panel title                   | M                     | S         | Inherited from panel | Follow the panel                                 |
| Tooltip                       | M                     | Content   | M                    | 8                                                |

- Use Height S for buttons, inputs, select triggers, transport controls and
  panel headers. Use 8px on each side of a text control and center vertically.
  Use a minimum of Height M for options, ordinary menus and management rows.
- Use the shared Button, Select, Switch, Checkbox and RangeInput behaviors.
  Share visual defaults across IconButton, IconAction and the icon button
  variant. Preserve their tooltip, focus, reset and accessibility behavior.
- Use Compact icon buttons in panel headers and management lists. Center each
  icon with 4px on every side for targets of 22, 22, 24 and 26px. Keep panel
  header and row heights unchanged. The app toolbar retains Height S buttons.
- Center other standalone icons inside a Height S square. The hover fill covers
  the full target. At Default a 14px icon sits inside a 26px button. Adjacent
  icon buttons in headers and management rows have zero gap. Leave 8px between
  text action buttons.
- Use 1em for an icon paired with text, including a module icon beside its
  panel title. Leave 4px between them. Use Lucide's stroke of 2 on a 24-unit
  canvas for ordinary glyphs. Preserve specialized marks such as checkmarks.
- Use the switch, checkbox and slider dimensions in the profile table.
  Size their surrounding rows independently. Retain native thin scrollbars,
  a muted foreground thumb and a transparent track.

### Fields and state

Keep ordinary fields unframed at rest. Show a neutral fill on hover, a border
while editing or open and a Danger border on invalid input. Keep persistent
boundaries for search, multiline fields and floating surfaces.

Share text and numeric field styling. Preserve each editor's commit, cancel,
validation and draft behavior. Reserve the widest expected formatted number,
including the sign and decimal point, plus 16px total horizontal padding and
2px total border. For example, a six-character Mono field for −100.0 needs
at least 6ch + 18px at the input's font. Allow for any inset controls separately.
Keep the field stable while typing. Allow horizontal scrolling during exceptional
long edits. Preserve enough room to identify the edited metric.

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

Show keyboard focus immediately with a 2px focus ring and 1px offset. Tab
enables keyboard navigation and pointer press clears that mode. Retain the
theme's focus color and intentional keyboard-tip opt-outs. Never wait for a
tooltip before showing focus or activating a control.

## 5. Layout

### Workspace and Dock

Use a 4px gap between measurement panels and 4px vertical and 8px horizontal
panel insets. Preserve internal chart geometry, including the centered square
in Spatial Scope. Keep workspace panels and shell bars unframed.

The app header uses Height L, including 4px above and below Height S controls.
The footer uses Height L as its minimum. Both use 8px horizontal padding.
A panel header uses Height S. Popover and dialog title rows use Height S as a
minimum inside their own padding.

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

### Surface selection

Widths are preferred outer widths. Limit them to the available space. The
following component assignments are the working defaults for visual validation.

| Surface                                        | Width               | Height and scrolling                            |
| ---------------------------------------------- | ------------------- | ----------------------------------------------- |
| Ordinary tooltip                               | Fit content up to S | Wrap full text inside the window                |
| Compact popover, including Presets and Sources | Fit content up to S | Use available space on the placement side       |
| Status popover                                 | M                   | Same placement rule as compact popovers         |
| Settings drawer                                | S                   | Full height, fixed title and close action       |
| Short confirmation                             | S                   | Dialog cap                                      |
| Feedback                                       | S                   | Check anchored placement in a short window      |
| Standard dialog and item picker                | M                   | Dialog cap                                      |
| Theme, Loudness Profile and Source Mix editors | M                   | Editor cap                                      |
| Update details and crash report                | L                   | Dialog cap                                      |
| Theme Preview                                  | Viewport dependent  | Preserve dedicated preview and restore behavior |

- For native Dock menus, measure intrinsic content before fitting it to the
  monitor. Avoid a width limit based on the menu's own viewport. Authoring
  windows request their profile width even when the old viewport is narrower.
  Verify growth and shrinkage when changing profiles.
- Leave 8px to the window edge for ordinary popovers. Account for the trigger
  location. Popovers and Settings keep existing titles and action areas visible
  while the body scrolls independently. In Presets the list scrolls between
  the title and Add Preset. In very short windows ensure every action can
  still be reached, even if a fixed region must become scrollable.
- For a dialog or editor, take the smallest of natural height, 20 × Height M
  and available height minus 16px. Include all chrome in that budget.
  At Default a 400px window allows 384px and a 900px window allows 600px.
  Keep titles, tabs and actions reachable. Scroll the body.
- For native Dock authoring, use the containing monitor as the height
  reference. Count the transparent 16px frame gutter once. Recalculating
  against a window being resized can make it shrink repeatedly.
- Apply 8px vertically and 12px horizontally around a simple dialog or each
  distinct editor header, body and footer. At Default the padded header
  content occupies 42px before dividers. Retain the existing tab strip.
- In panel settings put Compact axis links and single-value resets after the
  control at the right edge. Rows without an action use the full width.
- In Settings align the title, labels and trailing controls 12px from the
  edges. Allow 4px between rows and 8px on each side of a 1px section divider.

### Overflow

| Content                              | When space runs out                                                                                                                                |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| User names for saved items and paths | Middle ellipsis, preserving both ends and version suffixes                                                                                         |
| Ordinary labels and menu options     | End ellipsis on a single line                                                                                                                      |
| Explanations, errors and tooltips    | Wrap, including unbroken paths when necessary                                                                                                      |
| Measurements                         | Never truncate the number. Keep units by default and follow the explicit Stats and Dock exceptions in [Data visualization](#8-data-visualization). |

Reveal truncated identifying text after 300ms on hover or intentional
keyboard navigation. Provide an equivalent keyboard route when the label
cannot receive focus. Preserve the full accessible name and original editing
and storage values. A focus restoration or programmatic focus change alone
must not open a tip. Explanatory focus opt-outs do not remove access to an
identifier. Test both ellipsis styles.

Keep ordinary tips noninteractive. Use Font M, cap width at Width S and
wrap unbroken text within available space. Do not automatically promote a
tooltip to a popover based on length. When a feature needs lengthy details,
give it an explicit, keyboard-accessible detail view, reusing the existing
interactive popover pattern. Keep essential information reachable without
requiring scrolling inside a tooltip.

## 6. Interaction

### Timing

| Event                                                      | Timing       | Behavior                                                                                          |
| ---------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------- |
| Hover, press, focus, selection, validation, checkbox state | Instant      | Render state immediately                                                                          |
| Menus, popovers, dialogs and editors                       | Instant      | Open and dismiss without a visual transition                                                      |
| Switch thumb, disclosure arrow, Settings slide             | Short, 100ms | One transition in total. Preserve close callbacks                                                 |
| Drag and reorder                                           | Direct       | Follow the pointer. Neighbors move aside within 100ms. Commit on release                          |
| Explanatory tooltip                                        | 300ms        | Same dwell on pointer hover and eligible keyboard focus. Cancel on exit or blur. Hide immediately |
| Interactive previews                                       | 300ms        | Wait on hover and allow 300ms to cross into the preview. Cancel dismissal on re-entry             |
| Tray picker                                                | 300ms        | Apply to hover entry and exit. Cancel when the pointer reaches the submenu                        |
| Chart probes, slider feedback and explicit actions         | Instant      | Data updates must not restart a tip timer                                                         |

Share only Instant (0ms), Short (100ms) and Delay (300ms). The Snapshot
loading threshold, Locate cue and Esc preview time belong to their features.
Components and hooks own cancellation, pinning and dismissal. Explicit preview opening and dismissal are immediate.
Keep panel gesture help, file details and interactive warning previews consistent.
Respect reduced motion. Preserve the ongoing download spinner, indeterminate
progress and the 1.2-second Workbench Locate cue with the smaller Dock glow.
Reduced motion keeps a static locate edge.

### Auto-hidden bars

Reveal the top and bottom bars independently on pointer entry. Keep 12px edge zones. Verify pointer access to panel actions after layout changes. Hide after 300ms away from the bars,
including window exit. Cancel on return. Preserve menu and drag holds.
Route Esc from the active editing control to the topmost open child menu or
popover, then to its containing dialog or editor, then to the workspace.
Stop after the first handler consumes it. Preserve unsaved-change guards.
Only an unhandled workspace Esc reveals both bars for three seconds of inactivity. A second
unhandled workspace Esc dismisses them immediately. Suspend timed dismissal when the pointer enters a bar or a
menu opens. Leave permanently visible bars alone.

### Stacking

| Layer        | Order | Purpose                                                 |
| ------------ | ----: | ------------------------------------------------------- |
| Floating     |    50 | Menus, tooltips, Settings, ordinary dialogs and editors |
| Confirmation |    60 | Shared confirmations above the originating surface      |
| Priority     |    70 | Theme Preview, crash report and transfer status         |
| Conflict     |    80 | Cross-workbench Library conflict                        |
| Indicator    |    90 | Passive recording and locate indicators                 |

Use shared layer constants. Keep the scrim and its dialog together. Within
a shared stacking context, portal order lets later menus cover their parent.
Keep panel-local overlays below 50. The separate close dialog uses Floating. See `src/components/ui/layers.js`.

### History and panel messages

- Keep PanelNotice local to the full panel, including the header. Preserve
  its status announcement, click-through behavior and wrapping. Show and dismiss it immediately.
- Use Font M for readable empty, loading and failure messages. Preserve
  Snapshot's 150ms delay before showing a loading overlay to avoid flicker
  on short reads. It is a wait threshold, independent of motion duration.
- Exercise History Length Off and the 10 min default. Keep storage warnings
  distinct from transport errors. Recovery must clear only the relevant
  warning. Check panel help for Live, File and Snapshot separately.

## 7. Theme

The Theme compiler owns color recipes, inheritance and compatibility.
Preserve existing override identifiers and custom themes.
Use opaque mixes of text and surface colors for built-in text emphasis.
Map the former Annotation role to Secondary and former Secondary to Tertiary
by meaning. Avoid applying the ratios as opacity to a whole element.

Require at least 4.5:1 contrast for enabled ordinary text in the built-in
themes on actual panel, menu and input backgrounds. Measure resolved colors
in Dark and Light. Mixing percentages alone do not guarantee contrast.
Check custom overrides separately without silently rewriting user colors. Test small
captions and annotations first. Keep monitored metrics, warnings, critical
readings and other semantic signals distinct. Check DOM and canvas bindings
against the same resolved theme. Preserve structural transparency separately
from text contrast, disabled controls, shadows and modal scrims.

| Text level | Advanced override key       | CSS binding            |
| ---------- | --------------------------- | ---------------------- |
| Primary    | `interface.text.primary`    | `--foreground`         |
| Secondary  | `interface.text.annotation` | `--ui-text-annotation` |
| Tertiary   | `interface.text.secondary`  | `--muted-foreground`   |

Stored names predate these levels. Preserve them on import, export and reset.
Light mixes Tertiary with a darker neutral base to keep ordinary text readable
on controls as well as panels. See [Color Tokens](#color-tokens).

## 8. Data visualization

The instrument components own trace widths, grid and axis geometry,
instrument-specific spacing, label placement and measurement cues. Retain
existing chart recipes until individually reviewed.

- Level Meter uses M for readouts. When channels narrow, step down together
  to S and then hide the optional readout if necessary. Keep the bars.
- Preserve workspace Stats behavior for metrics with units. Use a full label,
  number and unit while they fit. Then use the short label with the unit,
  followed by the short label and full number without the unit. When even
  the minimum identifying label and number cannot fit, show Panel Too Small.
  Preserve the existing list-wide mode selection and vertical scrolling.
- Dock Stats keeps its compact labels and omits units by design. Keep the
  full value readable. Do not apply this exception to ordinary numeric fields.
- Render correlation position and band color together without CSS interpolation
  in the workspace and Dock. Keep instrument response in its measuring panel.
- Update text measurement, axis reserves and native geometry alongside font
  choices. Verify narrow and wide layouts against the same signal.

## 9. Implementation and acceptance

[interfaceScale.js](../src/preferences/interfaceScale.js) resolves the five explicit rows and all derived
dimensions. [applyLayoutToDocument](../src/preferences/applyDocumentTheme.js) publishes them
on every desktop surface, including native accessory WebViews. For example, use `--ui-font-m`,
`--ui-height-s` and `--ui-width-l`. Other variables include
`--ui-icon`, `--ui-height-cap` and the toggle and slider dimensions. Use
`--ui-space-0` through `--ui-space-3` or matching Tailwind utilities.
Use `rounded-xs`, `rounded-md` and `rounded-full` for S, M and Full.
Use [motion.js](../src/lib/motion.js) for routine timing. P4 hardware has a
[separate protocol mapping](device-protocol.md).

Keep the profile source shared by CSS, JavaScript layout and native hosts.
Reuse existing component variants before introducing a new one. Share behavior
in the owning component and keep view-specific placement local. Verify usage
before deleting a legacy variable. Update its source, consumers, tests and
documentation in the same migration.

### Acceptance checks

1. Exercise each profile in Dark and Light plus a representative custom theme.
   Check labels, signed decimals, keyboard focus, disabled state and action reachability.
2. Compare Agent Control screenshots before and after panel changes. Include
   narrow panels, six-channel readings, Stats, fullscreen, short windows, long
   names, overflowing editors and Dock at its minimum and expanded sizes.
3. Test keyboard and pointer behavior directly where needed. Cover tooltip
   cancellation, menu holds, Esc, edge access, frameless drag, scrolling and
   reduced motion. Verify the 12px edge zones against header action targets.
4. Test the scale formulas and shared component states. Check native dimensions
   at display scale, monitor changes and restored window geometry.
5. Verify both sides of every Stats width transition, unitless Dock Stats,
   horizontal scrollbar space, first and last toolbar focus, independent
   popover scrolling, keyboard label disclosure and Esc consumption.
6. At Default compare the same Loudness Profile rules at 448px and 304px
   outer width, then resize through the actual fit boundary at each profile.
   Check negative decimals, active edits, keyboard traversal and reordering.
   Test long application titles and download errors near window edges. Verify
   ordinary help stays passive and dedicated details remain reachable.

## Changing desktop UI

1. **Find the closest existing interaction.** Read its caller and the shared component it uses.
   Reuse the component where its behavior fits. Start with a documented variant, then use
   caller-owned layout for placement and sizing.
2. **Change the owner.** A local arrangement belongs in the caller. A change to shared behavior
   belongs in the component. A Theme role, Interface Size profile, or rendering recipe belongs in
   the source named under [Architecture](#architecture).
3. **Verify the states your change affects.** For layout, check the narrowest relevant width,
   long labels, and larger Interface Size profiles. For appearance, check Light and Dark. For
   interaction, exercise the relevant pointer and keyboard states, including how an overlay opens
   and dismisses. Follow the [Agent Control workflow](../AGENTS.md#agent-control) and the
   [rendering comparison procedure](pitfalls.md#rendering-changes) when reviewing changed pixels.

Use the affected interaction to select a visual check:

| Change                            | Review in the running dev app                                                                                                                                                                                                                             |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Labels, control sizing, or layout | Use a long label, the narrowest supported surface, and Extra Large. Check that the action remains reachable and clipped text can be read.                                                                                                                 |
| Color or surface treatment        | Compare Light and Dark. For a translucent surface, check its minimum opacity against the surrounding content.                                                                                                                                             |
| Menus, dialogs, or tips           | Open at a window edge. Exercise pointer hover, keyboard opening, Escape, and focus return as applicable. Check the Dock counterpart when it shares the changed control. A native tooltip may require capturing the desktop rather than the WebView alone. |
| Instrument drawing                | Compare the same input, panel dimensions, and scale before and after, including line weight and compositing.                                                                                                                                              |

Use the existing [visual walkthrough and comparison commands](visual-and-capture-validation.md#ui-visual-walkthroughs)
for repeatable scenes. Inspect intentional pixel differences in the affected region.

The desktop ESLint rule checks native HTML tooltip attributes, direct select/checkbox/range controls,
Radix overlay imports, and disabled cursor utilities across production source. CSS cursor declarations
on disabled controls are covered by a stylesheet contract. Use the standard arrow for disabled controls.

Keep this reference current with shared UI changes. Use the implementation on `main` for current
behavior. Document component selection, the source of each shared rule, and any intentional
exceptions. Update the affected section when its rule changes.

### Choosing a control implementation

- Use a native HTML element when it provides the needed interaction. The shared `Label` styles a
  native `label` and connects it to a control with `htmlFor`. Use headings for sections and text for
  captions that stand on their own.
- Use the existing Radix-backed wrappers for dialogs, selects, and popovers. They supply behavior
  such as focus management, keyboard navigation, and dismissal. PLVS applies its own styling and
  wires the controls to the feature.
- Implement PLVS-specific behavior in the owning component. For example, `RangeInput` adds the
  value tooltip and gesture lifecycle around a native slider, while instruments own their plots
  and measurement interactions.

---

### Designing a narrow instrument panel

For split plots with a bottom axis, reserve the measured row, gaps and panel insets.
Vectorscope also reserves its correlation rail and, in Polar mode, the pair label.
If less than one CSS pixel of plot height remains, use the panel's existing axes-hidden
presentation locally until it fits again. Preserve the saved Views choice and the plot instance.

Start with the measurement someone needs to read at a glance. Use that task to decide
what gets smaller or drops out as the panel narrows:

- **Level Meter:** the bars still show relative channel levels when a number no longer
  fits. Readouts step down in size together, then hide, so channels stay comparable.
- **Stats:** the selected metric values are the measurement. Keep each value readable
  and identifiable by its label. When fewer rows fit vertically, the list scrolls.

For a new instrument, review the narrowest supported layout with the same signal as the
full-size view. Check whether someone can still answer the question the panel is meant to answer.

## Architecture

Consume resolved semantic tokens, PLVS component tokens, or the resolved renderer bundle.
Keep raw palette values and color derivation in the Theme compiler.

```
Authoring    Six Core Colors, purpose-specific Palettes, and sparse Advanced overrides.
             Builtins live in builtinThemesV2.js; custom documents use the same schema.

Resolved     themeRoleRegistry.js defines every meaningful visible role, its value kind, and its
             dependencies. themeRecipes.js owns executable typed recipe contracts. compileTheme.js
             produces one complete immutable CSS / Canvas / effect contract. Chart fill opacity
             is fixed product composition in src/lib/chartFill.js (ADR 0019).

Bindings     themeRuntime publishes semantic CSS tokens, component colors, and renderer values.
             src/preferences/data.js holds the Small layout baseline. interfaceSize.js resolves
             the selected profile, and applyLayoutToDocument() publishes layout and tuning tokens.
             index.css derives shared geometry and state styles. src/dock/dockTokens.css owns
             strip-specific controls and readout geometry.
```

## Focus

Tab sets `data-keyboard-nav` through `src/lib/keyboardNavigation.js`. The next pointer press clears
it. `index.css` suppresses the browser's default outline and paints a shared 2px `--ring` outline
on `:focus-visible` when the attribute is set. The same gate applies to keyboard focus styles
derived from a button's neutral hover fill or foreground color.

Use the shared ring for focus indication. `src/components/ui/themeColorContract.test.js` rejects
component-local `focus-visible:ring-*` and `focus-visible:outline-*` utilities.

`interface.focusRing` supplies `--ring`. Its automatic value follows the Theme's Interface Accent;
Theme authors can override it under **Advanced → Interface → Effects → Focus Ring** when the
automatic ring needs more contrast. Menu and list keyboard highlighting is a background change
(`focus:bg-ui-hover`) and is unaffected.

## Grid Lines

Every optional panel Grid and every always-visible Vectorscope guide resolves from `data.grid`.
The default recipe mixes the resolved Panel Surface 8% toward white in Dark or black in Light,
independently from interface Border. Render the resolved color directly at full opacity.
`src/components/ui/themeColorContract.test.js` guards this separation.

Optional Grid is available in Loudness (Y axis), Spectrum (X and Y axes), Stereo Map (a separate
choice for each mode), and the two 3D Spectrogram modes (one shared choice). It defaults off. The
Vectorscope's orientation geometry is classified as Guides and stays visible. Waveform has neither
a Grid nor a centre reference line. Stereo Map has no unconditional zero reference line.
Dock's shared Loudness, Spectrum, and Stereo Map panels carry their Grid controls through
`src/dock/dockModuleControls.js`.

## Structural Surface Opacity

Surface Opacity controls window composition. `--surface-opacity` drives
`--ui-surface-workspace` and `--ui-surface-panel` for the normal workspace, shell, panels,
fullscreen, and File Summary. Dock has its own `--dock-surface-opacity`, consumed by
`--ui-surface-dock`. Both settings default to `100%`. Apply the resolved fill once at the
structural boundary.
Do not apply it to a parent with CSS `opacity`, multiply it by a local fixed alpha, or route borders,
controls, typography, focus/state marks, Canvas, or SVG measurement data through it. Raised
overlays and editors remain opaque so their content has a stable reading surface.

At `100%`, the authored semantic hierarchy is the deterministic visual baseline. Lower values
expose the native window compositor without weakening the foreground information layer.

## Buttons

Choose the primitive by the button's role and placement.

| Primitive    | Where                           | Use                                                                                                                                    |
| ------------ | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `Button`     | `components/ui/button.jsx`      | Text actions at Font M or square icon actions with `size="icon"`. Both use Height S                                                    |
| `IconButton` | `components/IconButton.jsx`     | Shell-level icon actions with a neutral hover fill and a tooltip                                                                       |
| `IconAction` | `components/ui/icon-action.jsx` | Icon actions inline in a row or header. Colour change only; panel header actions add a hover fill through `PANEL_HEADER_ACTION_BUTTON` |
| `LinkButton` | `components/ui/link-button.jsx` | Text that reads as a link: no box, Tertiary text that turns Primary on hover                                                           |
| `MenuRow`    | `components/ui/row.jsx`         | A full-width row that is itself the click target: menu items, picker options, disclosure headers                                       |
| `RowAction`  | `components/ui/row.jsx`         | The main click target of a row whose container paints the hover and holds a handle or trailing actions                                 |
| `TabButton`  | `components/ui/tab-button.jsx`  | One tab in an underlined tab strip                                                                                                     |
| `DragHandle` | `components/ui/drag-handle.jsx` | The grip that starts a reorder or placement drag                                                                                       |
| `AddButton`  | `components/AddButton.jsx`      | The dashed "add a new item" slot                                                                                                       |

`Button` variants are Primary (`default`), `secondary`, `ghost`, `quiet`, `outline`, `destructive`,
and `link`. Use `quiet` for low-emphasis controls with muted idle text and a neutral highlight.
A dialog's dismissing action is `ghost`. Its confirming action is Primary or `destructive`.
`Button` renders a native `button` and defaults to `type="button"`. Use `type="submit"` for a
button that submits a form.

The [app header](../src/components/AppHeader.jsx) uses `IconButton` for shell-sized actions with a
built-in tooltip. The [Files menu](../src/components/FileAnalysisHistoryMenu.jsx) uses
`Button size="icon"` for its control-sized popover trigger and `IconAction` for a trailing row
action. Use these placements to choose among the three icon action shapes.

Each primitive owns only what every use shares. Padding, font size and state colours that depend
on where it sits are passed as `className`.

`src/components/ui/rawButtonContract.test.js` lists every hand-written button that remains, each
with its reason, and fails when a new one appears. A one-off control stays hand-written; a second
control of the same kind is the signal to add a primitive.

## Selects

Pass the same variant to `SelectTrigger` and `SelectContent` in
[select.jsx](../src/components/ui/select.jsx). All use Height S and Font M.
Use `inline` in ordinary rows, `flush` for Settings and `field` for the bordered
Theme Editor control. Keep width and column placement in the caller.

## Tooltips and Popovers

- Use [`HoverTip`](../src/components/HoverTip.jsx) for brief, passive help. Use
  `useHoverTip` when an existing element needs to be the anchor. Keep the control's accessible
  name on the control itself. In-app tooltips use this shared themed surface in place of a
  native `title` tooltip.
- For an inline icon button, pass `tip` to `IconAction` to anchor its tooltip to the button while
  preserving its position and accessible name.
- Use [`TruncatingLabel`](../src/components/TruncatingLabel.jsx) for a single line with an end
  ellipsis. It reveals the full label on hover or keyboard navigation when the text is clipped. For a custom label,
  `useTruncationTip` can measure the clipping element, or `useHoverTip` can display the result of
  a custom clipping check.
- Use [`Popover`, `PopoverTrigger`, and `PopoverContent`](../src/components/ui/popover.jsx) for
  anchored menus, settings, or details the user can keep open. `PopoverContent` owns the shared
  surface, layer, and default positioning. File Summary details use
  [`FileDetailPopover`](../src/components/FileDetailPopover.jsx) for hover preview and click to
  keep the details open. Their content uses the same compact padding as `HoverTip`,
  `0.5rem` on each side and `0.25rem` above and below.

When information is needed to identify an item or complete an action, provide a visible or
keyboard-accessible way to reach it. Use hover for optional help or to reveal text whose full
content is already available to assistive technology.

Use [MiddleTruncatedText](../src/components/MiddleTruncatedText.jsx) to preserve identifying suffixes.
The single-row Dock header centers tips within its native height. It can use
the remaining window width and clips exceptionally long details to one line.
Settings exposes the complete download error in a selectable disclosure.

## Dialogs

[DialogContent](../src/components/ui/dialog.jsx) owns the scrim, layer, centering,
Radius M and the 12px horizontal and 8px vertical insets. The sizes `sm`, `md`
and `lg` map to Width S, M and L. With `custom`, the caller owns both the width
and its cap. Use DialogTitle, DialogDescription and DialogFooter. A divided
footer separates the actions from scrolling content.

Draggable, non-modal windows (the Theme and Loudness Profile editors, the feedback form) share
`FLOATING_WINDOW_CLASS` from `surfaceStyles.js` and add only their own width and height.

## Highlight States

Hover, keyboard focus, pressed buttons, and open configuration entries use neutral feedback.
Transparent controls use `--ui-neutral-hover`, an opaque mix that moves Muted 6% toward Primary
Text so the state gains contrast in either colour scheme. Open menus
retain their trigger highlight until closed; active configuration does not brighten a closed
entry. Select options paint the same neutral fill for native pointer hover, Radix highlight, and
keyboard focus. Auxiliary actions may change only their text color. Filled action buttons retain their
own opaque derived Hover colors. Keep keyboard focus visible independently of the fill.

Small persistent marks use Primary: single- and multi-choice checks, checked switch tracks,
and slider progress. Switch hover/focus adds an inset Border stroke to the thumb. Slider
hover/focus fills the thumb with Neutral Hover; active adjustment fills it with Primary.
Dark / Light segmented selection uses a neutral fill and primary text, not the Accent surface.
Selected Surface and its foreground role are retired; legacy overrides are removed at theme ingress.

Ordinary fields hide their border at rest while reserving its space. Hover adds only the neutral
fill; keyboard focus, opening, and editing restore the Border stroke as well. Invalid drafts use
Destructive borders. Read-only content
remains readable; disabled controls apply 50% once and do not react to hover. Search and multiline
fields retain their own boundaries. Workspace resize rails remain hidden at rest, Border on
hover, and Primary during dragging.

## Borders, Tracks, and State

`--border` is an opaque colour; `--input` aliases the same resolved role. Consume them directly for
ordinary borders, dividers, control outlines, range tracks, and unchecked switches without local
alpha modifiers. Auto mixes Panel Surface 12% toward white in Dark or 10% toward black in Light.
Advanced Border Color supplies the final opaque colour. Grid is independent of Border.

Workspace panels have no permanent outer border or header underline. Surface colour, rounded
corners, and spacing define each panel. The resize hit regions retain their size, but their lines
appear only on hover or during dragging. Temporary location/drag rings remain. Header, Footer
(including their auto-revealed variants), and the File analysis summary also omit outer borders;
floating shell variants retain their Raised shadow.
Inputs retain their existing affordances; no new Input Border editor setting is introduced.

The unchecked switch track uses Input and the thumb stays opaque. See [Highlight States](#highlight-states)
for checked and hover colors. Inactive selectable marks are opaque hollow `muted-foreground`
circles; active marks are solid Primary. A no-data state hides only unavailable data markers and
does not dim the surrounding rail, axis, label, or control.

Status decoration is flat by default. Success, Warning, and Danger badges use an opaque neutral
surface with a solid semantic foreground. Notices use an opaque neutral fill plus a solid semantic
accent edge; invalid controls use a solid Danger border. Status colors do not create translucent
washes or glows.

The Source Transport is the deliberate emphasis exception. Live and Snapshot tint the opaque
Control Surface (`secondary`) with their Activity role at 10% for the shell, 24% for the action,
36% for action Hover, and 50% for the shell border. Text and icons use the full Activity color. The
action stays an edgeless oval, and every mix ends in `secondary`, never `transparent`; these four
strengths are centralized CSS recipes rather than Theme Editor roles.

## Color Tokens

### Shadcn Semantic

Values are compiled from the active Theme and are not recorded here. The current built-in output
for both schemes is the reviewed snapshot in `src/theme/__snapshots__/builtinThemesV2.test.js.snap`;
the authored inputs are in `src/theme/builtinThemesV2.js`.

| Token                      | Role                          |
| -------------------------- | ----------------------------- |
| `--background`             | Workspace background          |
| `--foreground`             | Primary text                  |
| `--card`                   | Panel surface                 |
| `--card-foreground`        | Text on panels                |
| `--popover`                | Raised surface                |
| `--popover-foreground`     | Popover text                  |
| `--primary`                | Interface accent              |
| `--primary-foreground`     | Text on primary buttons       |
| `--secondary`              | Control surface               |
| `--secondary-foreground`   | Text on secondary surface     |
| `--muted`                  | Muted surface                 |
| `--muted-foreground`       | Tertiary / muted text         |
| `--border`                 | Borders and dividers          |
| `--input`                  | Shared control border         |
| `--ring`                   | Global keyboard focus outline |
| `--destructive`            | Error / danger state          |
| `--destructive-foreground` | Text on destructive           |

Do **not** create `--ui-*` aliases for any of the above — use the shadcn tokens directly.

### Component: Meter gradient

Paints the Level Meter's appearance-only Gradient option and its Theme Preview swatch. Gradient and
Level Zones both follow the module's Safe, Warning, and Critical colours. A selected Snapshot
remaps the Gradient tokens to the same lightly toned Palette History values that Level Zones use;
there is no meter-specific History family and no additional Theme Editor control.

| Token                        | Role                            |
| ---------------------------- | ------------------------------- |
| `--ui-meter-gradient-top`    | Active decorative Critical stop |
| `--ui-meter-gradient-mid`    | Active decorative Warning stop  |
| `--ui-meter-gradient-bottom` | Active decorative Safe stop     |

### Component: Instrument Traces

Instrument traces are compiled from the V2 Primary Data, Secondary Data, Status, and Frequency
authoring roles. Components consume only the resolved `--ui-*` tokens below (or the equivalent
Resolved Theme Canvas bundle); they never derive colors locally.

For Loudness history, `Momentary` and `Short-term` are equally important paired data series.
`Momentary` uses Primary Data and `Short-term` uses Secondary Data, with equal product-owned stroke
widths. The widths render in screen space rather than being visually compressed by SVG viewBox
scaling. Neither layer adds opacity or a dashed-line convention merely to distinguish the pair.

History colours are the data-state colours used only while a retained Snapshot is selected. Shared
History Primary and History Secondary roles give Core Data traces their clear state identity.
Status, Frequency, and Intensity use one common Palette History recipe that preserves hue and
chroma and moves only lightness slightly toward the panel. Interface-derived monochrome ink stays
unchanged. Selection remains a separate recipe and is not recoloured by History treatment.

Waveform lanes use a **stroke + fill** pattern: 1 CSS px strokes on both the max (top) and min (bottom)
envelope edges, plus a global semi-transparent fill opacity. The waveform publishes a Snapshot
state colour for its frozen time window, but does not overlay a second trace on top of the live
window.

The Loudness `Reference` layer is not drawn as a line or band. Instead, the reference LUFS drives an
**over-reference gradient** on the `M` and `ST` traces. The reference value is not shown as a
dedicated Y-axis tick.

Values come from the compiled Theme; see the built-in snapshot referenced under Shadcn Semantic.

| Token                             | Role                                    |
| --------------------------------- | --------------------------------------- |
| `--ui-loudness-momentary`         | Loudness M live primary data trace      |
| `--ui-loudness-momentary-snap`    | Loudness M snapshot trace               |
| `--ui-loudness-shortterm`         | Loudness ST live sibling data trace     |
| `--ui-loudness-shortterm-snap`    | Loudness ST snapshot sibling trace      |
| `--ui-loudness-selection`         | Selected-offset baseline                |
| `--ui-loudness-grid`              | Loudness grid lines                     |
| `--ui-vectorscope-trace`          | Vectorscope path (live)                 |
| `--ui-vectorscope-trace-snap`     | Vectorscope path (snap)                 |
| `--ui-vectorscope-guides-stroke`  | Vectorscope orientation guides          |
| `--ui-spectrum-primary`           | Spectrum primary path + fill            |
| `--ui-spectrum-primary-snap`      | Spectrum primary snapshot path + fill   |
| `--ui-spectrum-secondary`         | Spectrum secondary path + fill          |
| `--ui-spectrum-secondary-snap`    | Spectrum secondary snapshot path + fill |
| `--ui-waveform-trace`             | Waveform envelope stroke + fill         |
| `--ui-waveform-trace-snap`        | Waveform snapshot trace                 |
| `--ui-waveform-frequency-low`     | Low-frequency Waveform hue anchor       |
| `--ui-waveform-frequency-mid`     | Mid-frequency Waveform hue anchor       |
| `--ui-waveform-frequency-high`    | High-frequency Waveform hue anchor      |
| `--ui-waveform-frequency-neutral` | Broadband / unavailable spectral color  |
| `--ui-waveform-centroid`          | Spectral centroid overlay trace         |

Built-in neutral shell values are authored per color scheme rather than transformed at runtime.
Dark and Light share the same orange Accent and Primary Data, blue Secondary Data,
red/orange/blue Frequency, green/amber/red Status, Interface semantic colours, and canonical
Inferno Intensity stops. Their neutral shell and content colours remain scheme-specific.

The deterministic Semantic Gallery measures text and content contrast plus key data, snapshot,
Status, and Frequency distances in normal color, protanopia, deuteranopia, tritanopia, and
grayscale simulations. Targets and pass/fail results remain in its report as review evidence; they
do not gate a built-in Theme. These simulations are comparison aids; real renderer review and
redundant encoding remain part of approval.

### Component: Status, feedback, and activity

The Status Palette is measurement-only except for the transport Live indicator, which deliberately
reuses Status Critical. Each instrument consumes Status through module-local resolved roles, so a
local override cannot recolor another module. Interface feedback inherits the Interface Palette
directly. Transport Snapshot reuses the shared History Primary family.

| Binding family                                                   | Role                                                |
| ---------------------------------------------------------------- | --------------------------------------------------- |
| `--ui-level-{safe,warning,critical}`                             | Level Meter Level Zones and profile markers         |
| `--ui-stats-{warning,critical}-value`                            | Stats and Dock Stats profile values                 |
| `--ui-vectorscope-correlation-*`                                 | Vectorscope and Dock Vectorscope correlation marker |
| Stereo Map Canvas `safeRange` / `warningRange` / `criticalRange` | Stereo Map status-based modes                       |
| `--ui-waveform-{warning,critical}-range`                         | Loudness Profile breach portions                    |
| `--ui-feedback-{success,warning,danger}`                         | Application feedback on ordinary or tinted surfaces |
| `--ui-activity-{live,snapshot}`                                  | Live capture, recording, and snapshot activity      |

Feedback and activity tokens supply foreground colors. Visual Review reports insufficient
contrast while preserving the authored relationships (ADR 0021).

The retired `--ui-signal-good`, `--ui-signal-warn`, and `--ui-signal-bad` names exist only in the
frozen V1 migration path and must not be used by runtime consumers.

### Component: Spectrogram Colormap

The Theme's Intensity Palette provides ordered stops. `src/theme/spectrogramColormap.js` builds
the 256-entry LUT used by the Spectrogram renderers. Use it for area and density visuals. Line
traces use the resolved instrument colors above.

---

## Dock Tokens

### Strip geometry

[dockTokens.css](../src/dock/dockTokens.css) reserves 5ch for readouts and
Height S + 7px for the rail, including a divider and two 3px clearances.
The first-run height is 150 CSS px. The stored height retains a 68px lower bound.
[dockMinHeight()](../src/dock/dockSizing.js) computes the larger runtime minimum.
Native display fitting sets the upper bound. Convert CSS lengths with the reported
WebView scale once. Stored window geometry remains in physical pixels.

### Vectorscope readable width

With axes visible, the correlation rail reserves 0.65em per Inter tabular digit or
sign for `-1`, `0`, and `+1`, plus two 1em gaps. This gives a 5.25em floor at Font S. With axes hidden, the floor fits three 4px reference dots and two
axis-font-sized gaps. Both calculations reserve 16 CSS px of horizontal clearance.
[Dock panel sizing](../src/dock/dockPanelSizing.js) applies the current floor while preserving
the saved preferred width.

### Shared panels and Stats

Dock wraps the shared [Level Meter](../src/dock/modules/DockLevel.jsx) and
[Loudness](../src/dock/modules/DockLoudness.jsx) with Dock sizing and panel controls. Level Meter
uses the shared orientation, PB Max, and value/TP Max marker controls. Loudness uses the shared
history chart, Layers, Ref, and axis controls. Use the shared panel for rendering changes that
apply to both surfaces.

[Dock Stats](../src/dock/modules/DockStats.jsx) fits columns to the measured width and lays out
selected metrics left to right, then top to bottom. Cell width reserves the measured labels and
five mono characters for each value. The grid recalculates when the width, labels, or fonts
change. Values omit units, and rows that exceed the available height remain accessible through
vertical scrolling.

---

## Dataviz Style Tokens

Stroke widths, fill opacities, and grid tuning for chart instruments.

### Chart Line Widths

Shared across panels, Dock and Theme Preview. All three values are unitless CSS pixel counts
from `UI_PREFERENCES.chart` and stay fixed across Interface Size settings.

```
--ui-chart-trace-width      1.5   Main data curves, Spatial Scope outlines and Spectral Centroid
--ui-chart-envelope-width   1     Waveform edges and held data contours
--ui-chart-guide-width      1     Grids, reference lines and selection markers
```

Polar Level uses the trace width for the current outline. The single fan reaches the current,
decaying or held boundary. Stereo Map draws Max Hold as a fill without a stroke. Spectrum uses
it only when the area collapses to a line.

SVG uses non-scaling strokes. Canvas converts the widths to its backing scale. The dense
Spectrogram 3D Lines mesh retains its one-device-pixel performance exception.

### Vectorscope

```
--ui-vectorscope-grid-dash       "2.6 3.4"  Diagonal grid dash pattern
```

Polar Sample uses the Theme's Trace colour at full opacity for the newest samples, then applies the
panel's **Persistence** duration as a linear age fade to transparent. A Polar Sample Snapshot uses
the Theme's Snapshot colour at full opacity. Persistence is a display-only panel setting rather
than a Theme role because it controls time, not colour composition. Lissajous Hold Slow keeps its
fixed phosphor-style fade, and stroke width remains product-owned.

### Spectrum

```
CHART_FILL_OPACITY                 0.16   Fixed area opacity per series
```

Spectrum, Polar Level, Stereo Map and the classic Waveform share the fixed opacity from
`src/lib/chartFill.js`. A constant alpha keeps the same level equally visible at different
heights. It also preserves the contrast of two overlapping Spectrum curves without stacking
a separate history layer on each live fill. Spatial Scope keeps its separate 20% speaker field.

### Stereo Map

```
CHART_FILL_OPACITY                0.16   Fixed curve area fill opacity
```

`CHART_FILL_OPACITY` from `src/lib/chartFill.js` is shared by all four modes, live and Snapshot
palettes, Dock, and Theme Preview. Position blends the module-local Primary
and Secondary data roles over the transition width selected by the panel's **Color Blend** setting;
Correlation and Mono Loss use the module-local Critical, Warning, and Safe ranges; M/S Ratio uses
Primary for Mid and Secondary for Side. The panel's independent **Energy Fade Strength** transforms
each measured per-band opacity while drawing. Neither display setting enters the analysis request
key. Stereo Map uses the shared chart trace width.

### Waveform

```
CHART_FILL_OPACITY             0.16   Fixed classic envelope fill opacity
```

`CHART_FILL_OPACITY` from `src/lib/chartFill.js` is shared by Workspace, Dock, Live, Snapshot,
and Theme Preview, and applies only while **Frequency Color** is off. Frequency Color remains fully opaque because its palette is the waveform body rather
than an overlay; Spectral Centroid is unaffected.

---

## Text Casing Conventions

Put the intended casing in the source string. The Source Transport source chip is a specific
exception. It styles its Title Case source label as uppercase on screen.

| Casing                                  | Used for                                                                                                                                                                               | Examples                                                                               |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **ALL CAPS**                            | Live state / transport chips only — read as indicator lights                                                                                                                           | The Source Transport's `LIVE` / `FILE` source and its `START` / `STOP` / `OPEN` action |
| **Title Case** (minor words lowercased) | Everything else informational: panel titles, metric names, meter captions, menu section headers, footer labels, settings rows + options, shortcut descriptions, tooltips, placeholders | `TP Max`, `Correlation`, `Open at Login`, `Save as Preset…`                            |
| **Sentence case**                       | Full sentences / messages: status text, empty states, error & help text, gesture hints                                                                                                 | `Up to date`, `No stats selected`, `Combo unavailable, try another`                    |
| **Canonical**                           | Acronyms & units keep their standard form                                                                                                                                              | LUFS, LU, dB, %, LRA, PSR, PLR, TP, L/R/C/LFE                                          |

Minor words (a, an, the, and, or, at, to, of, on, for, in, by, vs, via…) stay lowercase in Title
Case unless they are the first or last word. Follow the lowercase `aria-label` convention in
[`AGENTS.md`](../AGENTS.md#code-style) for screen-reader-only labels.
