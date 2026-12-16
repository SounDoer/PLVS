# Pointer Control

Pointer Control moves the operating-system pointer onto a named PLVS control for unattended
tutorial recording. It never presses, scrolls or types ([ADR 0043](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0043-tutorial-pointer-moves-but-never-clicks.md));
the operation that follows is an ordinary Agent Control command.

Command syntax and arguments are in [`generated/commands.md`](generated/commands.md).

## Targets

A target is a name that a mounted component declared, never a selector, label or coordinate. Names
are a kind and a key, such as `toolbar:presets`, `panel:<panelId>:settings` or `quick-tour:primary`.
`ui targets` lists the names currently on screen and `ui locate --target` reports one target's
rectangle in CSS pixels relative to the main WebView; see [UI Navigation](ui.md).

| Kind                                        | Names                                                                                                                            |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `toolbar`                                   | `transport`, `clear`, `sources`, `open-file`, `loudness-profile`, `panels`, `views`, `presets`, `settings`, `status`             |
| `panel`                                     | `panel:<panelId>` and its parts `settings`, `help`, `pin`, `fullscreen`, `close`, `body`, `history`, plus `panel:<panelId>:tab`  |
| `panel-control`                             | `panel-control:<panelId>:<control>`, one per Panel Settings row; a dropdown row names its trigger                                |
| `source-group`, `source`                    | Sources groups `mixes`, `output`, `input`, `applications`; `source:<deviceId>`, `source:<mixId>`, and `source:default` rows      |
| `panels-menu`, `add-panel`                  | `panels-menu:<panelId>` rows and `panels-menu:add`; `add-panel:<moduleId>` in the Add Panel list                                 |
| `preset`, `presets-menu`                    | `preset:<presetId>` rows; `presets-menu:name` and `presets-menu:add`                                                             |
| `loudness-profile`, `loudness-profile-menu` | `loudness-profile:<profileId>` and `loudness-profile:off` rows; `loudness-profile-menu:add`                                      |
| `view`                                      | `alwaysOnTop`, `hidePanelHeaders`, `hideAxesAndLabels`, `hideWindowFrame`, `autoHideControls`, `surfaceOpacity`, `glass`, `dock` |
| `settings-section`, `setting`               | One per Settings section; `setting:<id>` uses the Settings control catalogue ids, such as `setting:appearance.interfaceSize`     |
| `file-report`                               | `export`                                                                                                                         |
| `quick-tour`                                | `primary` (Start Tour, Next or Finish), `back`, `close`, `dismiss` (Not Now)                                                     |
| `welcome`                                   | `continue` on the first-launch Welcome to PLVS dialog                                                                            |
| `status-help`                               | `status-help:<id>:<topic>` for a rendered Troubleshooting link in either Status presentation                                     |
| `status-action`                             | `status-action:<id>` for a status notice's action link, such as `status-action:update` (View Update Details)                     |
| `dock`                                      | `transport`, `toolbar`, `restore` in the strip's right control column                                                            |
| `dock-toolbar`                              | `clear`, `sources`, `loudness-profile`, `panels`, `views`, `presets`, `status` in the Dock toolbar                               |

The Dock toolbar and editor are separate WebViews. They report their own named targets to the main
window, so `ui targets` lists them with `surface: "dock-header"` or `"dock-editor"`, `ui locate`
reports their rectangles in that WebView's CSS pixels, and `pointer move` places the pointer with
that window's position. A Dock editor reuses the same row names as the normal menus, such as
`preset:<presetId>` and `source:<deviceId>`.

## Moving

`pointer move --target <id> [--duration-ms <n>]` moves from wherever the pointer is to the centre
of the target's visible rectangle along an eased path and returns when it arrives.
The owning WebView clips the rectangle to its viewport and enclosing scroll areas.
The default is 600 ms. Set it to 0 to jump.
With Auto-hide Controls on, a `toolbar:` target reveals the toolbar first, as a pointer reaching the
top of the window does. Hidden targets fail with `uiTargetNotVisible` and undeclared ones with
`uiTargetNotFound`. A move
leaves the global revision and the UI generation unchanged, but requires `--expected-revision`.

The pointer moves for real: hover feedback, hover tips and chart hover probes appear because the
pointer rests there. While a move runs, the pointer is not the user's.

## Platforms

Windows moves the pointer with `SetCursorPos`, which the system follows with ordinary mouse-move
messages. macOS warps it and posts a mouse-moved event; the event, and with it hover, needs
Accessibility permission for the running build. macOS resolves each target from its owning
WebView's visible native client, so native title bars do not shift the pointer above its control.
Linux reports the capability as unavailable,
matching its recording, which cannot include the pointer.
