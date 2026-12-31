<!-- Generated from the Agent Control schema builders by src/agentControl/publicSurfaceDocs.test.js.
     Do not edit by hand; run `npm run docs:agent-control` after changing the public surface. -->

# Agent Control — Command Catalog

Manifest version `1`. Entries are shown in stable presentation order.

| Command ID | CLI path | Execution / operation | Revision | Dry run | Output file | Risk |
| --- | --- | --- | --- | --- | --- | --- |
| `app.capabilities` | `capabilities` | runningApp / query | none | no | none |  |
| `app.inspect` | `inspect` | runningApp / query | none | no | none |  |
| `ui.inspect` | `ui inspect` | runningApp / query | none | no | none |  |
| `ui.show.settings` | `ui show settings` | runningApp / action | required | no | none | ordinary |
| `ui.show.panelSettings` | `ui show panel-settings` | runningApp / action | required | no | none | ordinary |
| `ui.show.themeEditor` | `ui show theme-editor` | runningApp / action | required | no | none | ordinary |
| `ui.show.loudnessProfileEditor` | `ui show loudness-profile-editor` | runningApp / action | required | no | none | ordinary |
| `ui.show.feedback` | `ui show feedback` | runningApp / action | required | no | none | ordinary |
| `ui.show.toolbarMenu` | `ui show toolbar-menu` | runningApp / action | required | no | none | ordinary |
| `ui.show.dockToolbar` | `ui show dock-toolbar` | runningApp / action | required | no | none | ordinary |
| `ui.show.panelHelp` | `ui show panel-help` | runningApp / action | required | no | none | ordinary |
| `ui.show.panelFullscreen` | `ui show panel-fullscreen` | runningApp / action | required | no | none | ordinary |
| `ui.show.addPanel` | `ui show add-panel` | runningApp / action | required | no | none | ordinary |
| `ui.show.sourceGroup` | `ui show source-group` | runningApp / action | required | no | none | ordinary |
| `ui.show.dropdown` | `ui show dropdown` | runningApp / action | required | no | none | ordinary |
| `ui.quickTour.start` | `ui quick-tour start` | runningApp / action | required | no | none | ordinary |
| `ui.quickTour.next` | `ui quick-tour next` | runningApp / action | required | no | none | ordinary |
| `ui.quickTour.back` | `ui quick-tour back` | runningApp / action | required | no | none | ordinary |
| `ui.action` | `ui action` | runningApp / action | required | no | none | ordinary |
| `ui.scroll` | `ui scroll` | runningApp / action | required | no | none | ordinary |
| `ui.reveal` | `ui reveal` | runningApp / action | required | no | none | ordinary |
| `ui.targets` | `ui targets` | runningApp / query | none | no | none |  |
| `ui.locate` | `ui locate` | runningApp / query | none | no | none |  |
| `ui.decide` | `ui decide` | runningApp / action | required | yes | none | risky |
| `ui.close` | `ui close` | runningApp / action | required | no | none | ordinary |
| `ui.cancel` | `ui cancel` | runningApp / action | required | no | none | ordinary |
| `window.inspect` | `window inspect` | runningApp / query | none | no | none |  |
| `window.resize` | `window resize` | runningApp / action | required | no | none | ordinary |
| `window.move` | `window move` | runningApp / action | required | no | none | ordinary |
| `window.hide` | `window hide` | runningApp / action | required | no | none | ordinary |
| `window.show` | `window show` | runningApp / action | required | no | none | ordinary |
| `window.locate` | `window locate` | runningApp / action | required | no | none | ordinary |
| `tray.inspect` | `tray inspect` | runningApp / query | none | no | none |  |
| `tray.open` | `tray open` | runningApp / action | required | no | none | ordinary |
| `tray.close` | `tray close` | runningApp / action | required | no | none | ordinary |
| `tray.activate` | `tray activate` | runningApp / action | required | no | none | ordinary |
| `window.maximize` | `window maximize` | runningApp / action | required | no | none | ordinary |
| `window.unmaximize` | `window unmaximize` | runningApp / action | required | no | none | ordinary |
| `window.minimize` | `window minimize` | runningApp / action | required | no | none | ordinary |
| `workbench.open` | `workbench open` | runningApp / action | required | no | none | ordinary |
| `workbench.quit` | `workbench quit` | runningApp / action | required | no | none | risky |
| `workbench.quitAll` | `workbench quit-all` | runningApp / action | required | no | none | risky |
| `update.inspect` | `update inspect` | runningApp / query | none | no | none |  |
| `update.check` | `update check` | runningApp / action | required | no | none | ordinary |
| `update.install` | `update install` | runningApp / action | required | no | none | risky |
| `update.showDetails` | `update show-details` | runningApp / action | required | no | none | ordinary |
| `pointer.move` | `pointer move` | runningApp / action | required | no | none | ordinary |
| `measurement.describe` | `measurement describe` | runningApp / query | none | no | none |  |
| `measurement.inspect` | `measurement inspect` | runningApp / query | none | no | none |  |
| `measurement.spectrum` | `measurement spectrum` | runningApp / query | none | no | none |  |
| `measurement.wait` | `measurement wait` | runningApp / wait | none | no | none |  |
| `measurement.waitUntil` | `measurement wait-until` | runningApp / wait | none | no | none |  |
| `measurement.resetHold` | `measurement reset-hold` | runningApp / action | required | no | none | risky |
| `measurement.resetTruePeakMax` | `measurement reset-true-peak-max` | runningApp / action | required | no | none | risky |
| `measurement.resetSamplePeakMax` | `measurement reset-sample-peak-max` | runningApp / action | required | no | none | risky |
| `view.describe` | `view describe` | runningApp / query | none | no | none |  |
| `view.inspect` | `view inspect` | runningApp / query | none | no | none |  |
| `view.update` | `view update` | runningApp / mutation | required | yes | none | ordinary |
| `view.reset` | `view reset` | runningApp / mutation | required | yes | none | ordinary |
| `module.list` | `module list` | runningApp / query | none | no | none |  |
| `module.describe` | `module describe` | runningApp / query | none | no | none |  |
| `workspace.applyLayout` | `workspace apply` | runningApp / mutation | required | yes | none | ordinary |
| `workspace.reset` | `workspace reset` | runningApp / mutation | required | yes | none | risky |
| `axis.describe` | `axis describe` | runningApp / query | none | no | none |  |
| `axis.inspect` | `axis inspect` | runningApp / query | none | no | none |  |
| `axis.shared.update` | `axis shared update` | runningApp / mutation | required | yes | none | ordinary |
| `axis.shared.reset` | `axis shared reset` | runningApp / mutation | required | yes | none | ordinary |
| `axis.panel.update` | `axis panel update` | runningApp / mutation | required | yes | none | ordinary |
| `axis.panel.reset` | `axis panel reset` | runningApp / mutation | required | yes | none | ordinary |
| `panel.describe` | `panel describe` | runningApp / query | none | no | none |  |
| `panel.update` | `panel update` | runningApp / mutation | required | yes | none | ordinary |
| `panel.reset` | `panel reset` | runningApp / mutation | required | yes | none | ordinary |
| `panel.holdSlow` | `panel hold-slow` | runningApp / action | required | no | none | ordinary |
| `panel.pin` | `panel pin` | runningApp / action | required | no | none | ordinary |
| `panel.rename` | `panel rename` | runningApp / action | required | no | none | ordinary |
| `panel.resetTitle` | `panel reset-title` | runningApp / action | required | no | none | ordinary |
| `panel.unpin` | `panel unpin` | runningApp / action | required | no | none | ordinary |
| `preset.list` | `preset list` | runningApp / query | none | no | none |  |
| `preset.describe` | `preset describe` | runningApp / query | none | no | none |  |
| `preset.rename` | `preset rename` | runningApp / mutation | required | yes | none | ordinary |
| `preset.delete` | `preset delete` | runningApp / mutation | required | yes | none | risky |
| `preset.reorder` | `preset reorder` | runningApp / mutation | required | yes | none | ordinary |
| `preset.save` | `preset save` | runningApp / mutation | required | yes | none | ordinary |
| `preset.update` | `preset update` | runningApp / mutation | required | yes | none | risky |
| `preset.apply` | `preset apply` | runningApp / mutation | required | yes | none | ordinary |
| `preset.export` | `preset export` | runningApp / query | none | no | optional |  |
| `preset.import` | `preset import` | runningApp / mutation | required | yes | none | risky |
| `theme.list` | `theme list` | runningApp / query | none | no | none |  |
| `theme.inspect` | `theme inspect` | runningApp / query | none | no | none |  |
| `theme.describe` | `theme describe` | runningApp / query | none | no | none |  |
| `theme.select` | `theme select` | runningApp / mutation | required | yes | none | ordinary |
| `theme.followSystem` | `theme follow-system` | runningApp / mutation | required | yes | none | ordinary |
| `theme.create` | `theme create` | runningApp / mutation | required | yes | none | ordinary |
| `theme.update` | `theme update` | runningApp / mutation | required | yes | none | ordinary |
| `theme.rename` | `theme rename` | runningApp / mutation | required | yes | none | ordinary |
| `theme.duplicate` | `theme duplicate` | runningApp / mutation | required | yes | none | ordinary |
| `theme.delete` | `theme delete` | runningApp / mutation | required | yes | none | risky |
| `theme.reorder` | `theme reorder` | runningApp / mutation | required | yes | none | ordinary |
| `theme.export` | `theme export` | runningApp / query | none | no | optional |  |
| `theme.import` | `theme import` | runningApp / mutation | required | yes | none | risky |
| `loudnessProfile.list` | `loudness-profile list` | runningApp / query | none | no | none |  |
| `loudnessProfile.describe` | `loudness-profile describe` | runningApp / query | none | no | none |  |
| `loudnessProfile.select` | `loudness-profile select` | runningApp / mutation | required | yes | none | ordinary |
| `loudnessProfile.create` | `loudness-profile create` | runningApp / mutation | required | yes | none | ordinary |
| `loudnessProfile.update` | `loudness-profile update` | runningApp / mutation | required | yes | none | ordinary |
| `loudnessProfile.rename` | `loudness-profile rename` | runningApp / mutation | required | yes | none | ordinary |
| `loudnessProfile.delete` | `loudness-profile delete` | runningApp / mutation | required | yes | none | risky |
| `loudnessProfile.reorder` | `loudness-profile reorder` | runningApp / mutation | required | yes | none | ordinary |
| `loudnessProfile.export` | `loudness-profile export` | runningApp / query | none | no | optional |  |
| `loudnessProfile.import` | `loudness-profile import` | runningApp / mutation | required | yes | none | risky |
| `config.export` | `config export` | runningApp / query | none | no | optional |  |
| `config.reset` | `config reset` | runningApp / mutation | required | yes | none | risky |
| `config.import` | `config import` | runningApp / mutation | required | yes | none | risky |
| `settings.describe` | `settings describe` | runningApp / query | none | no | none |  |
| `settings.inspect` | `settings inspect` | runningApp / query | none | no | none |  |
| `settings.update` | `settings update` | runningApp / mutation | required | yes | none | ordinary |
| `mix.list` | `mix list` | runningApp / query | none | no | none |  |
| `mix.rename` | `mix rename` | runningApp / mutation | required | yes | none | ordinary |
| `mix.delete` | `mix delete` | runningApp / mutation | required | yes | none | risky |
| `display.inspect` | `display inspect` | runningApp / query | none | no | none |  |
| `display.startWeb` | `display start-web` | runningApp / action | required | no | none | risky |
| `display.stopWeb` | `display stop-web` | runningApp / action | required | no | none | risky |
| `display.startRemote` | `display start-remote` | runningApp / action | required | no | none | risky |
| `display.stopRemote` | `display stop-remote` | runningApp / action | required | no | none | risky |
| `display.remoteConnection` | `display remote-connection` | runningApp / action | required | no | none | risky |
| `display.allow` | `display allow` | runningApp / action | required | no | none | risky |
| `display.deny` | `display deny` | runningApp / action | required | no | none | risky |
| `display.assign` | `display assign` | runningApp / action | required | no | none | risky |
| `display.unassign` | `display unassign` | runningApp / action | required | no | none | risky |
| `display.rename` | `display rename` | runningApp / action | required | no | none | risky |
| `display.resetName` | `display reset-name` | runningApp / action | required | no | none | risky |
| `display.forget` | `display forget` | runningApp / action | required | no | none | risky |
| `desktop.closeChoice` | `desktop close-choice` | runningApp / action | required | no | none | risky |
| `desktop.saveAndQuit` | `desktop save-and-quit` | runningApp / action | required | no | none | risky |
| `desktop.showMissing` | `desktop show-missing` | runningApp / action | required | no | none | ordinary |
| `desktop.retryAutostart` | `desktop retry-autostart` | runningApp / action | required | no | none | risky |
| `desktop.copyPrompt` | `desktop copy-prompt` | runningApp / action | required | no | none | ordinary |
| `panel.add` | `panel add` | runningApp / action | required | no | none | ordinary |
| `panel.confirmPlacement` | `panel confirm-placement` | runningApp / action | required | no | none | risky |
| `display.screenPower` | `display screen-power` | runningApp / action | required | no | none | ordinary |
| `display.webLink` | `display web-link` | runningApp / action | required | no | none | risky |
| `display.copyWebLink` | `display copy-web-link` | runningApp / action | required | no | none | risky |
| `display.rotateWeb` | `display rotate-web` | runningApp / action | required | no | none | risky |
| `display.showWebQr` | `display show-web-qr` | runningApp / action | required | no | none | risky |
| `display.closeWebQr` | `display close-web-qr` | runningApp / action | required | no | none | risky |
| `display.showRemoteQr` | `display show-remote-qr` | runningApp / action | required | no | none | risky |
| `display.closeRemoteQr` | `display close-remote-qr` | runningApp / action | required | no | none | risky |
| `display.issueRemote` | `display issue-remote` | runningApp / action | required | no | none | risky |
| `display.revokeRemote` | `display revoke-remote` | runningApp / action | required | no | none | risky |
| `firmware.inspect` | `firmware inspect` | runningApp / query | none | no | none |  |
| `firmware.check` | `firmware check` | runningApp / action | required | no | none | ordinary |
| `firmware.stage` | `firmware stage` | runningApp / action | required | no | none | ordinary |
| `firmware.review` | `firmware review` | runningApp / action | required | no | none | ordinary |
| `firmware.install` | `firmware install` | runningApp / action | required | no | none | risky |
| `firmware.retry` | `firmware retry` | runningApp / action | required | no | none | risky |
| `firmware.dismiss` | `firmware dismiss` | runningApp / action | required | no | none | ordinary |
| `device.list` | `device list` | runningApp / query | none | no | none |  |
| `device.inspect` | `device inspect` | runningApp / query | none | no | none |  |
| `device.select` | `device select` | runningApp / mutation | required | yes | none | ordinary |
| `app.wait` | `wait` | runningApp / wait | none | no | none |  |
| `transport.inspect` | `transport inspect` | runningApp / query | none | no | none |  |
| `transport.snapshot.select` | `transport snapshot select` | runningApp / mutation | required | yes | none | ordinary |
| `transport.snapshot.clear` | `transport snapshot clear` | runningApp / mutation | required | yes | none | ordinary |
| `transport.source.live` | `transport source live` | runningApp / mutation | required | yes | none | ordinary |
| `transport.source.file` | `transport source file` | runningApp / mutation | required | yes | none | ordinary |
| `transport.live.start` | `transport live start` | runningApp / action | required | no | none | ordinary |
| `transport.live.stop` | `transport live stop` | runningApp / action | required | no | none | ordinary |
| `transport.live.clear` | `transport live clear` | runningApp / mutation | required | yes | none | risky |
| `transport.file.batch.inspect` | `transport file batch inspect` | runningApp / query | none | no | none |  |
| `transport.file.batch.enqueue` | `transport file batch enqueue` | runningApp / action | required | no | none | ordinary |
| `transport.file.batch.chooseTrack` | `transport file batch choose-track` | runningApp / action | required | no | none | ordinary |
| `transport.file.batch.stop` | `transport file batch stop` | runningApp / action | required | no | none | ordinary |
| `transport.file.batch.cancel` | `transport file batch cancel` | runningApp / action | required | no | none | ordinary |
| `transport.file.batch.resume` | `transport file batch resume` | runningApp / action | required | no | none | ordinary |
| `transport.file.analyze` | `transport file analyze` | runningApp / action | required | no | none | ordinary |
| `transport.file.reanalyze` | `transport file reanalyze` | runningApp / action | required | no | none | ordinary |
| `transport.file.restore` | `transport file restore` | runningApp / action | required | no | none | ordinary |
| `transport.file.stop` | `transport file stop` | runningApp / action | required | no | none | ordinary |
| `transport.file.select` | `transport file select` | runningApp / mutation | required | yes | none | ordinary |
| `transport.file.remove` | `transport file remove` | runningApp / mutation | required | yes | none | risky |
| `transport.file.clear` | `transport file clear` | runningApp / mutation | required | yes | none | risky |
| `transport.file.exportStatistics` | `transport file export-statistics` | runningApp / query | none | no | required |  |
| `transport.file.wait` | `transport file wait` | runningApp / wait | none | no | none |  |
| `transport.file.report` | `transport file report` | runningApp / query | none | no | optional |  |
| `dock.describe` | `dock describe` | runningApp / query | none | no | none |  |
| `dock.inspect` | `dock inspect` | runningApp / query | none | no | none |  |
| `dock.enter` | `dock enter` | runningApp / mutation | required | yes | none | ordinary |
| `dock.exit` | `dock exit` | runningApp / mutation | required | yes | none | ordinary |
| `dock.layout.apply` | `dock layout apply` | runningApp / mutation | required | yes | none | ordinary |
| `dock.layout.reset` | `dock layout reset` | runningApp / mutation | required | yes | none | risky |
| `dock.panel.describe` | `dock panel describe` | runningApp / query | none | no | none |  |
| `dock.panel.update` | `dock panel update` | runningApp / mutation | required | yes | none | ordinary |
| `dock.panel.reset` | `dock panel reset` | runningApp / mutation | required | yes | none | ordinary |
| `visual.describe` | `visual describe` | runningApp / query | none | no | none |  |
| `visual.screenshot` | `visual screenshot` | runningApp / action | optional | no | required | ordinary |
| `visual.recording.start` | `visual recording start` | runningApp / action | optional | no | none | ordinary |
| `visual.recording.inspect` | `visual recording inspect` | runningApp / query | none | no | none |  |
| `visual.recording.wait` | `visual recording wait` | runningApp / wait | none | no | optional |  |
| `visual.recording.stop` | `visual recording stop` | runningApp / action | none | no | optional | ordinary |
| `editorDraft.describe` | `editor-draft describe` | runningApp / query | none | no | none |  |
| `editorDraft.inspect` | `editor-draft inspect` | runningApp / query | none | no | none |  |
| `editorDraft.patch` | `editor-draft patch` | runningApp / mutation | required | no | none | ordinary |
| `editorDraft.undo` | `editor-draft undo` | runningApp / mutation | required | no | none | ordinary |
| `editorDraft.redo` | `editor-draft redo` | runningApp / mutation | required | no | none | ordinary |
| `editorDraft.save` | `editor-draft save` | runningApp / action | required | no | none | ordinary |
| `editorDraft.discard` | `editor-draft discard` | runningApp / mutation | required | no | none | risky |
| `instances.list` | `instances` | offline / query | none | no | none |  |
| `doctor` | `doctor` | offline / query | none | no | optional |  |
| `schema.list` | `schema list` | offline / query | none | no | none |  |
| `schema.get` | `schema get` | offline / query | none | no | none |  |
| `completion` | `completion` | offline / query | none | no | none |  |
| `mcp` | `mcp` | offline / query | none | no | none |  |

