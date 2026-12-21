# Theme

[Design System](README.md)

## From authoring to rendering

| Stage      | Responsibility                                                                                                   | Entry points                                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Authoring  | Six Core Colors, purpose-specific Palettes and sparse Advanced overrides. Custom themes use the same schema.     | [Built-ins](../../src/theme/builtinThemesV2.js)                                                                                           |
| Resolution | Define roles, value kinds and dependencies. Compile recipes into one immutable CSS, Canvas and effects contract. | [Registry](../../src/theme/themeRoleRegistry.js), [recipes](../../src/theme/themeRecipes.js), [compiler](../../src/theme/compileTheme.js) |
| Binding    | Publish semantic and component tokens and select renderer values.                                                | [Runtime](../../src/theme/themeRuntime.js), [Canvas selectors](../../src/theme/themeCanvasSelectors.js)                                   |

Keep raw palette values and color derivation in the compiler. Use the resolved role
at the component or renderer. See [Data visualization](data-visualization.md) for stroke,
fill and instrument behavior and [Foundations](foundations.md) for layout.

Built-in neutral shell values are authored per color scheme and retained at runtime.
Dark and Light share the same orange Accent and Primary Data, blue Secondary Data,
red/orange/blue Frequency, green/amber/red Status, Interface semantic colours, and canonical
Inferno Intensity stops. Their neutral shell and content colours remain scheme-specific.

| Built-in | Workspace | Surface | Text    | Interface Accent | Primary Data | Secondary Data |
| -------- | --------- | ------- | ------- | ---------------- | ------------ | -------------- |
| Dark     | #070707   | #1C1C1C | #F2F2F2 | #D97700          | #D97700      | #008AD9        |
| Light    | #E7E7E7   | #FDF9F6 | #282828 | #D97700          | #D97700      | #008AD9        |

Workspace separates unframed panels. It feeds the shell directly. Changing it leaves
the panel hierarchy intact. Accent and Primary Data share an initial value and remain
independent when edited.

## Text contrast and stored keys

Use opaque mixes of text and surface colors. The percentages give the text contribution
in both built-ins. Applying alpha to an entire element also weakens its children.

| Text level | Contribution | Advanced override key       | CSS binding            |
| ---------- | -----------: | --------------------------- | ---------------------- |
| Primary    |         100% | `interface.text.primary`    | `--foreground`         |
| Secondary  |          80% | `interface.text.annotation` | `--ui-text-annotation` |
| Tertiary   |          65% | `interface.text.secondary`  | `--muted-foreground`   |

Stored names predate these levels. Preserve the keys on import, export and reset.
Use the final Panel Surface and Primary Text as mix inputs, including explicit overrides.
The first inherits Core Surface and the second inherits Core Text. Color on solid Accent,
Success, Warning and Danger inherits Primary Text unless independently overridden.
Both schemes use identical opaque sRGB recipes. Tertiary on Light Control measures
3.69:1. This known tradeoff keeps a distinct third level without an extra Light correction.
Retain 4.5:1 as a Visual Review target and verify enabled Primary and Secondary against
panel, workspace, menu and control backgrounds. Keep essential labels legible. Do not
silently change authored colors. Retired Selected Surface overrides are removed at ingress.

## Theme authoring

- Auto derives each role from the resolved inputs. Follow is an explicit reference and
  Custom is a fixed value. Retain existing explicit links even when Auto matches them.
  Count both as Modified. Filtered reset only applies to matches. Show the role's purpose
  on its name and its actual inputs and output on its mode. Editing a swatch makes one
  undoable change including the transition to Custom. Theme Colors copies values.
- Appearance Auto compares the relative luminance of resolved Panel Surface and Primary
  Text. The darker panel implies Dark. At equality retain the previous scheme. Let color
  gestures settle before switching. Explicit appearance never rewrites the palette.
  Preserve the source mode on duplication and the stored scheme for older documents.
- Within an editing session keep tab positions, Advanced filters and expansion, the
  temporary Intensity palette, and preview choices. Keep confirmations transient.
  Use a gradient with ordered handles. Insertion samples the gradient. Preserve original
  precision until movement. Edit interior stops in one percentage point steps.
- Theme Preview opens on Overview, Draft and Live. Keep both switches together after
  page navigation. Original uses the opening document. Visual Review compares readable
  color pairs, groups shared causes, and links back to the affected editable role.
  Disable the data switch during review. Findings are advisory.

The deterministic Semantic Gallery measures text and content contrast plus key data, snapshot,
Status, and Frequency distances in normal color, protanopia, deuteranopia, tritanopia, and
grayscale simulations. Targets and pass/fail results remain in its report as review evidence. They
do not gate a built-in Theme. These simulations are comparison aids. Review the rendered result and check that cues remain distinguishable beyond color alone.

## Surface effects

