# Foundations

[Design System](README.md)

## Interface Size

Small, Default, Large and Extra Large are user preferences. Default is the
startup choice. Font, Height and Width each have their own S, M and L levels.
Choose a level by property, independently of the user's current profile.

### Base values

| Property        | Small | Default | Large | Extra Large |
| --------------- | ----: | ------: | ----: | ----------: |
| Font S          |    10 |      11 |    13 |          15 |
| Font M          |    12 |      14 |    15 |          18 |
| Font L          |    16 |      18 |    21 |          24 |
| Height S        |    24 |      26 |    28 |          32 |
| Standalone icon |    14 |      14 |    16 |          18 |

### Derived dimensions

| Property                                      | Rule                                                      | Default |
| --------------------------------------------- | --------------------------------------------------------- | ------: |
| Height M                                      | Height S + 4                                              |      30 |
| Height L                                      | Height S + 8                                              |      34 |
| Width Base                                    | max(Font M, 13)                                           |      14 |
| Width S                                       | Width Base × 24                                           |     336 |
| Width M                                       | Width Base × 32                                           |     448 |
| Width L                                       | Width Base × 40                                           |     560 |
| Switch height, checkbox side and slider thumb | Two thirds of Height S, rounded to the nearest even pixel |      18 |
| Switch width                                  | Twice switch height − 4                                   |      32 |
| Switch thumb                                  | Switch height − 4                                         |      14 |
| Slider track thickness                        | Half the slider thumb                                     |       9 |
| Editor and dialog height cap                  | Height M × 20                                             |     600 |

Width Base is used only for preferred surface widths. Small keeps 12px text
and uses a 13px base for widths of 312, 416 and 520px. This leaves room for
fixed spacing and icon targets. Surfaces still fit the available viewport.

[interfaceScale.js](../../src/preferences/interfaceScale.js) computes these dimensions.
[interfaceSize.js](../../src/preferences/interfaceSize.js) resolves the selected profile
over the Small baseline in [data.js](../../src/preferences/data.js).
[applyLayoutToDocument](../../src/preferences/applyDocumentTheme.js) publishes it to
desktop surfaces including accessory WebViews. Use the shared scale for CSS, JavaScript
and native geometry. Local font changes must leave profile widths unchanged.

Use variables such as `--ui-font-m`, `--ui-height-s`, `--ui-width-l`, `--ui-icon`
and `--ui-height-cap`. For the controls that consume them see [Components](components.md).

## Typography

Choose size independently of weight, family and color.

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

Sans uses Inter. Mono uses JetBrains Mono. Use tabular figures for measurement readouts. Ordinary chart ticks use proportional figures to keep signed labels within the rail.
Reserve Tight (1.0) for compact single-line technical text. Use Normal (1.5)
for wrapping content. Center text within fixed controls. Line height controls the
text box and does not set the control height.