## `app.capabilities`

Report the running app compatibility and capability surface.

- CLI path: `capabilities`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `app.capabilities`

```text
plvs-cli capabilities <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `app.inspect`

Inspect the running application's public mutable state.

- CLI path: `inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `app.inspect`

```text
plvs-cli inspect <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `ui.inspect`

Inspect the current semantic UI surfaces.

- CLI path: `ui inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `ui.inspect`

```text
plvs-cli ui inspect --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `ui.show.settings`

Open or focus a Settings section without applying changes.

- CLI path: `ui show settings`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.settings`

```text
plvs-cli ui show settings --section <section> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--section` | local only | yes | string; one of "behavior", "shortcuts", "appearance", "analysis", "transfer", "agent-control", "hardware-display", "about" |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.show.panelSettings`

Open or focus settings for one Panel instance.

- CLI path: `ui show panel-settings`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.panelSettings`

```text
plvs-cli ui show panel-settings --panel-id <id> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.show.themeEditor`

Open or focus a Theme authoring session without saving it.

- CLI path: `ui show theme-editor`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.themeEditor`

```text
plvs-cli ui show theme-editor --mode <create|edit|customize|duplicate> [--theme-id <id>] [--page <core|palettes|advanced>] --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--mode` | `mode` | yes | string; one of "create", "edit", "customize", "duplicate" |
| `--theme-id` | `themeId` | no | string |
| `--page` | `page` | no | string; one of "core", "palettes", "advanced" |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.show.loudnessProfileEditor`

