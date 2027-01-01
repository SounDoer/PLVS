# Components

[Design System](README.md)

Use [Foundations](foundations.md) for scale names and [Layout](layout.md#surface-selection)
for placement, width limits and scrolling. Start with the shared component and pass
view-specific placement from its caller.

## Choosing a control

- Use a native HTML element when it provides the needed interaction. The shared `Label` styles a
  native `label` and connects it to a control with `htmlFor`. Use headings for sections and text for
  captions that stand on their own.
- Use the existing Radix-backed wrappers for dialogs, selects, and popovers. They supply behavior
  such as focus management, keyboard navigation, and dismissal. PLVS applies its own styling and
  wires the controls to the feature.
- Implement PLVS-specific behavior in the owning component. For example, `RangeInput` adds the
  value tooltip and gesture lifecycle around a native slider, while instruments own their plots
  and measurement interactions.

| Component                     | Font                  | Height    | Radius               | Horizontal inset                                 |
| ----------------------------- | --------------------- | --------- | -------------------- | ------------------------------------------------ |
| Button, Input, Select trigger | M                     | S         | S                    | 8                                                |
| Standalone icon button        | Standalone icon scale | S, square | S                    | Centered                                         |
| Menu option                   | M                     | Minimum M | S                    | 8 for ordinary text, reserve room for indicators |
| Panel title                   | M                     | S         | Inherited from panel | Follow the panel                                 |
| Tooltip                       | M                     | Content   | M                    | 8                                                |

Center text vertically. Use at least Height M for ordinary menus and management rows.
Use the [shared control styles](../../src/components/ui/controlStyles.js) and
[profile dimensions](foundations.md#derived-dimensions) for [Switch](../../src/components/ui/switch.jsx),
[Checkbox](../../src/components/ui/checkbox.jsx) and the [slider](../../src/components/ui/range-input.jsx).
Size their rows independently.

## Buttons

| Primitive    | Where                                                         | Use                                                                                                    |
| ------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `Button`     | [ui/button.jsx](../../src/components/ui/button.jsx)           | Text actions at Font M or square icon actions with `size="icon"`. Both use Height S                    |
| `IconButton` | [IconButton.jsx](../../src/components/IconButton.jsx)         | Shell-level icon actions with a neutral hover fill and a tooltip                                       |
| `IconAction` | [ui/icon-action.jsx](../../src/components/ui/icon-action.jsx) | Icon actions inline in a row or header. Neutral hover fill and brighter icon by default                |
| `LinkButton` | [ui/link-button.jsx](../../src/components/ui/link-button.jsx) | Text that reads as a link with no box and Tertiary text that turns Primary on hover                    |
| `MenuRow`    | [ui/row.jsx](../../src/components/ui/row.jsx)                 | A full-width row that is itself the click target for menu items, picker options, disclosure headers    |
| `RowAction`  | [ui/row.jsx](../../src/components/ui/row.jsx)                 | The main click target of a row whose container paints the hover and holds a handle or trailing actions |
| `TabButton`  | [ui/tab-button.jsx](../../src/components/ui/tab-button.jsx)   | One tab in an underlined strip or a borderless panel header                                            |
| `DragHandle` | [ui/drag-handle.jsx](../../src/components/ui/drag-handle.jsx) | The grip that starts a reorder or placement drag                                                       |
| `AddButton`  | [AddButton.jsx](../../src/components/AddButton.jsx)           | The dashed "add a new item" slot                                                                       |

`Button` variants are Primary (`default`), `secondary`, `ghost`, `quiet`, `outline`, `destructive`,
and `link`. Use `quiet` for low-emphasis controls with muted idle text and a neutral highlight.
A dialog's dismissing action is `ghost`. Its confirming action is Primary or `destructive`.
`Button` renders a native `button` and defaults to `type="button"`. Use `type="submit"` for a
button that submits a form.

The [app header](../../src/components/AppHeader.jsx) uses `IconButton` for shell-sized actions with a
built-in tooltip. The [Files menu](../../src/components/FileAnalysisHistoryMenu.jsx) uses
`Button size="icon"` for its control-sized popover trigger and `IconAction` for a trailing row
action. Use these placements to choose among the three icon action shapes.

`src/components/ui/rawButtonContract.test.js` lists every hand-written button that remains, each
with its reason, and fails when a new one appears. A one-off control stays hand-written. A second
control of the same kind is the signal to add a primitive.

### Icon targets

- Standard standalone icons sit in a Height S square. The hover fill covers the full
  target. Keep this size for the app toolbar.
- Panel headers and management lists use Compact actions. Add 4px on each side of the
  standalone icon (22px total at Default). Keep row and header heights unchanged.
  See [compact actions](../../src/index.css) and [panel headers](../../src/lib/shellLayout.js).
- Leave zero gap between adjoining header or management icons and 8px between text actions.
- Panel titles use text alone by default. Keep module icons in Panels, Add Panel and the
  Dock module editor. The internal `SHOW_PANEL_TITLE_ICON` switch restores the icon in the
  width of the chart label column plus a 4px gap.
- Use 1em for an icon paired with text. Leave 4px between them. Use Lucide's stroke of 2 on a 24-unit
  canvas with round caps and joins and single-tone `currentColor` (no mixed
  stroke opacities) for both ordinary UI controls and the nine custom metering
  panel icons in [panelIcons.jsx](../../src/components/icons/panelIcons.jsx).
  Preserve specialized marks such as checkmarks.

## Source transport

The horizontal transport pill uses Height S and Font M. Size its three regions
from LIVE, a tabular `000:00:00` readout and CANCEL, including icons and gaps. Reserve
space through `999:59:59` and expand by one character per additional hour digit. The source has 12px left and 8px right
padding. Center the readout and action with 4px and 8px padding per side,
respectively. Use Sans 600 for source and action labels and Sans 400 for status text.
Measure and render timecodes with the same tabular digits and proportional colons. As space runs out, collapse the controls to icons first, then
hide the entire status readout.

The [source selector](../../src/components/SourceTransportCluster.jsx) keeps the
toolbar visible [while open](layout.md#auto-hidden-bars). See [activity colors](theme.md#activity-and-feedback).

## Fields and selects

Share text and numeric field styling. Preserve each editor's commit, cancel,
validation and draft behavior. Reserve the widest expected formatted number,
including the sign and decimal point, plus 16px total horizontal padding and
2px total border. For example, a six-character Mono field for −100.0 needs
at least 6ch + 18px at the input's font. Allow for any inset controls separately.
Keep the field stable while typing. Allow horizontal scrolling during exceptional
long edits. Preserve enough room to identify the edited metric.

Pass the same variant to `SelectTrigger` and `SelectContent` in
[select.jsx](../../src/components/ui/select.jsx). All use Height S and Font M.
Use `inline` in ordinary rows, `flush` for Settings and `field` for the bordered
Theme Editor control. Keep width and column placement in the caller.

Reserve the border space at rest. Hover adds the neutral fill. Keyboard focus,
editing and opening restore the border. Invalid drafts use a solid Danger border.
Search and multiline fields keep visible boundaries. Read-only values stay readable.
See [forms](layout.md#forms) for reflow.

## States and motion

Use the [shared timing names](foundations.md#motion). Apply Instant to hover, press,
focus, selection, validation, checkbox changes and explicit overlay opening or dismissal.
The switch thumb, disclosure arrow and Settings slide use one Short transition.
Preserve close callbacks. While reordering, follow the pointer directly, move neighbors
aside within Short and commit on release.

- Transparent controls use the [neutral hover fill](theme.md#surface-effects) for hover,
  keyboard focus, press and open menus. Clear the trigger highlight when the menu closes
  even if a configuration remains active. Use the same fill for Radix highlight and
  keyboard selection. Filled buttons keep their derived hover colors.
- Use the accent for checks, checked tracks and slider progress. The unchecked track
  uses Input. Keep the thumb opaque. Switch hover or focus adds an inset Border stroke.
  Slider hover or focus uses Neutral Hover on the thumb, changing to the accent on adjustment.
- Dark and Light segmented selection uses neutral fill and primary text. Use hollow
  muted circles for inactive options and solid accent circles for active options.
- Apply [disabled strength](foundations.md#opacity-and-elevation) once. Suppress hover
  reactions and use the standard arrow cursor.
- In a no-data state hide only unavailable markers. Leave rails, axes, labels and controls legible.

### Focus

[Keyboard navigation](../../src/lib/keyboardNavigation.js) sets `data-keyboard-nav` on Tab
and clears it on pointer press. [Global styles](../../src/index.css) replace the default
browser outline with a 2px `--ring` outline and 1px offset on `:focus-visible` in this mode.
Gate neutral keyboard highlights the same way. Show focus and activate controls immediately,
independent of tooltip timing or intentional focus-tip opt-outs.

Use the shared ring. [Color contract tests](../../src/components/ui/themeColorContract.test.js)
reject local `focus-visible:ring-*` and `focus-visible:outline-*` utilities.
Menu and list keyboard highlights use `focus:bg-ui-hover` independently of the ring.

## Tooltips and popovers

Passive help uses Delay for intentional keyboard focus or non-touch pointer movement
with no buttons pressed. A tap can synthesize mouse entry and a layout change can put a
new control under a stationary pointer. Neither starts dwell. Cancel pending and visible
tips on touch, exit, blur or a change of action. Focus restoration alone must leave tips closed.
Chart probes and slider feedback are Instant. Data updates must never restart dwell.

Hover previews use Delay to open and allow another Delay to cross into the preview.
Cancel dismissal on re-entry and cancel pending opens on window blur. Keep explicit
opening and pinning immediate. Apply this to panel gesture help, file details and
interactive warnings. The tray picker uses Delay on entry and exit and cancels dismissal
when the pointer reaches the submenu.

- Use [`HoverTip`](../../src/components/HoverTip.jsx) for brief, passive help. Use
  `useHoverTip` when an existing element needs to be the anchor. Spread its `hoverProps`
  on the hover target and pass a stable `identity` for controls that switch actions in place.
  Keep the accessible name on the control itself. In-app tooltips use this shared themed
  surface in place of a native `title` tooltip.
- For an inline icon button, pass `tip` to `IconAction` to anchor its tooltip to the button while
  preserving its position and accessible name. Web Display places the tip below the panel
  action to keep the button visible at the top edge of the viewport.
- Use [`TruncatingLabel`](../../src/components/TruncatingLabel.jsx) for a single line with an end
  ellipsis. It reveals the full label on hover or keyboard navigation when the text is clipped. For a custom label,
  pass a custom `clipped` check to `useTruncationTip`.
- Use [`Popover`, `PopoverTrigger`, and `PopoverContent`](../../src/components/ui/popover.jsx) for
  anchored menus, settings, or details the user can keep open. `PopoverContent` owns the shared
  surface, layer, and default positioning. File Summary details use
  [`FileDetailPopover`](../../src/components/FileDetailPopover.jsx) for hover preview and click to
  keep the details open. Their content uses the same compact padding as `HoverTip`,
  `0.5rem` on each side and `0.25rem` above and below.

When information is needed to identify an item or complete an action, provide a visible or
keyboard-accessible way to reach it. Use hover for optional help or to reveal text whose full
content is already available to assistive technology.

Use [MiddleTruncatedText](../../src/components/MiddleTruncatedText.jsx) to preserve identifying suffixes.
The single-row Dock header centers tips within its native height. It can use
the remaining window width and clips exceptionally long details to one line.
Settings exposes the complete download error in a selectable disclosure.

Keep tips passive regardless of length. For lengthy information use a dedicated
keyboard-accessible detail view. Keep essential content available without scrolling
inside a tooltip. See [overflow](layout.md#overflow) for wrapping and clipping.

## Dialogs

[DialogContent](../../src/components/ui/dialog.jsx) owns the scrim, layer, centering,
Radius M and the 12px horizontal and 8px vertical insets. The sizes `sm`, `md`
and `lg` map to Width S, M and L. With `custom`, the caller owns both the width
and its cap.

### Initial focus

Open an ordinary modal with focus on the dialog itself. Keep the shell and its controls
free of focus highlights, even when the opener had a keyboard ring. The first Tab moves
to the first available control. Shift+Tab from the shell moves to the last. From there,
keep focus inside the modal and use the shared [keyboard feedback](#focus). Closing a
child menu returns focus to its trigger. Preserve the dialog's return target on dismissal.

Use an explicit initial target only when the user can start typing immediately or a
decision needs a safe default. Put the safe action first in an `alertdialog` (Cancel or
Deny). For a different target, prevent the default in `onOpenAutoFocus` and focus that
control, as the crash report does for Later.

### Composition

Choose the layout by what the user needs to decide. The six reference windows below
use four compositions of the same primitives.

| Layout               | Reference windows                       | Composition                                                                                                            |
| -------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Confirmation         | Reset PLVS to Default                   | Width S. State the consequence first. Use a short action row without a divider.                                        |
| Review               | Import Complete Setup, Library Conflict | Width M. Align labels and values in an unframed table, or explain the outcome of each choice in a definition list.     |
| Selection or form    | Export Saved Items, Close PLVS          | Width M for a picker, S for a short form. Keep related choices in one window and show selection totals by the actions. |
| Details and progress | Software Update                         | Width L. Let release notes or report details scroll. Keep progress, errors and the action they affect together.        |

Use the following spacing inside the [surface insets](layout.md#surface-selection).

- Use DialogTitle alone or group it with its description or drag handle in DialogHeader.
  The title occupies at least Height S at Font M, semibold, Primary. DialogDescription
  uses Font M, regular, Secondary, with 4px above it. A long description can scroll with the body.
- Use DialogBody for the scroll region. Leave 12px after introductory text. For a
  form or picker directly below a title, use `<DialogBody compact>` for an 8px gap
  and 4px of clearance inside the scroll region for the focus ring. Prefer alignment and space
  over nested frames, shaded headers or alternating fills. Use at least Height M for
  single-line list rows. Allow wrapping for longer content. Align counts to the right
  with tabular digits. Equal counts do not establish that two collections match.
- Use one Border rule below column headings. Separate picker groups with a rule and
  8px on either side. A group checkbox selects or clears the group and shows a minus
  for partial selection. Its adjacent disclosure only changes visibility. Preserve
  selection across collapse, native picker cancellation and failed writes.
- Place a dialog-wide status warning 4px below the title, above the controls. Use
  the feedback warning color, a warning icon and a short message without a frame.
  Remove the space when the warning clears. Put a local failure immediately below
  the affected control or device row so the user can correct it in place.
- Place a brief DialogNotice 8px below the body for a decision-critical exception.
  Pair a warning icon with explicit wording. Keep long lists of adaptations in the
  body. A short confirmation can use a plain consequence instead of an icon.
- DialogFooter has 12px above it and 8px between actions. Use `divided` after
  structured content to add a 1px Border rule and 8px of space below the rule.
  Wrap actions before clipping them. Keep the title, critical notice and actions
  visible while the body scrolls. Let the shell scroll if even these regions cannot fit.
- Use destructive styling for loss, removal or replacement. Use Primary for routine
  navigation, saving and granting access. Preserve the original dismissal, initial
  focus, authorization and busy guards. A conflict may require an explicit resolution.

Use the same content and spacing in Dock. Native hosts still measure their own
height and handle their own window events. Reserve inset surfaces for independently
scrollable technical material such as a crash payload. Keep the custom Theme Preview
and editor tab layouts.

Draggable, non-modal windows (the Theme and Loudness Profile editors, the feedback form) share
`FLOATING_WINDOW_CLASS` from [surfaceStyles.js](../../src/components/ui/surfaceStyles.js) and add only their own width and height.

## History and panel messages

- Keep PanelNotice local to the full panel, including the header. Preserve
  its status announcement, click-through behavior and wrapping. Show and dismiss it immediately.
  Show a single central message. Temporary action feedback takes priority over unavailable features, then ordinary empty states. Restore the underlying state on dismissal. Use 90% Panel Surface behind History Is Off.
- Keep the plot at full size when an optional layer is unavailable. Use
  PanelNotice's `unavailable` for a feature failure such as 3D Surface.
  In Spatial Scope, silently omit missing Frequency Bands in Live, File and
  Snapshot. Keep the broadband contours and enabled Energy Centers visible.
  Show an empty state when channel readings or speaker directions are missing.
- Use Font M Regular and Secondary Text for empty, loading and failure messages. Preserve
  Snapshot's 150ms delay before showing a loading overlay to avoid flicker
  on short reads. It is a wait threshold, independent of motion duration.
- Exercise History Length Off and the 10 min default. Keep storage warnings
  distinct from transport errors. Recovery must clear only the relevant
  warning. Check panel help for Live, File and Snapshot separately.