Use Primary for main content, Secondary for supporting labels and Tertiary for quiet
details. See [text contrast and stored keys](theme.md#text-contrast-and-stored-keys)
for the built-in mixes. Follow [instrument rules](data-visualization.md#axes-and-readouts)
for measurements.

### Text casing

Put the intended casing in the source string. The Source Transport source chip is a specific
exception. It styles its Title Case source label as uppercase on screen.

| Casing                                  | Used for                                                                                                                                                                                         | Examples                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| **ALL CAPS**                            | Live state / transport chips only — read as indicator lights                                                                                                                                     | The Source Transport's `LIVE` / `FILE` source and its `START` / `STOP` / `OPEN` action |
| **Title Case** (minor words lowercased) | Everything else informational, including panel titles, metric names, meter captions, menu section headers, footer labels, settings rows + options, shortcut descriptions, tooltips, placeholders | `TP Max`, `Correlation`, `Open at Login`, `Save as Preset…`                            |
| **Sentence case**                       | Full sentences / messages including status text, empty states, error & help text, gesture hints                                                                                                  | `Up to date`, `No stats selected`, `Combo unavailable, try another`                    |
| **Canonical**                           | Acronyms & units keep their standard form                                                                                                                                                        | LUFS, LU, dB, %, LRA, PSR, PLR, TP, L/R/C/LFE                                          |

Minor words (a, an, the, and, or, at, to, of, on, for, in, by, vs, via…) stay lowercase in Title
Case unless they are the first or last word. Follow the lowercase `aria-label` convention in
[`AGENTS.md`](../../AGENTS.md#code-style) for screen-reader-only labels.

## Spacing and shape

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

Use `--ui-space-0` through `--ui-space-3` or matching Tailwind utilities. Radius S, M
and Full map to `rounded-xs`, `rounded-md` and `rounded-full` in [index.css](../../src/index.css).

## Opacity and elevation

- Apply disabled foreground strength once at 50% to labels, counts and icons on the same surface.
  Preserve muted fills and checked cues.
- Flat omits the shadow. Raised uses one shared shadow for Settings, menus, tooltips,
  editors and dialogs. Keep both layers fixed across profiles. Their x, y, blur and
  spread are `0 8 24 −8` and `0 2 8 −4`. See [Theme](theme.md#surface-effects) for colors.
- Keep the black modal scrim at 60%. Apply 4px backdrop blur to Settings only.
  Preserve each surface's modal behavior. [Surface Opacity](theme.md#structural-surface-opacity)
  controls the window background independently.

## Motion

| Name    | Duration | Use                                                              |
| ------- | -------: | ---------------------------------------------------------------- |
| Instant |      0ms | State changes, explicit actions, measurement and slider feedback |
| Short   |    100ms | One transition for a physical change such as a switch sliding    |
| Delay   |    300ms | Intentional dwell or time to cross a gap                         |

Use [motion.js](../../src/lib/motion.js). Keep cancellation and pinning in the
[component](components.md#states-and-motion) and bar dismissal in the
[layout](layout.md#auto-hidden-bars). A loading threshold, the Esc preview
and the 1.2-second Workbench Locate cue have feature-specific timers.
Respect reduced motion. Use a static Locate edge in that mode and keep the smaller
Dock glow for the animated cue. Preserve the download spinner and indeterminate progress.

## Brand and app icons

[brand-icon-spec.mjs](../../scripts/brand-icon-spec.mjs) is the single source of truth for the
PLVS brand mark (`V2` open-aperture `P`) and all derived platform icons. Do not hand-edit
`src-tauri/app-icon.svg`, `src-tauri/tray-icon-*.svg`, or any file under `src-tauri/icons/`.
Regenerate all tracked outputs with `npm run icons:generate`, or pass `-- --export` to write
gitignored 1024px Light/Dark/Tinted source plates and cross-repo bare marks to
`artifacts/brand-icons/`.

| Surface / Identity                             | Presentation                             | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Windows (`.ico`), Tray, Website, Press Kit** | Frameless bare `P`                       | Keep `src-tauri/app-icon.svg` a single solid `fill` path with no `<defs>` gradients so [build-presskit.mjs](../../scripts/marketing/build-presskit.mjs) recolors black and white variants cleanly                                                                                                                                                                                                                                         |
| **macOS (`.icns`), Linux PNGs**                | Matte flat Apple HIG continuous squircle | Default `.icns` uses Obsidian `#111114`; `--export` pairs it with Warm Porcelain `#f7f4ef`. Omit baked glow, sheen and shadows so macOS Liquid Glass renders without conflict                                                                                                                                                                                                                                                             |
| **macOS 26 (`icon.icon`)**                     | Layered Icon Composer document           | The plate is a container, not part of the brand, so it follows the icon style chosen in System Settings: Warm Porcelain `#f7f4ef` in Default, even in Dark Mode; Obsidian `#111114` in Dark; a white mark in Tinted and Clear. The mark opts out of glass effects; macOS masks the plate and adds its edge highlight. Earlier versions show the Light bitmap that Xcode adds to `Assets.car`, not the `.icns`. Building it needs Xcode 26 |
| **macOS menu bar (`tray.png`)**                | Black 44px template                      | 22pt at 2x with a 16pt mark whose straight edges land on even pixels. macOS colors it for the menu bar; Windows and Linux use the 32px dark and light glyphs                                                                                                                                                                                                                                                                              |
| **iOS**                                        | Full-bleed opaque square                 | No transparent corners; OS applies the icon mask                                                                                                                                                                                                                                                                                                                                                                                          |
| **`stable` and `preview`**                     | Calibrated Amber (`#e57c0e`)             | Share one production brand identity across desktop packages                                                                                                                                                                                                                                                                                                                                                                               |
| **`dev`**                                      | Instrument Cobalt (`#008ad9`)            | Wired via [tauri.dev.conf.json](../../src-tauri/tauri.dev.conf.json) to `src-tauri/icons/dev/` so local dev instances stay distinct from installed builds                                                                                                                                                                                                                                                                                 |

In-app UI iconography uses `lucide-react` for general controls and
[panelIcons.jsx](../../src/components/icons/panelIcons.jsx) for the nine metering panels; see
[Icon targets](components.md#icon-targets).