Open or focus a Loudness Profile authoring session without saving it.

- CLI path: `ui show loudness-profile-editor`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.loudnessProfileEditor`

```text
plvs-cli ui show loudness-profile-editor --mode <create|edit> [--profile-id <id>] --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--mode` | `mode` | yes | string; one of "create", "edit" |
| `--profile-id` | `profileId` | no | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.show.feedback`

Open or focus an unsent Feedback draft without sending it.

- CLI path: `ui show feedback`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.feedback`

```text
plvs-cli ui show feedback --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.show.toolbarMenu`

Open one toolbar menu in the normal window or Dock as its toolbar button does.

- CLI path: `ui show toolbar-menu`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.toolbarMenu`

```text
plvs-cli ui show toolbar-menu --menu <sources|loudness-profile|panels|views|presets|status> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--menu` | `menu` | yes | string; one of "sources", "loudness-profile", "panels", "views", "presets", "status" |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.show.dockToolbar`

Reveal the Dock toolbar as its arrow button does.

- CLI path: `ui show dock-toolbar`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.dockToolbar`

```text
plvs-cli ui show dock-toolbar --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.show.panelHelp`

Open a panel's gesture reference as clicking its question mark does.

- CLI path: `ui show panel-help`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.panelHelp`

```text
plvs-cli ui show panel-help --panel-id <id> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.show.panelFullscreen`

Show one panel in Fullscreen as its header's Fullscreen button does; close the surface to exit.

- CLI path: `ui show panel-fullscreen`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.panelFullscreen`

```text
plvs-cli ui show panel-fullscreen --panel-id <id> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.show.addPanel`

Open the Panels menu's Add Panel list as its button does.

- CLI path: `ui show add-panel`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.addPanel`

```text
plvs-cli ui show add-panel --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.show.sourceGroup`

Expand a Sources group as clicking its heading does.

- CLI path: `ui show source-group`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.sourceGroup`

```text
plvs-cli ui show source-group --group <channels|mixes|output|input|applications> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--group` | `group` | yes | string; one of "channels", "mixes", "output", "input", "applications" |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.show.dropdown`

Open a named single-choice dropdown as clicking it does.

- CLI path: `ui show dropdown`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.show.dropdown`

```text
plvs-cli ui show dropdown --control <target-id> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--control` | `control` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.quickTour.start`

Start the Quick Tour as Start Tour or the Settings footer link does.

- CLI path: `ui quick-tour start`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.quickTour.start`

```text
plvs-cli ui quick-tour start --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.quickTour.next`

Advance the Quick Tour as Next or Finish does.

- CLI path: `ui quick-tour next`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.quickTour.next`

```text
plvs-cli ui quick-tour next --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.quickTour.back`

Go back one Quick Tour step as Back does.

- CLI path: `ui quick-tour back`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.quickTour.back`

```text
plvs-cli ui quick-tour back --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.action`

Run a named Status action, open a fixed help destination, or copy MCP Setup.

- CLI path: `ui action`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.action`

```text
plvs-cli ui action --target <target-id> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target` | yes | string |
| `--expected-revision` | `expectedRevision` | yes | integer |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer |
| `--json` | local only | yes | boolean |

## `ui.scroll`

Scroll a named target along one axis. Supply exactly one of to, by or percent.

- CLI path: `ui scroll`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.scroll`

```text
plvs-cli ui scroll --target <target-id> [--axis <x|y>] (--to <top|bottom|left|right> | --by <px> | --percent <0..100>) [--duration-ms <0..3000>] --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target` | yes | string |
| `--axis` | `axis` | no | string; one of "x", "y" |
| `--to` | `to` | no | string; one of "top", "bottom", "left", "right" |
| `--by` | `by` | no | integer; -2147483648 to 2147483647 |
| `--percent` | `percent` | no | integer; 0 to 100 |
| `--duration-ms` | `durationMs` | no | integer; 0 to 3000 |
| `--expected-revision` | `expectedRevision` | yes | integer |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer |
| `--json` | local only | yes | boolean |

## `ui.reveal`

Bring a mounted named target into view across both axes.

- CLI path: `ui reveal`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.reveal`

```text
plvs-cli ui reveal --target <target-id> [--duration-ms <0..3000>] --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target` | yes | string |
| `--duration-ms` | `durationMs` | no | integer; 0 to 3000 |
| `--expected-revision` | `expectedRevision` | yes | integer |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer |
| `--json` | local only | yes | boolean |

## `ui.targets`

List the named pointer targets currently on screen.

- CLI path: `ui targets`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `ui.targets`

```text
plvs-cli ui targets --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `ui.locate`

Report where a named target is in CSS pixels.

- CLI path: `ui locate`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `ui.locate`

```text
plvs-cli ui locate --target <target-id> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target` | yes | string |
| `--json` | local only | yes | boolean |

## `ui.decide`

Answer one exact UI surface using a declared choice, including Sources and Mix editor choices.

- CLI path: `ui decide`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `ui.decide`

```text
plvs-cli ui decide --surface-id <surface-id> --choice <id> --expected-revision <n> --expected-ui-generation <n> --json [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--surface-id` | `surfaceId` | yes | string |
| `--choice` | `choice` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `ui.close`

Close one exact non-draft UI surface through its normal Close intent.

- CLI path: `ui close`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.close`

```text
plvs-cli ui close <surface-id> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `surface-id` | `surfaceId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `ui.cancel`

Cancel one exact UI surface through its normal Cancel or Escape intent.

- CLI path: `ui cancel`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `ui.cancel`

```text
plvs-cli ui cancel <surface-id> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `surface-id` | `surfaceId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `window.inspect`

Inspect the main window's form, visibility, size and work area.

- CLI path: `window inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `window.inspect`

```text
plvs-cli window inspect --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `window.resize`

Set the normal window's inner size in CSS pixels, keeping its position.

- CLI path: `window resize`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `window.resize`

```text
plvs-cli window resize --width <css-px> --height <css-px> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--width` | `width` | yes | integer; 320 to 7680 |
| `--height` | `height` | yes | integer; 320 to 7680 |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `window.move`

Place the normal window's top-left corner at a CSS-pixel offset from a monitor's work area.

- CLI path: `window move`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `window.move`
- Feature gate: `window.move`

```text
plvs-cli window move --monitor <monitor-id> --x <css-px> --y <css-px> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--monitor` | `monitor` | yes | string |
| `--x` | `x` | yes | integer; 0 to 7680 |
| `--y` | `y` | yes | integer; 0 to 7680 |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `window.hide`

Hide the window as the tray's Hide does.

- CLI path: `window hide`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `window.hide`

```text
plvs-cli window hide --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `window.show`

Show and focus the window as the tray's Show does.

- CLI path: `window show`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `window.show`

```text
plvs-cli window show --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `window.locate`

Show the Workbench and pulse its Accent border, as Locate does.

- CLI path: `window locate`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `window.locate`

```text
plvs-cli window locate --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `tray.inspect`

Inspect the Tray menu tree and its current presentation.

- CLI path: `tray inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `tray.inspect`
- Feature gate: `tray.inspect`

```text
plvs-cli tray inspect --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `tray.open`

Open the Tray panel at the root, a Workbench, a picker, or a Source group.

- CLI path: `tray open`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `tray.open`
- Feature gate: `tray.panel`

```text
plvs-cli tray open [--item <item-id>] --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--item` | local only | no | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `tray.close`

Dismiss the Tray panel.

- CLI path: `tray close`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `tray.close`
- Feature gate: `tray.panel`

```text
plvs-cli tray close --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `tray.activate`

Activate an enabled choice on the current Tray panel page.

- CLI path: `tray activate`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `tray.activate`
- Feature gate: `tray.panel`

```text
plvs-cli tray activate --item <item-id> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--item` | local only | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `window.maximize`

Maximize the normal window as the title bar does.

- CLI path: `window maximize`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `window.maximize`

```text
plvs-cli window maximize --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `window.unmaximize`

Restore a maximized normal window as the title bar does.

- CLI path: `window unmaximize`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `window.unmaximize`

```text
plvs-cli window unmaximize --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `window.minimize`

Minimize the normal window as the title bar does.

- CLI path: `window minimize`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `window.minimize`
- Feature gate: `window.minimize`

```text
plvs-cli window minimize --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `workbench.open`

Open one more workbench as launching PLVS again does, and return its instance.

- CLI path: `workbench open`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `workbench.open`

```text
plvs-cli workbench open --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `workbench.quit`

Request confirmation to quit this Workbench when others are open. With one Workbench, quit PLVS.

- CLI path: `workbench quit`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `workbench.quit`

```text
plvs-cli workbench quit --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `workbench.quitAll`