- [Raised shadows](foundations.md#opacity-and-elevation) use `--ui-shadow-color`.
  Default color is black. Opacity is 50% in Dark and 20% in Light.
- `--ui-neutral-hover` mixes the nearest surface 10% toward Primary Text in [index.css](../../src/index.css).
  Transparent controls inherit the mix. Use Raised for popovers, menus and Dock, Panel for
  panels and editors, and the local fill for Workspace, Muted and Control. Nested surfaces
  reset the base. Window opacity stays out of the mix. A global Panel mix left only two
  percentage points of separation on default Raised surfaces.
  See [control states](components.md#states-and-motion) for use. Filled Primary, Secondary and Destructive buttons mix their own fill 10% toward Primary Text.
- `interface.focusRing` supplies `--ring`. It follows Interface Accent unless overridden
  under **Advanced → Interface → Effects → Focus Ring**. See [Focus](components.md#focus).
- `--border` is opaque and `--input` aliases it. Use these directly on boundaries,
  dividers, outlines, range tracks and unchecked switches. Auto mixes Panel Surface
  16% toward Primary Text. Muted, Raised and Control mix 4%, 8% and 12% respectively. Advanced Border Color sets
  the final color. [Grid lines](data-visualization.md#grid-lines) use a separate role. Grid mixes Panel Surface toward Primary Text independently of Border and renders at full opacity.

## Structural surface opacity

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

## Semantic tokens

Use the shadcn tokens directly without adding `--ui-*` aliases.
See the [built-in snapshot](../../src/theme/__snapshots__/builtinThemesV2.test.js.snap)
for compiled values.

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

## Activity and feedback

The Status Palette is measurement-only except for the transport Live indicator, which deliberately
reuses Status Critical. Each instrument consumes Status through module-local resolved roles, so a
local override cannot recolor another module. Interface feedback inherits the Interface Palette
directly. Transport Snapshot reuses the shared History Primary family.

| Binding family                                                   | Role                                                                                          |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `--ui-level-{safe,warning,critical}`                             | Level Meter Level Zones and profile markers                                                   |
| `--ui-stats-{warning,critical}-value`                            | Stats and Dock Stats profile values                                                           |
| `--ui-vectorscope-correlation-*`                                 | Legacy correlation roles retained for theme round trips. The neutral marker uses Primary Text |
| Stereo Map Canvas `safeRange` / `warningRange` / `criticalRange` | Stereo Map status-based modes                                                                 |
| `--ui-waveform-{warning,critical}-range`                         | Loudness Profile breach portions                                                              |
| `--ui-feedback-{success,warning,danger}`                         | Application feedback on ordinary or tinted surfaces                                           |
| `--ui-activity-{live,snapshot}`                                  | Live capture, recording, and snapshot activity                                                |

Feedback and activity tokens supply foreground colors. Visual Review reports insufficient
contrast while preserving the authored relationships.

The retired `--ui-signal-good`, `--ui-signal-warn`, and `--ui-signal-bad` names exist only in the
frozen V1 migration path and must not be used by runtime consumers.

Success, Warning and Danger badges use solid semantic text on an opaque neutral fill.
Notices use a solid accent edge on a neutral fill. Keep invalid borders solid.
Avoid status washes and glows.

The [source transport](components.md#source-transport) is an exception. Mix the
Live or Snapshot activity color with opaque Control Surface (`--secondary`).
[Global CSS](../../src/index.css) defines the shell at 10%, action at 24%, action
hover at 36% and shell border at 50%. Use full activity color for text and icons.
Keep the action an edgeless oval. These mixes have no separate Theme Editor roles.

## Instrument colors

Shared History Primary and Secondary derive from Core data, independently of local Live
overrides. In OKLCH, move lightness 20% toward Panel Surface, retain 85% chroma and
rotate hue 30 degrees when chroma is at least 0.02. Palette history moves only lightness
10% toward Panel Surface. Selection follows Interface Accent. Use the final selection
for off-window hints. Preserve existing module exceptions.

Instrument traces are compiled from the V2 Primary Data, Secondary Data, Status, and Frequency
authoring roles. Components consume only the resolved `--ui-*` tokens below (or the equivalent
Resolved Theme Canvas bundle). They never derive colors locally.

History colours are the data-state colours used only while a retained Snapshot is selected. Shared
History Primary and History Secondary roles give Core Data traces their clear state identity.
Status, Frequency, and Intensity use one common Palette History recipe that preserves hue and
chroma and moves only lightness slightly toward the panel. Interface-derived monochrome ink stays
unchanged. Selection remains a separate recipe and is not recoloured by History treatment.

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

### Meter gradient

The gradient paints the Level Meter's appearance-only Gradient option and its Theme Preview swatch. Gradient and
Level Zones both follow the module's Safe, Warning, and Critical colours. A selected Snapshot
remaps the Gradient tokens to the same lightly toned Palette History values that Level Zones use.
There is no meter-specific History family and no additional Theme Editor control.

| Token                        | Role                            |
| ---------------------------- | ------------------------------- |
| `--ui-meter-gradient-top`    | Active decorative Critical stop |
| `--ui-meter-gradient-mid`    | Active decorative Warning stop  |
| `--ui-meter-gradient-bottom` | Active decorative Safe stop     |

### Spectrogram colormap

The Theme's Intensity Palette provides ordered stops. [spectrogramColormap.js](../../src/theme/spectrogramColormap.js) builds
the 256-entry LUT used by the Spectrogram renderers. Use it for area and density visuals. Line
traces use the resolved instrument colors above.
