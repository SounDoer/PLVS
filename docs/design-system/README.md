# PLVS Design System

Use this guide for the desktop app, including Dock and native accessory windows.
All dimensions are CSS pixels unless specified otherwise. The
[website](https://github.com/SounDoer/PLVS-Website/blob/main/DESIGN.md) and
[P4 hardware](../hardware-display-protocol.md) have separate references.

## Find the rule

| If you are changing…                                     | Start here                                                                                          | Implementation                                                                                                                               |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Type, scale, spacing, shape, opacity or timing           | [Foundations](foundations.md)                                                                       | [Interface scales](../../src/preferences/interfaceScale.js), [preferences](../../src/preferences/data.js), [motion](../../src/lib/motion.js) |
| Brand mark, app icons or custom panel icons              | [Brand & app icons](foundations.md#brand-and-app-icons), [Icon targets](components.md#icon-targets) | [Brand spec](../../scripts/brand-icon-spec.mjs), [Panel icons](../../src/components/icons/panelIcons.jsx)                                    |
| A control, its states, keyboard behavior or help         | [Components](components.md)                                                                         | [Shared controls](../../src/components/ui/), [styles](../../src/index.css)                                                                   |
| A form, panel, floating surface, workspace or Dock       | [Layout](layout.md)                                                                                 | [Shell](../../src/lib/shellLayout.js), [surfaces](../../src/components/ui/surfaceStyles.js), [Dock](../../src/dock/dockSizing.js)            |
| Color roles, overrides or contrast                       | [Theme](theme.md)                                                                                   | [Role registry](../../src/theme/themeRoleRegistry.js), [recipes](../../src/theme/themeRecipes.js)                                            |
| Measurements, axes, grids, traces or instrument behavior | [Data visualization](data-visualization.md)                                                         | [Panels](../../src/components/panels/), [chart fill](../../src/lib/chartFill.js)                                                             |

For example, to change a Presets menu, use [surface selection](layout.md#surface-selection)
for its width and scrolling, [tooltips and popovers](components.md#tooltips-and-popovers)
for disclosure, and [buttons](components.md#buttons) for row actions.

## Principles

| Owner            | Responsibility                                          | Example                                   |
| ---------------- | ------------------------------------------------------- | ----------------------------------------- |
| Foundation       | Define reusable values and relationships                | Font M is 14 at Default                   |
| Shared component | Select values, combine states and implement interaction | Button uses Font M, Height S and Radius S |
| View             | Supply content, behavior and layout                     | An editor places Save beside Cancel       |

Name sizes by property and scale. A change to Font M reaches all its consumers.
A change specific to buttons belongs in the shared button variant. Keep semantic
names for meaning such as warning, focus, a theme override or an instrument trace.

Keep one definition for each rule. Refer to shared sizes and timing by name in
component and layout guidance. Record recurring text combinations in the
[typography table](foundations.md#typography) without adding named Text Styles.

Protect the accuracy of measurements. A layout can adapt to limited space, but
it must never turn a clipped or interpolated number into a plausible reading.
Preserve the same interaction and feedback in normal, fullscreen and Dock views.

## Changing desktop UI

1. Find the nearest existing interaction. Read its caller and reuse a shared variant where it fits.
2. Change the owner in the table above. Keep placement local. Check consumers before removing
   a variable and migrate its source, consumers, tests and documentation together.
3. Update the relevant page in the same commit. Explain exceptions where they apply.
   The implementation on `main` is authoritative if the guide and the code disagree.
4. Run focused tests and the applicable checks below. Follow the
   [Agent Control workflow](../../AGENTS.md#agent-control) and the
   [rendering comparison procedure](../pitfalls.md#rendering-changes).

The desktop ESLint rule checks native HTML tooltip attributes, direct select/checkbox/range controls,
Radix overlay imports, and disabled cursor utilities across production source. CSS cursor declarations
on disabled controls are covered by a stylesheet contract. Use the standard arrow for disabled controls.

## Acceptance checks

| Change                   | What to verify                                                                                                                                                                                                                                              |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared sizes or controls | Exercise all four profiles in Dark, Light and a representative custom theme. Check signed decimals, long labels, clipping, keyboard focus, disabled states and action reachability. Test formulas and component states.                                     |
| Color or transparency    | Compare resolved foregrounds on actual surfaces. Inspect translucent surfaces at minimum opacity.                                                                                                                                                           |
| Panels                   | Compare Agent Control screenshots for the same input, dimensions and scale. Check line weight and compositing, narrow panels, six channels, fullscreen and both sides of Stats width transitions.                                                           |
| Menus, tips or editors   | Open at window edges and in short windows. Check independent scrolling, keyboard disclosure, focus return, menu holds, hover cancellation, Esc and reduced motion. Capture the desktop for native tips if needed.                                           |
| Workspace or Dock        | Test edge access against panel actions, frameless drag, first and last toolbar focus, horizontal scrollbar space, unitless Dock Stats and minimum and expanded sizes. Check native dimensions across display scales, monitor changes and restored geometry. |
| Responsive forms         | At Default compare the same Loudness Profile rules at 448px and 304px outer width. Cross the actual fit boundary at each profile. Check negative values, active edits, tab order and reordering.                                                            |
| Help and errors          | Try long application titles and download errors near window edges. Passive help stays passive and dedicated details remain reachable.                                                                                                                       |

Use the existing [visual walkthrough and comparison commands](../visual-and-capture-validation.md#ui-visual-walkthroughs)
for repeatable scenes. Inspect intentional pixel differences in the affected region.

## Firmware update presentation

Use the existing Settings update row, Status item, update dialog and Dock
accessory for Hardware Display. Keep the same release notes renderer, progress
bar and action layout. For firmware, show the current phase above the bar.
Use the same percentage for the text, fill and accessible value during
download and writing. Keep restart progress indeterminate. Name the failed
operation in Settings, Status and the dialog. Reserve **Firmware Update Failed**
for an installation or restart failure.
Show the display model, full USB serial, current and
target versions and the keep-connected warning before installation. Label the
confirmation **Install Firmware**. It acts only on that connected display.
Disable cancellation and dismissal through download, writing and restart after
confirmation. Keep the USB serial out of Status. Use a suffix in Device only
when model names collide.