Quit every workbench as the Tray's Quit PLVS does, keeping the restore set.

- CLI path: `workbench quit-all`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `workbench.quitAll`

```text
plvs-cli workbench quit-all --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `update.inspect`

Inspect whether this workbench updates itself and the current update state.

- CLI path: `update inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `update.inspect`

```text
plvs-cli update inspect --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `update.check`

Check for updates once, as Check for Updates in About does, without downloading or installing.

- CLI path: `update check`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `update.check`

```text
plvs-cli update check --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `update.install`

Install the named update version as About's Install does, then relaunch.

- CLI path: `update install`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `update.install`

```text
plvs-cli update install --version <version> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--version` | `version` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `update.showDetails`

Open the details for the specified available update.

- CLI path: `update show-details`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `update.showDetails`

```text
plvs-cli update show-details --version <version> --expected-revision <n> --expected-ui-generation <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--version` | `version` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--expected-ui-generation` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `pointer.move`

Move the system pointer onto a named target without pressing anything.

- CLI path: `pointer move`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `pointer.move`

```text
plvs-cli pointer move --target <target-id> [--duration-ms <0..3000>] --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target` | yes | string |
| `--duration-ms` | `durationMs` | no | integer; 0 to 3000; default 600 |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `measurement.describe`

Describe the measurement read contract.

- CLI path: `measurement describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `measurement.describe`

```text
plvs-cli measurement describe <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `measurement.inspect`

Inspect the latest measurement state.

- CLI path: `measurement inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `measurement.inspect`

```text
plvs-cli measurement inspect <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `measurement.spectrum`

Read the band levels behind a Spectrum panel's Live, Snapshot, or File curve.

- CLI path: `measurement spectrum`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `measurement.spectrum`

```text
plvs-cli measurement spectrum --panel-id <id> [--resolution <octave|third|sixth|twelfth|full>] <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--resolution` | `resolution` | no | string; one of "octave", "third", "sixth", "twelfth", "full"; default "third" |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `measurement.wait`

Wait for a newer measurement frame.

- CLI path: `measurement wait`
- Execution: `runningApp`; operation: `wait`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `measurement.wait`

```text
plvs-cli measurement wait --after-generation <n> [--after-sequence <n>] [--timeout-ms <n>] --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--after-generation` | `afterGeneration` | yes | integer; 0 to inf |
| `--after-sequence` | `afterSequence` | no | integer; 0 to inf |
| `--timeout-ms` | `timeoutMs` | no | integer; 100 to 300000; default 30000 |
| `--json` | local only | yes | boolean |

## `measurement.waitUntil`

Wait until a bounded LIVE measurement predicate is satisfied.

- CLI path: `measurement wait-until`
- Execution: `runningApp`; operation: `wait`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `measurement.waitUntil`
- Schema references: `measurement.predicate`

```text
plvs-cli measurement wait-until <file|-> [--timeout-ms <n>] --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `predicate` | yes | ref measurement.predicate |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--timeout-ms` | `timeoutMs` | no | integer; 100 to 300000; default 30000 |
| `--json` | local only | yes | boolean |

## `measurement.resetHold`

Clear a panel hold. A Level Meter Hold line resets Sample Peak Max across all Level Meters. Decay clears locally.

- CLI path: `measurement reset-hold`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `measurement.resetHold`

```text
plvs-cli measurement reset-hold --panel-id <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `measurement.resetTruePeakMax`

Reset shared True Peak Max from a Level Meter marker or readout.

- CLI path: `measurement reset-true-peak-max`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `measurement.resetTruePeakMax`

```text
plvs-cli measurement reset-true-peak-max --panel-id <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `measurement.resetSamplePeakMax`

Reset shared Sample Peak Max from a Level Meter Hold line or readout.

- CLI path: `measurement reset-sample-peak-max`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `measurement.resetSamplePeakMax`

```text
plvs-cli measurement reset-sample-peak-max --panel-id <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `view.describe`

Describe public view controls.

- CLI path: `view describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `view.describe`

```text
plvs-cli view describe <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `view.inspect`

Inspect public view state.

- CLI path: `view inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `view.inspect`

```text
plvs-cli view inspect <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `view.update`

Update public view state.

- CLI path: `view update`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `view.update`
- Schema references: `agentControl.revision`, `view.patch`

```text
plvs-cli view update <file|-> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `patch` | yes | string; ref view.patch |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `view.reset`

Reset public view state.

- CLI path: `view reset`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `view.reset`
- Schema references: `agentControl.revision`

```text
plvs-cli view reset --expected-revision <n> --json [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `module.list`

List available panel modules.

- CLI path: `module list`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `module.list`

```text
plvs-cli module list <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `module.describe`

Describe an available panel module.

- CLI path: `module describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `module.describe`

```text
plvs-cli module describe <module-id> <--json|--format text>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `module-id` | `moduleId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `workspace.applyLayout`

Apply a Workspace layout document. Use JSON null for an empty Workspace.

- CLI path: `workspace apply`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `workspace.applyLayout`
- Schema references: `workspace.layout`, `agentControl.revision`

```text
plvs-cli workspace apply <file|-> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `layout` | yes | string; ref workspace.layout |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `workspace.reset`

Restore the default Workspace layout, panel settings, and shared axis ranges.

- CLI path: `workspace reset`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `workspace.reset`
- Schema references: `agentControl.revision`

```text
plvs-cli workspace reset --json --expected-revision <n> [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `axis.describe`

Describe public axis controls.

- CLI path: `axis describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `axis.describe`

```text
plvs-cli axis describe <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `axis.inspect`

Inspect public axis state.

- CLI path: `axis inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `axis.inspect`

```text
plvs-cli axis inspect <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `axis.shared.update`

Update a shared workspace axis.

- CLI path: `axis shared update`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `axis.shared.update`
- Schema references: `agentControl.revision`, `axis.patch.runtime`

```text
plvs-cli axis shared update <frequency|time> <file|-> --json --expected-revision <n> [--dry-run] [--steps <2..60> [--duration-ms <0..10000>]]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `frequency\|time` | `kind` | yes | string |
| `file\|-` | `range` | yes | string; ref axis.patch.runtime |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |
| `--steps` | `steps` | no | integer; 2 to 60 |
| `--duration-ms` | `durationMs` | no | integer; 0 to 10000 |

## `axis.shared.reset`

Reset a shared workspace axis.

- CLI path: `axis shared reset`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `axis.shared.reset`
- Schema references: `agentControl.revision`

```text
plvs-cli axis shared reset <frequency|time> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `frequency\|time` | `kind` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `axis.panel.update`

Update a panel-local axis.

- CLI path: `axis panel update`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `axis.panel.update`
- Schema references: `agentControl.revision`, `axis.patch.runtime`

```text
plvs-cli axis panel update <panel-id> <frequency|time> <file|-> --json --expected-revision <n> [--dry-run] [--steps <2..60> [--duration-ms <0..10000>]]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `panel-id` | `panelId` | yes | string |
| `frequency\|time` | `kind` | yes | string |
| `file\|-` | `patch` | yes | string; ref axis.patch.runtime |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |
| `--steps` | `steps` | no | integer; 2 to 60 |
| `--duration-ms` | `durationMs` | no | integer; 0 to 10000 |

## `axis.panel.reset`

Reset a panel-local axis.

- CLI path: `axis panel reset`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `axis.panel.reset`
- Schema references: `agentControl.revision`

```text
plvs-cli axis panel reset <panel-id> <frequency|time> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `panel-id` | `panelId` | yes | string |
| `frequency\|time` | `kind` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `panel.describe`

Describe one live panel.

- CLI path: `panel describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `panel.describe`

```text
plvs-cli panel describe <panel-id> <--json|--format text>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `panel-id` | `panelId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `panel.update`

Update one live panel's public controls.

- CLI path: `panel update`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `panel.update`
- Schema references: `agentControl.revision`, `panel.patch.runtime`

```text
plvs-cli panel update <panel-id> <file|-> --json --expected-revision <n> [--dry-run] [--steps <2..60> [--duration-ms <0..10000>]]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `panel-id` | `panelId` | yes | string |
| `file\|-` | `patch` | yes | string; ref panel.patch.runtime |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |
| `--steps` | `steps` | no | integer; 2 to 60 |
| `--duration-ms` | `durationMs` | no | integer; 0 to 10000 |

## `panel.reset`

Reset one live panel's public controls.

- CLI path: `panel reset`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `panel.reset`
- Schema references: `agentControl.revision`

```text
plvs-cli panel reset <panel-id> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `panel-id` | `panelId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `panel.holdSlow`

Hold Slow Trace for a time, as pressing and holding the chart does.

- CLI path: `panel hold-slow`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `panel.holdSlow`

```text
plvs-cli panel hold-slow --panel-id <id> --duration-ms <100..10000> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--duration-ms` | `durationMs` | yes | integer; 100 to 10000 |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `panel.pin`

Lock a panel at its rendered size, as the header's Pin button does.

- CLI path: `panel pin`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `panel.pin`

```text
plvs-cli panel pin --panel-id <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `panel.rename`

Rename an existing panel without changing its identity or placement.

- CLI path: `panel rename`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `panel.rename`

```text
plvs-cli panel rename --panel-id <id> --title <title> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--title` | `title` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `panel.resetTitle`

Restore the automatic title of an existing panel.

- CLI path: `panel reset-title`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `panel.resetTitle`

```text
plvs-cli panel reset-title --panel-id <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `panel.unpin`

Release a panel's pinned size, as the header's Unpin button does.

- CLI path: `panel unpin`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `panel.unpin`

```text
plvs-cli panel unpin --panel-id <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--panel-id` | `panelId` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `preset.list`

List presets.

- CLI path: `preset list`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `preset.list`

```text
plvs-cli preset list <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `preset.describe`

Describe a preset.

- CLI path: `preset describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `preset.describe`

```text
plvs-cli preset describe <preset-id> <--json|--format text>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `preset-id` | `presetId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `preset.rename`

Rename a preset.

- CLI path: `preset rename`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `preset.rename`
- Schema references: `agentControl.revision`

```text
plvs-cli preset rename <preset-id> <name> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `preset-id` | `presetId` | yes | string |
| `name` | `name` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `preset.delete`

Delete a preset.

- CLI path: `preset delete`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `preset.delete`
- Schema references: `agentControl.revision`

```text
plvs-cli preset delete <preset-id> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `preset-id` | `presetId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `preset.reorder`

Reorder presets.

- CLI path: `preset reorder`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `preset.reorder`
- Schema references: `agentControl.revision`, `preset.order`

```text
plvs-cli preset reorder <file|-> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `presetIds` | yes | string; ref preset.order |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `preset.save`

Save the current scene as a preset.

- CLI path: `preset save`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `preset.save`
- Schema references: `agentControl.revision`

```text
plvs-cli preset save <name> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `name` | `name` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `preset.update`

Update a preset from the current scene. A newer saved version of the active preset requires reapplication or a copy.

- CLI path: `preset update`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `preset.update`
- Schema references: `agentControl.revision`

```text
plvs-cli preset update <preset-id> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `preset-id` | `presetId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `preset.apply`

Apply a preset.

- CLI path: `preset apply`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `preset.apply`
- Schema references: `agentControl.revision`

```text
plvs-cli preset apply <preset-id> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `preset-id` | `presetId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `preset.export`

Export presets as a library pack.

- CLI path: `preset export`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `optional`
- Wire method: `preset.export`

```text
plvs-cli preset export <--all|--ids <id,...>> --json [--out <file>]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--all` | local only | no | boolean |
| `--ids` | `ids` | no | array |
| `--json` | local only | yes | boolean |
| `--out` | local only | no | string |

## `preset.import`

Import a preset library pack.

- CLI path: `preset import`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `preset.import`
- Schema references: `preset.pack`, `agentControl.revision`

```text
plvs-cli preset import <file|-> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `pack` | yes | string; ref preset.pack |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `theme.list`

List themes.

- CLI path: `theme list`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `theme.list`

```text
plvs-cli theme list <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `theme.inspect`

Inspect the active theme state.

- CLI path: `theme inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `theme.inspect`

```text
plvs-cli theme inspect <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `theme.describe`

Describe a theme.

- CLI path: `theme describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `theme.describe`

```text
plvs-cli theme describe <theme-id> <--json|--format text>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `theme-id` | `themeId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `theme.select`

Select a theme.

- CLI path: `theme select`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `theme.select`
- Schema references: `agentControl.revision`

```text
plvs-cli theme select <theme-id> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `theme-id` | `themeId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `theme.followSystem`

Follow the system appearance mode.

- CLI path: `theme follow-system`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `theme.followSystem`
- Schema references: `agentControl.revision`

```text
plvs-cli theme follow-system --expected-revision <n> --json [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `theme.create`

Create a theme.

- CLI path: `theme create`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `theme.create`
- Schema references: `agentControl.revision`, `theme.document.v2`

```text
plvs-cli theme create <file|-> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `document` | yes | string; ref theme.document.v2 |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `theme.update`

Update a theme.

- CLI path: `theme update`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `theme.update`
- Schema references: `agentControl.revision`, `theme.document.v2`

```text
plvs-cli theme update <theme-id> <file|-> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `theme-id` | `themeId` | yes | string |
| `file\|-` | `document` | yes | string; ref theme.document.v2 |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `theme.rename`

Rename a theme.

- CLI path: `theme rename`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `theme.rename`
- Schema references: `agentControl.revision`

```text
plvs-cli theme rename <theme-id> <name> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `theme-id` | `themeId` | yes | string |
| `name` | `name` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `theme.duplicate`

Duplicate a theme.

- CLI path: `theme duplicate`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `theme.duplicate`
- Schema references: `agentControl.revision`

```text
plvs-cli theme duplicate <theme-id> <name> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `theme-id` | `themeId` | yes | string |
| `name` | `name` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `theme.delete`

Delete a theme.

- CLI path: `theme delete`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `theme.delete`
- Schema references: `agentControl.revision`

```text
plvs-cli theme delete <theme-id> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `theme-id` | `themeId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `theme.reorder`

Reorder themes.

- CLI path: `theme reorder`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `theme.reorder`
- Schema references: `agentControl.revision`, `theme.order`

```text
plvs-cli theme reorder <file|-> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `themeIds` | yes | string; ref theme.order |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `theme.export`

Export themes as a library pack.

- CLI path: `theme export`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `optional`
- Wire method: `theme.export`

```text
plvs-cli theme export <--all|--ids <id,...>> --json [--out <file>]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--all` | local only | no | boolean |
| `--ids` | `ids` | no | array |
| `--json` | local only | yes | boolean |
| `--out` | local only | no | string |

## `theme.import`

Import a theme library pack.

- CLI path: `theme import`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `theme.import`
- Schema references: `theme.pack`, `agentControl.revision`

```text
plvs-cli theme import <file|-> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `pack` | yes | string; ref theme.pack |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `loudnessProfile.list`

List loudness profiles.

- CLI path: `loudness-profile list`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `loudnessProfile.list`

```text
plvs-cli loudness-profile list <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `loudnessProfile.describe`

Describe a loudness profile.

- CLI path: `loudness-profile describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `loudnessProfile.describe`

```text
plvs-cli loudness-profile describe <profile-id> <--json|--format text>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `profile-id` | `profileId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `loudnessProfile.select`

Select or disable a loudness profile.

- CLI path: `loudness-profile select`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `loudnessProfile.select`
- Schema references: `agentControl.revision`

```text
plvs-cli loudness-profile select <profile-id|off> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `profile-id\|off` | `profileId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `loudnessProfile.create`

Create a loudness profile.

- CLI path: `loudness-profile create`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `loudnessProfile.create`
- Schema references: `agentControl.revision`, `loudnessProfile.document`

```text
plvs-cli loudness-profile create <file|-> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `document` | yes | string; ref loudnessProfile.document |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `loudnessProfile.update`

Update a loudness profile.

- CLI path: `loudness-profile update`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `loudnessProfile.update`
- Schema references: `agentControl.revision`, `loudnessProfile.document`

```text
plvs-cli loudness-profile update <profile-id> <file|-> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `profile-id` | `profileId` | yes | string |
| `file\|-` | `document` | yes | string; ref loudnessProfile.document |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `loudnessProfile.rename`

Rename a loudness profile.

- CLI path: `loudness-profile rename`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `loudnessProfile.rename`
- Schema references: `agentControl.revision`

```text
plvs-cli loudness-profile rename <profile-id> <name> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `profile-id` | `profileId` | yes | string |
| `name` | `name` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `loudnessProfile.delete`

Delete a loudness profile.

- CLI path: `loudness-profile delete`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `loudnessProfile.delete`
- Schema references: `agentControl.revision`

```text
plvs-cli loudness-profile delete <profile-id> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `profile-id` | `profileId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `loudnessProfile.reorder`

Reorder loudness profiles.

- CLI path: `loudness-profile reorder`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `loudnessProfile.reorder`
- Schema references: `agentControl.revision`, `loudnessProfile.order`

```text
plvs-cli loudness-profile reorder <file|-> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `profileIds` | yes | string; ref loudnessProfile.order |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `loudnessProfile.export`

Export loudness profiles as a library pack.

- CLI path: `loudness-profile export`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `optional`
- Wire method: `loudnessProfile.export`

```text
plvs-cli loudness-profile export <--all|--ids <id,...>> --json [--out <file>]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--all` | local only | no | boolean |
| `--ids` | `ids` | no | array |
| `--json` | local only | yes | boolean |
| `--out` | local only | no | string |

## `loudnessProfile.import`

Import a loudness profile library pack.

- CLI path: `loudness-profile import`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `loudnessProfile.import`
- Schema references: `loudnessProfile.pack`, `agentControl.revision`

```text
plvs-cli loudness-profile import <file|-> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `pack` | yes | string; ref loudnessProfile.pack |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `config.export`

Export the complete public configuration.

- CLI path: `config export`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `optional`
- Wire method: `config.export`

```text
plvs-cli config export --json [--out <file>]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--out` | local only | no | string |

## `config.reset`

Reset the configuration and restart PLVS.

- CLI path: `config reset`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `config.reset`
- Schema references: `agentControl.revision`

```text
plvs-cli config reset --expected-revision <n> --json [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `config.import`

Import the complete public configuration.

- CLI path: `config import`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `config.import`
- Schema references: `configurationProfile.v1`, `agentControl.revision`

```text
plvs-cli config import <file|-> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `configuration` | yes | string; ref configurationProfile.v1 |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `settings.describe`

Describe public settings.

- CLI path: `settings describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `settings.describe`

```text
plvs-cli settings describe <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `settings.inspect`

Inspect public settings.

- CLI path: `settings inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `settings.inspect`

```text
plvs-cli settings inspect <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `settings.update`

Update public settings. In MCP use plvs_change_risky when authorizing a measurement restart, except for dry runs.

- CLI path: `settings update`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `settings.update`
- Schema references: `agentControl.revision`, `settings.patch`

```text
plvs-cli settings update <file|-> --json --expected-revision <n> [--allow-measurement-restart] [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `patch` | yes | string; ref settings.patch |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--allow-measurement-restart` | `allowMeasurementRestart` | no | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `mix.list`

List saved Mixes and their routing.

- CLI path: `mix list`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `mix.list`
- Feature gate: `sourceMixes`

```text
plvs-cli mix list --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `mix.rename`

Rename a saved Mix.

- CLI path: `mix rename`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `mix.rename`
- Feature gate: `sourceMixes`
- Schema references: `agentControl.revision`

```text
plvs-cli mix rename <mix-id> <name> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `mix-id` | `mixId` | yes | string |
| `name` | local only | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | ref agentControl.revision |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `mix.delete`

Delete a saved Mix from the shared library.

- CLI path: `mix delete`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `mix.delete`
- Feature gate: `sourceMixes`
- Schema references: `agentControl.revision`

```text
plvs-cli mix delete <mix-id> --expected-revision <n> --json [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `mix-id` | `mixId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | ref agentControl.revision |
| `--json` | local only | yes | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `display.inspect`

Inspect this Workbench's sharing, pairing and hardware status without invitations.

- CLI path: `display inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `display.inspect`

```text
plvs-cli display inspect <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `display.startWeb`

Start Web Display in this Workbench without returning an invitation.

- CLI path: `display start-web`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.startWeb`

```text
plvs-cli display start-web --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.stopWeb`

Stop only the inspected Web Display session.

- CLI path: `display stop-web`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.stopWeb`

```text
plvs-cli display stop-web --session <session> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.startRemote`

Start Remote Display in this Workbench without returning an invitation.

- CLI path: `display start-remote`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.startRemote`
- Feature gate: `remoteDisplay`

```text
plvs-cli display start-remote --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.stopRemote`

Stop only the inspected Remote Display session.

- CLI path: `display stop-remote`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.stopRemote`
- Feature gate: `remoteDisplay`

```text
plvs-cli display stop-remote --session <session> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.remoteConnection`

Remember Auto or USB Only in this Workbench, even while sharing is off.

- CLI path: `display remote-connection`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.remoteConnection`
- Feature gate: `remoteDisplay`

```text
plvs-cli display remote-connection --session <session> --mode <auto|usbOnly> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--mode` | `mode` | yes | string; one of "auto", "usbOnly" |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.allow`

Approve only the pending USB pairing request.

- CLI path: `display allow`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.allow`
- Feature gate: `remoteUsb`

```text
plvs-cli display allow --request <request> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--request` | `request` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.deny`

Decline only the pending USB pairing request.

- CLI path: `display deny`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.deny`
- Feature gate: `remoteUsb`

```text
plvs-cli display deny --request <request> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--request` | `request` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.assign`

Move this device to the selected Workbench without pairing again.

- CLI path: `display assign`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.assign`
- Feature gate: `remoteDisplay`

```text
plvs-cli display assign --session <session> --device <device> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--device` | `device` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.unassign`

Disconnect this Workbench’s device and keep it paired.

- CLI path: `display unassign`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.unassign`
- Feature gate: `remoteDisplay`

```text
plvs-cli display unassign --session <session> --device <device> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--device` | `device` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.rename`

Set the local name for this paired device across Workbenches.

- CLI path: `display rename`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.rename`
- Feature gate: `remoteDisplay`

```text
plvs-cli display rename --session <session> --device <device> --name <name> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--device` | `device` | yes | string |
| `--name` | `name` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.resetName`

Remove the local name and use the reported device name.

- CLI path: `display reset-name`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.resetName`
- Feature gate: `remoteDisplay`

```text
plvs-cli display reset-name --session <session> --device <device> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--device` | `device` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.forget`

Revoke the selected pairing on this computer and keep Remote Display running.

- CLI path: `display forget`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.forget`
- Feature gate: `remoteDisplay`

```text
plvs-cli display forget --session <session> --device <device> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--device` | `device` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `desktop.closeChoice`

Apply quit or tray to the current close dialog. Remember accepts yes or no.

- CLI path: `desktop close-choice`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `desktop.closeChoice`

```text
plvs-cli desktop close-choice --surface-id <surface-id> --choice <quit|tray> --remember <no|yes> --expected-ui-generation <n> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--surface-id` | `surfaceId` | yes | string |
| `--choice` | `choice` | yes | string; one of "quit", "tray" |
| `--remember` | `remember` | yes | string; one of "no", "yes" |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `desktop.saveAndQuit`

Save the retiring Workbench as a Preset and quit from its close dialog.

- CLI path: `desktop save-and-quit`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `desktop.saveAndQuit`

```text
plvs-cli desktop save-and-quit --surface-id <surface-id> --name <name> --expected-ui-generation <n> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--surface-id` | `surfaceId` | yes | string |
| `--name` | `name` | yes | string |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `desktop.showMissing`

Add missing profile metrics to Workspace and Dock Stats.

- CLI path: `desktop show-missing`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `desktop.showMissing`

```text
plvs-cli desktop show-missing --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `desktop.retryAutostart`

Retry the existing Open at Login preference after a failure.

- CLI path: `desktop retry-autostart`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `desktop.retryAutostart`

```text
plvs-cli desktop retry-autostart --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `desktop.copyPrompt`

Copy the Agent Control Prompt Starter to the clipboard.

- CLI path: `desktop copy-prompt`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `desktop.copyPrompt`

```text
plvs-cli desktop copy-prompt --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `panel.add`

Add a panel using automatic Workspace placement.

- CLI path: `panel add`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `panel.add`

```text
plvs-cli panel add --module-id <module-id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--module-id` | `moduleId` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `panel.confirmPlacement`

Unpin and add only for the current placement notice.

- CLI path: `panel confirm-placement`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `panel.confirmPlacement`

```text
plvs-cli panel confirm-placement --placement <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--placement` | `placement` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.screenPower`

Set the connected screen to on or off.

- CLI path: `display screen-power`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.screenPower`

```text
plvs-cli display screen-power --connection <id> --power <on|off> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--connection` | `connection` | yes | string |
| `--power` | `power` | yes | string; one of "on", "off" |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.webLink`

Return the private Web Display invitation URL.

- CLI path: `display web-link`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.webLink`

```text
plvs-cli display web-link --session <session> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.copyWebLink`

Copy the private Web Display invitation to the clipboard.

- CLI path: `display copy-web-link`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.copyWebLink`

```text
plvs-cli display copy-web-link --session <session> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.rotateWeb`

Disconnect viewers and replace the current Web Display invitation.

- CLI path: `display rotate-web`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.rotateWeb`

```text
plvs-cli display rotate-web --session <session> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.showWebQr`

Show the current Web Display code in open Settings.

- CLI path: `display show-web-qr`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.showWebQr`

```text
plvs-cli display show-web-qr --session <session> --expected-ui-generation <n> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.closeWebQr`

Close the current Web Display code in open Settings.

- CLI path: `display close-web-qr`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.closeWebQr`

```text
plvs-cli display close-web-qr --session <session> --expected-ui-generation <n> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.showRemoteQr`

Show a pairing code in open Settings.

- CLI path: `display show-remote-qr`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.showRemoteQr`
- Feature gate: `remoteDisplay`

```text
plvs-cli display show-remote-qr --session <session> --expected-ui-generation <n> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.closeRemoteQr`

Close the current pairing code in open Settings.

- CLI path: `display close-remote-qr`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.closeRemoteQr`
- Feature gate: `remoteDisplay`

```text
plvs-cli display close-remote-qr --session <session> --expected-ui-generation <n> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | integer; 0 to 9007199254740991 |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.issueRemote`

Return a new private two-minute Remote pairing invitation.

- CLI path: `display issue-remote`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.issueRemote`
- Feature gate: `remoteDisplay`

```text
plvs-cli display issue-remote --session <session> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--session` | `session` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `display.revokeRemote`

Revoke the specified unclaimed Remote invitation.

- CLI path: `display revoke-remote`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `display.revokeRemote`
- Feature gate: `remoteDisplay`

```text
plvs-cli display revoke-remote --invitation-id <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--invitation-id` | `invitationId` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `firmware.inspect`

Inspect firmware, offer, progress and recovery on the driving Workbench.

- CLI path: `firmware inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `firmware.inspect`

```text
plvs-cli firmware inspect --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `firmware.check`

Check for an official update on the current display connection.

- CLI path: `firmware check`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `firmware.check`

```text
plvs-cli firmware check --connection <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--connection` | `connection` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `firmware.stage`

Download and verify the current official firmware offer without installing.

- CLI path: `firmware stage`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `firmware.stage`

```text
plvs-cli firmware stage --target <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `firmware.review`

Open the existing details for the specified firmware offer.

- CLI path: `firmware review`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `firmware.review`

```text
plvs-cli firmware review --target <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `firmware.install`

Confirm installation of the reviewed firmware on this connection.

- CLI path: `firmware install`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `firmware.install`

```text
plvs-cli firmware install --target <id> --version <version> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target` | yes | string |
| `--version` | `version` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `firmware.retry`

Retry installation for the reviewed failed offer on the same connection.

- CLI path: `firmware retry`
- Execution: `runningApp`; operation: `action`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `firmware.retry`

```text
plvs-cli firmware retry --target <id> --version <version> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target` | yes | string |
| `--version` | `version` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `firmware.dismiss`

Dismiss this firmware review or failure.

- CLI path: `firmware dismiss`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `firmware.dismiss`

```text
plvs-cli firmware dismiss --target <id> --expected-revision <n> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target` | yes | string |
| `--expected-revision` | local only | yes | integer; 0 to 9007199254740991 |
| `--json` | local only | yes | boolean |

## `device.list`

List audio capture devices.

- CLI path: `device list`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `device.list`

```text
plvs-cli device list <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `device.inspect`

Inspect audio device selection.

- CLI path: `device inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `device.inspect`

```text
plvs-cli device inspect <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `device.select`

Select an audio capture device.

- CLI path: `device select`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `device.select`
- Schema references: `agentControl.revision`

```text
plvs-cli device select <device-id|default> --expected-revision <n> --expected-generation <n> --json [--allow-measurement-restart] [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `device-id\|default` | `deviceId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--expected-generation` | `expectedGeneration` | yes | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--allow-measurement-restart` | `allowMeasurementRestart` | no | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `app.wait`

Wait for a newer application revision.

- CLI path: `wait`
- Execution: `runningApp`; operation: `wait`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `app.wait`

```text
plvs-cli wait --after-revision <n> [--timeout-ms <n>] --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--after-revision` | `afterRevision` | yes | integer; 0 to inf |
| `--timeout-ms` | `timeoutMs` | no | integer; 100 to 300000; default 30000 |
| `--json` | local only | yes | boolean |

## `transport.inspect`

Inspect transport state.

- CLI path: `transport inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `transport.inspect`

```text
plvs-cli transport inspect <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `transport.snapshot.select`

Select a retained history snapshot.

- CLI path: `transport snapshot select`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `transport.snapshot.select`
- Schema references: `agentControl.revision`

```text
plvs-cli transport snapshot select --offset-sec <n> --json --expected-revision <n> [--dry-run] [--steps <2..60> [--duration-ms <0..10000>]]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--offset-sec` | `offsetSec` | yes | number; 0 to inf |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |
| `--steps` | `steps` | no | integer; 2 to 60 |
| `--duration-ms` | `durationMs` | no | integer; 0 to 10000 |

## `transport.snapshot.clear`

Return from a retained history snapshot.

- CLI path: `transport snapshot clear`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `transport.snapshot.clear`
- Schema references: `agentControl.revision`

```text
plvs-cli transport snapshot clear --json --expected-revision <n> [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `transport.source.live`

Switch transport to the live source.

- CLI path: `transport source live`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `transport.source.live`
- Schema references: `agentControl.revision`

```text
plvs-cli transport source live --json --expected-revision <n> [--allow-stop-file-analysis] [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--allow-stop-file-analysis` | `allowStopFileAnalysis` | no | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `transport.source.file`

Switch transport to the file source.

- CLI path: `transport source file`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `transport.source.file`
- Schema references: `agentControl.revision`

```text
plvs-cli transport source file --json --expected-revision <n> [--allow-stop-file-analysis] [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--allow-stop-file-analysis` | `allowStopFileAnalysis` | no | boolean |
| `--dry-run` | `dryRun` | no | boolean |

## `transport.live.start`

Start live measurement.

- CLI path: `transport live start`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `transport.live.start`
- Schema references: `agentControl.revision`

```text
plvs-cli transport live start --json --expected-revision <n> [--allow-stop-file-analysis]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--allow-stop-file-analysis` | `allowStopFileAnalysis` | no | boolean |

## `transport.live.stop`

Stop live measurement.

- CLI path: `transport live stop`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `transport.live.stop`
- Schema references: `agentControl.revision`

```text
plvs-cli transport live stop --json --expected-revision <n> [--allow-stop-file-analysis]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--allow-stop-file-analysis` | `allowStopFileAnalysis` | no | boolean |

## `transport.live.clear`

Clear live measurements.

- CLI path: `transport live clear`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `transport.live.clear`
- Schema references: `agentControl.revision`

```text
plvs-cli transport live clear --json --expected-revision <n> [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `transport.file.batch.inspect`

Inspect the File batch queue.

- CLI path: `transport file batch inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `transport.file.batch.inspect`

```text
plvs-cli transport file batch inspect --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `transport.file.batch.enqueue`

Append an ordered list of paths to the File batch queue.

- CLI path: `transport file batch enqueue`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `transport.file.batch.enqueue`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file batch enqueue <file|-> --json --expected-revision <n>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file` | `paths` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |

## `transport.file.batch.chooseTrack`

Choose a track for a waiting File batch item.

- CLI path: `transport file batch choose-track`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `transport.file.batch.chooseTrack`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file batch choose-track <item-id> --track <index> --json --expected-revision <n>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `item-id` | `itemId` | yes | integer; 1 to inf |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--track` | `trackIndex` | yes | integer; 0 to 4294967295 |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |

## `transport.file.batch.stop`

Stop the current File batch item.

- CLI path: `transport file batch stop`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `transport.file.batch.stop`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file batch stop <item-id> --json --expected-revision <n>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `item-id` | `itemId` | yes | integer; 1 to inf |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |

## `transport.file.batch.cancel`

Cancel the current File batch.

- CLI path: `transport file batch cancel`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `transport.file.batch.cancel`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file batch cancel --json --expected-revision <n>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |

## `transport.file.batch.resume`

Resume interrupted and pending File batch work.

- CLI path: `transport file batch resume`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `transport.file.batch.resume`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file batch resume --json --expected-revision <n>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |

## `transport.file.analyze`

Analyze a file, or select its existing result.

- CLI path: `transport file analyze`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `transport.file.analyze`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file analyze <path> --json --expected-revision <n> [--track <index>]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `path` | `path` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--track` | `trackIndex` | no | integer; 0 to inf |

## `transport.file.reanalyze`

Reanalyze a file session.

- CLI path: `transport file reanalyze`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `transport.file.reanalyze`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file reanalyze <session-id> --json --expected-revision <n>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `session-id` | `sessionId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |

## `transport.file.restore`

Restore released browsing history using the original analysis conditions.

- CLI path: `transport file restore`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `transport.file.restore`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file restore <session-id> --json --expected-revision <n>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `session-id` | `sessionId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |

## `transport.file.stop`

Stop file analysis.

- CLI path: `transport file stop`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `transport.file.stop`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file stop <session-id> --json --expected-revision <n>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `session-id` | `sessionId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |

## `transport.file.select`

Select a file session.

- CLI path: `transport file select`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `transport.file.select`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file select <session-id> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `session-id` | `sessionId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `transport.file.remove`

Remove a file session.

- CLI path: `transport file remove`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `transport.file.remove`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file remove <session-id> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `session-id` | `sessionId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `transport.file.clear`

Clear file sessions.

- CLI path: `transport file clear`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `transport.file.clear`
- Schema references: `agentControl.revision`

```text
plvs-cli transport file clear --json --expected-revision <n> [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `transport.file.exportStatistics`

Export selected File results as a Statistics CSV.

- CLI path: `transport file export-statistics`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `required`
- Wire method: `transport.file.exportStatistics`

```text
plvs-cli transport file export-statistics <file|-> --out <file> --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file` | local only | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--out` | local only | yes | string |
| `--json` | local only | yes | boolean |

## `transport.file.wait`

Wait for a specific File analysis run.

- CLI path: `transport file wait`
- Execution: `runningApp`; operation: `wait`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `transport.file.wait`

```text
plvs-cli transport file wait <session-id> --run-id <run-id> [--timeout-ms <n>] --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `session-id` | `sessionId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--run-id` | `runId` | yes | integer; 1 to 9007199254740991 |
| `--timeout-ms` | `timeoutMs` | no | integer; 100 to 300000; default 30000 |
| `--json` | local only | yes | boolean |

## `transport.file.report`

Export a completed file analysis report.

- CLI path: `transport file report`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `optional`
- Wire method: `transport.file.report`

```text
plvs-cli transport file report <session-id> --json [--report-format <json|markdown>] [--out <file>]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `session-id` | `sessionId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--report-format` | `reportFormat` | no | string; one of "json", "markdown" |
| `--out` | local only | no | string |

## `dock.describe`

Describe Dock controls.

- CLI path: `dock describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `dock.describe`

```text
plvs-cli dock describe <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `dock.inspect`

Inspect Dock state.

- CLI path: `dock inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `dock.inspect`

```text
plvs-cli dock inspect <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `dock.enter`

Enter Dock mode.

- CLI path: `dock enter`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `dock.enter`
- Schema references: `agentControl.revision`

```text
plvs-cli dock enter [--edge top|bottom] [--monitor <id>] [--reserve-space true|false] [--above-full-screen true|false] [--height <n>] --json --expected-revision <n> [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--edge` | `edge` | no | string; one of "top", "bottom" |
| `--monitor` | `monitor` | no | string |
| `--reserve-space` | `reserveSpace` | no | string; one of "true", "false" |
| `--above-full-screen` | `aboveFullScreen` | no | string; one of "true", "false" |
| `--height` | `height` | no | integer; 0 to inf |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `dock.exit`

Exit Dock mode.

- CLI path: `dock exit`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `dock.exit`
- Schema references: `agentControl.revision`

```text
plvs-cli dock exit --json --expected-revision <n> [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `dock.layout.apply`

Apply a Dock strip layout.

- CLI path: `dock layout apply`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `dock.layout.apply`
- Schema references: `dock.layout`, `agentControl.revision`

```text
plvs-cli dock layout apply <file|-> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `file\|-` | `layout` | yes | string; ref dock.layout |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `dock.layout.reset`

Reset the Dock layout as the Dock Panels editor's Reset Layout does.

- CLI path: `dock layout reset`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `dock.layout.reset`
- Schema references: `agentControl.revision`

```text
plvs-cli dock layout reset --json --expected-revision <n> [--dry-run]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `dock.panel.describe`

Describe a Dock panel.

- CLI path: `dock panel describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `dock.panel.describe`

```text
plvs-cli dock panel describe <panel-id> <--json|--format text>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `panel-id` | `panelId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `dock.panel.update`

Update a Dock panel.

- CLI path: `dock panel update`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `dock.panel.update`
- Schema references: `agentControl.revision`, `dock.panel.patch`

```text
plvs-cli dock panel update <panel-id> <file|-> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `panel-id` | `panelId` | yes | string |
| `file\|-` | `patch` | yes | string; ref dock.panel.patch |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `dock.panel.reset`

Reset a Dock panel.

- CLI path: `dock panel reset`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `true`; output file: `none`
- Wire method: `dock.panel.reset`
- Schema references: `agentControl.revision`

```text
plvs-cli dock panel reset <panel-id> --json --expected-revision <n> [--dry-run]
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `panel-id` | `panelId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |
| `--expected-revision` | `expectedRevision` | yes | integer; 0 to inf |
| `--dry-run` | `dryRun` | no | boolean |

## `visual.describe`

Describe Visual Capture availability.

- CLI path: `visual describe`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `visual.describe`
- Feature gate: `visual`

```text
plvs-cli visual describe <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `visual.screenshot`

Capture a PLVS surface screenshot.

- CLI path: `visual screenshot`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `optional`; dry-run: `false`; output file: `required`
- Wire method: `visual.screenshot`
- Feature gate: `visual.screenshot`
- Schema references: `visual.target`, `agentControl.revision`

```text
plvs-cli visual screenshot <--target <main|workspace|panel|dock-header|dock-editor|dock-update|dock-import|dock-settings|tray|hardware-display> | --target-id <target-id>> [--panel-id <panel-id>] [--expected-revision <n>] [--expected-ui-generation <n>] --out <file> --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target.kind` | no | string; one of "main", "workspace", "panel", "dock-header", "dock-editor", "dock-update", "dock-import", "dock-settings", "tray", "hardware-display" |
| `--target-id` | `target.targetId` | no | string |
| `--panel-id` | `target.panelId` | no | string |
| `--expected-revision` | `expectedRevision` | no | integer; 0 to inf |
| `--expected-ui-generation` | `expectedUiGeneration` | no | integer; 0 to 9007199254740991 |
| `--out` | local only | yes | string |
| `--json` | local only | yes | boolean |

## `visual.recording.start`

Start one bounded PLVS surface recording.

- CLI path: `visual recording start`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `optional`; dry-run: `false`; output file: `none`
- Wire method: `visual.recording.start`
- Feature gate: `visual.recording`
- Schema references: `visual.target`, `agentControl.revision`

```text
plvs-cli visual recording start --target <main|workspace|dock> [--audio <none|measured-source>] [--cursor <none|visible>] [--indicator <visible|hidden>] [--fps <15|30|60>] [--max-duration-seconds <1..1800>] [--expected-revision <n>] --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--target` | `target.kind` | yes | string; one of "main", "workspace", "dock" |
| `--audio` | `audio` | no | string; one of "none", "measured-source" |
| `--cursor` | `cursor` | no | string; one of "none", "visible"; default "none" |
| `--indicator` | `indicator` | no | string; one of "visible", "hidden"; default "visible" |
| `--fps` | `fps` | no | integer; one of 15, 30, 60; default 30 |
| `--max-duration-seconds` | `maxDurationSeconds` | no | integer; 1 to 1800; default 60 |
| `--expected-revision` | `expectedRevision` | no | integer; 0 to inf |
| `--json` | local only | yes | boolean |

## `visual.recording.inspect`

Inspect a Visual recording.

- CLI path: `visual recording inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `visual.recording.inspect`
- Feature gate: `visual.recording`

```text
plvs-cli visual recording inspect <recording-id> <--json|--format text>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `recording-id` | `recordingId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `visual.recording.wait`

Wait for a Visual recording to finish.

- CLI path: `visual recording wait`
- Execution: `runningApp`; operation: `wait`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `optional`
- Wire method: `visual.recording.wait`
- Feature gate: `visual.recording`

```text
plvs-cli visual recording wait <recording-id> [--timeout-ms <100..300000>] [--out <file>] --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `recording-id` | `recordingId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--timeout-ms` | `timeoutMs` | no | integer; 100 to 300000; default 30000 |
| `--out` | local only | no | string |
| `--json` | local only | yes | boolean |

## `visual.recording.stop`

Stop a Visual recording.

- CLI path: `visual recording stop`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `optional`
- Wire method: `visual.recording.stop`
- Feature gate: `visual.recording`

```text
plvs-cli visual recording stop <recording-id> [--out <file>] --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `recording-id` | `recordingId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--out` | local only | no | string |
| `--json` | local only | yes | boolean |

## `editorDraft.describe`

Describe the closed semantic operations supported by an editor draft kind.

- CLI path: `editor-draft describe`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `editorDraft.describe`

```text
plvs-cli editor-draft describe <theme|loudness-profile|feedback|welcome|mix> --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `kind` | local only | yes | string; one of "theme", "loudness-profile", "feedback", "welcome", "mix" |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `editorDraft.inspect`

Inspect the exact currently mounted editor draft and concurrency tokens.

- CLI path: `editor-draft inspect`
- Execution: `runningApp`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`
- Wire method: `editorDraft.inspect`

```text
plvs-cli editor-draft inspect <theme|loudness-profile|feedback|welcome|mix> <surface-id> --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `kind` | local only | yes | string; one of "theme", "loudness-profile", "feedback", "welcome", "mix" |
| `surface-id` | `surfaceId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `editorDraft.patch`

Apply one closed atomic semantic transaction to the exact mounted draft.

- CLI path: `editor-draft patch`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `editorDraft.patch`
- Schema references: `editorDraft.patch`, `agentControl.revision`, `agentControl.uiGeneration`, `editorDraft.generation`

```text
plvs-cli editor-draft patch <theme|loudness-profile|feedback|welcome|mix> <surface-id> <file|-> --expected-revision <n> --expected-ui-generation <n> --expected-draft-generation <n> --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `kind` | local only | yes | string; one of "theme", "loudness-profile", "feedback", "welcome", "mix" |
| `surface-id` | `surfaceId` | yes | string |
| `file` | `patch` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | ref agentControl.revision |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | ref agentControl.uiGeneration |
| `--expected-draft-generation` | `expectedDraftGeneration` | yes | ref editorDraft.generation |
| `--json` | local only | yes | boolean |

## `editorDraft.undo`

Undo one Theme draft history entry on the exact mounted editor.

- CLI path: `editor-draft undo`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `editorDraft.undo`
- Schema references: `agentControl.revision`, `agentControl.uiGeneration`, `editorDraft.generation`

```text
plvs-cli editor-draft undo theme <surface-id> --expected-revision <n> --expected-ui-generation <n> --expected-draft-generation <n> --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `kind` | local only | yes | string; one of "theme" |
| `surface-id` | `surfaceId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | ref agentControl.revision |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | ref agentControl.uiGeneration |
| `--expected-draft-generation` | `expectedDraftGeneration` | yes | ref editorDraft.generation |
| `--json` | local only | yes | boolean |

## `editorDraft.redo`

Redo one Theme draft history entry on the exact mounted editor.

- CLI path: `editor-draft redo`
- Execution: `runningApp`; operation: `mutation`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `editorDraft.redo`
- Schema references: `agentControl.revision`, `agentControl.uiGeneration`, `editorDraft.generation`

```text
plvs-cli editor-draft redo theme <surface-id> --expected-revision <n> --expected-ui-generation <n> --expected-draft-generation <n> --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `kind` | local only | yes | string; one of "theme" |
| `surface-id` | `surfaceId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | ref agentControl.revision |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | ref agentControl.uiGeneration |
| `--expected-draft-generation` | `expectedDraftGeneration` | yes | ref editorDraft.generation |
| `--json` | local only | yes | boolean |

## `editorDraft.save`

Save the exact mounted editor draft through its owner and await durable persistence.

- CLI path: `editor-draft save`
- Execution: `runningApp`; operation: `action`
- Risk: `ordinary`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `editorDraft.save`
- Schema references: `agentControl.revision`, `agentControl.uiGeneration`, `editorDraft.generation`

```text
plvs-cli editor-draft save <theme|loudness-profile|mix> <surface-id> --expected-revision <n> --expected-ui-generation <n> --expected-draft-generation <n> --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `kind` | local only | yes | string; one of "theme", "loudness-profile", "mix" |
| `surface-id` | `surfaceId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--expected-revision` | `expectedRevision` | yes | ref agentControl.revision |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | ref agentControl.uiGeneration |
| `--expected-draft-generation` | `expectedDraftGeneration` | yes | ref editorDraft.generation |
| `--json` | local only | yes | boolean |

## `editorDraft.discard`

Confirm the exact linked discard decision opened through UI Cancel.

- CLI path: `editor-draft discard`
- Execution: `runningApp`; operation: `mutation`
- Risk: `risky`
- JSON: `required`; expected revision: `required`; dry-run: `false`; output file: `none`
- Wire method: `editorDraft.discard`
- Schema references: `agentControl.revision`, `agentControl.uiGeneration`, `editorDraft.generation`

```text
plvs-cli editor-draft discard <theme|loudness-profile> <surface-id> --decision-surface-id <surface-id> --expected-revision <n> --expected-ui-generation <n> --expected-draft-generation <n> --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `kind` | local only | yes | string; one of "theme", "loudness-profile" |
| `surface-id` | `surfaceId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--decision-surface-id` | `decisionSurfaceId` | yes | string |
| `--expected-revision` | `expectedRevision` | yes | ref agentControl.revision |
| `--expected-ui-generation` | `expectedUiGeneration` | yes | ref agentControl.uiGeneration |
| `--expected-draft-generation` | `expectedDraftGeneration` | yes | ref editorDraft.generation |
| `--json` | local only | yes | boolean |

## `instances.list`

List live PLVS workbenches for this application identity.

- CLI path: `instances`
- Execution: `offline`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `none`

```text
plvs-cli instances <--json|--format text>
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--format` | local only | no | string; one of "text" |

## `doctor`

Run installed-runtime health checks without launching PLVS.

- CLI path: `doctor`
- Execution: `offline`; operation: `query`
- JSON: `optional`; expected revision: `none`; dry-run: `false`; output file: `optional`

```text
plvs-cli doctor [--json] [--out <file>]
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | no | boolean |
| `--out` | local only | no | string |

## `schema.list`

List the installed CLI command catalog.

- CLI path: `schema list`
- Execution: `offline`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`

```text
plvs-cli schema list --json
```

### Positionals

None.

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `schema.get`

Get the installed CLI schema for one command.

- CLI path: `schema get`
- Execution: `offline`; operation: `query`
- JSON: `required`; expected revision: `none`; dry-run: `false`; output file: `none`

```text
plvs-cli schema get <command-id> --json
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `command-id` | `commandId` | yes | string |

### Options

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `--json` | local only | yes | boolean |

## `completion`

Generate a shell completion script from the installed command catalog.

- CLI path: `completion`
- Execution: `offline`; operation: `query`
- JSON: `none`; expected revision: `none`; dry-run: `false`; output file: `none`

```text
plvs-cli completion <powershell|bash|zsh>
```

### Positionals

| Name | Maps to | Required | Value |
| --- | --- | --- | --- |
| `shell` | local only | yes | string; one of "powershell", "bash", "zsh" |

### Options

None.

## `mcp`

Serve Agent Control to a chat app as a local MCP server over standard input and output.

- CLI path: `mcp`
- Execution: `offline`; operation: `query`
- JSON: `none`; expected revision: `none`; dry-run: `false`; output file: `none`

```text
plvs-cli mcp
```

### Positionals

None.

### Options

None.
