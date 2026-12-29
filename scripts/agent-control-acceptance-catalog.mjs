import manifest from "../src/agentControl/commandManifest.json" with { type: "json" };

export const ACCEPTANCE_DISPOSITIONS = Object.freeze([
  "offline",
  "query",
  "roundTrip",
  "platformContract",
  "external",
]);

const groups = [
  {
    scenario: "display-sharing",
    disposition: "external",
    owner: "display",
    commands: [
      "display.inspect",
      "display.startWeb",
      "display.stopWeb",
      "display.startRemote",
      "display.stopRemote",
      "display.allow",
      "display.deny",
      "display.forget",
    ],
  },
  {
    scenario: "panel-title",
    disposition: "platformContract",
    commands: ["panel.rename", "panel.resetTitle"],
  },
  {
    scenario: "windows-mix-library",
    disposition: "platformContract",
    commands: ["mix.list", "mix.rename", "mix.delete"],
  },
  {
    scenario: "offline-contract",
    disposition: "offline",
    commands: ["instances.list", "doctor", "schema.list", "schema.get", "completion"],
  },
  {
    scenario: "base-smoke",
    disposition: "roundTrip",
    commands: [
      "app.capabilities",
      "app.inspect",
      "ui.inspect",
      "ui.show.settings",
      "ui.close",
      "visual.describe",
      "visual.screenshot",
      "visual.recording.start",
      "visual.recording.inspect",
      "visual.recording.wait",
      "visual.recording.stop",
    ],
  },
  {
    scenario: "read-contract",
    disposition: "query",
    commands: [
      "window.inspect",
      "update.inspect",
      "ui.targets",
      "ui.locate",
      "measurement.describe",
      "measurement.inspect",
      "measurement.spectrum",
      "view.describe",
      "view.inspect",
      "module.list",
      "module.describe",
      "axis.describe",
      "axis.inspect",
      "panel.describe",
      "preset.list",
      "preset.describe",
      "preset.export",
      "theme.list",
      "theme.inspect",
      "theme.describe",
      "theme.export",
      "loudnessProfile.list",
      "loudnessProfile.describe",
      "loudnessProfile.export",
      "config.export",
      "settings.describe",
      "settings.inspect",
      "device.list",
      "device.inspect",
      "transport.inspect",
      "transport.file.report",
      "transport.file.exportStatistics",
      "editorDraft.describe",
      "editorDraft.inspect",
    ],
  },
  {
    scenario: "scene-round-trip",
    disposition: "roundTrip",
    commands: [
      "view.update",
      "view.reset",
      "workspace.applyLayout",
      "workspace.reset",
      "axis.shared.update",
      "axis.shared.reset",
      "axis.panel.update",
      "axis.panel.reset",
      "panel.update",
      "panel.reset",
      "panel.pin",
      "panel.unpin",
      "settings.update",
    ],
  },
  {
    scenario: "preset-round-trip",
    disposition: "roundTrip",
    commands: [
      "preset.rename",
      "preset.delete",
      "preset.reorder",
      "preset.save",
      "preset.update",
      "preset.apply",
      "preset.import",
    ],
  },
  {
    scenario: "theme-round-trip",
    disposition: "roundTrip",
    commands: [
      "theme.select",
      "theme.followSystem",
      "theme.create",
      "theme.update",
      "theme.rename",
      "theme.duplicate",
      "theme.delete",
      "theme.reorder",
      "theme.import",
    ],
  },
  {
    scenario: "loudness-profile-round-trip",
    disposition: "roundTrip",
    commands: [
      "loudnessProfile.select",
      "loudnessProfile.create",
      "loudnessProfile.update",
      "loudnessProfile.rename",
      "loudnessProfile.delete",
      "loudnessProfile.reorder",
      "loudnessProfile.import",
    ],
  },
  {
    scenario: "file-transport-round-trip",
    disposition: "roundTrip",
    commands: [
      "transport.source.live",
      "transport.source.file",
      "transport.file.analyze",
      "transport.file.reanalyze",
      "transport.file.restore",
      "transport.file.wait",
      "transport.file.stop",
      "transport.file.select",
      "transport.file.remove",
      "transport.file.clear",
    ],
  },
  {
    scenario: "file-batch-round-trip",
    disposition: "roundTrip",
    commands: [
      "transport.file.batch.inspect",
      "transport.file.batch.enqueue",
      "transport.file.batch.chooseTrack",
      "transport.file.batch.stop",
      "transport.file.batch.cancel",
      "transport.file.batch.resume",
    ],
  },
  {
    scenario: "semantic-ui-round-trip",
    disposition: "roundTrip",
    commands: [
      "ui.show.panelSettings",
      "ui.show.themeEditor",
      "ui.show.loudnessProfileEditor",
      "ui.show.feedback",
      "ui.show.toolbarMenu",
      "ui.show.panelHelp",
      "ui.show.panelFullscreen",
      "ui.show.addPanel",
      "ui.show.sourceGroup",
      "ui.show.dropdown",
      "ui.action",
      "ui.scroll",
      "ui.reveal",
      "ui.quickTour.start",
      "ui.quickTour.next",
      "ui.quickTour.back",
      "ui.cancel",
      "editorDraft.patch",
      "editorDraft.undo",
      "editorDraft.redo",
      "editorDraft.save",
      "editorDraft.discard",
    ],
  },
  {
    scenario: "dialog-decisions",
    disposition: "roundTrip",
    commands: ["ui.decide"],
  },
  {
    scenario: "dock-platform-contract",
    disposition: "platformContract",
    commands: [
      "dock.describe",
      "dock.inspect",
      "dock.enter",
      "dock.exit",
      "dock.layout.apply",
      "dock.layout.reset",
      "dock.panel.describe",
      "dock.panel.update",
      "dock.panel.reset",
      "ui.show.dockToolbar",
    ],
  },
  {
    scenario: "window-platform-contract",
    disposition: "platformContract",
    commands: [
      "window.resize",
      "window.move",
      "window.hide",
      "window.show",
      "window.locate",
      "window.maximize",
      "window.unmaximize",
      "window.minimize",
    ],
  },
  {
    scenario: "tray-platform-contract",
    disposition: "platformContract",
    commands: ["tray.inspect", "tray.open", "tray.close", "tray.activate"],
  },
  {
    scenario: "pointer-platform-contract",
    disposition: "platformContract",
    commands: ["pointer.move"],
  },
  {
    scenario: "capture-rig",
    disposition: "external",
    commands: [
      "measurement.wait",
      "measurement.waitUntil",
      "device.select",
      "transport.live.start",
      "transport.live.stop",
      "transport.live.clear",
      "transport.snapshot.select",
      "transport.snapshot.clear",
      "measurement.resetHold",
      "measurement.resetTruePeakMax",
      "measurement.resetSamplePeakMax",
      "panel.holdSlow",
    ],
    owner: "capture",
  },
  {
    scenario: "revision-wait",
    disposition: "roundTrip",
    commands: ["app.wait"],
  },
  {
    scenario: "mcp-adapter",
    disposition: "roundTrip",
    commands: ["mcp"],
  },
  {
    scenario: "update-check",
    disposition: "external",
    commands: ["update.check", "update.install", "update.showDetails"],
    owner: "update",
  },
  {
    scenario: "workbench-platform-contract",
    disposition: "platformContract",
    commands: ["workbench.open", "workbench.quit", "workbench.quitAll"],
  },
  {
    scenario: "configuration-relaunch",
    disposition: "roundTrip",
    commands: ["config.import", "config.reset"],
  },
];

export function buildAgentControlAcceptanceCatalog(commandManifest = manifest) {
  const byId = new Map();
  for (const group of groups) {
    for (const commandId of group.commands) {
      if (byId.has(commandId)) throw new Error(`Duplicate acceptance command: ${commandId}`);
      byId.set(commandId, {
        commandId,
        scenario: group.scenario,
        disposition: group.disposition,
        ...(group.owner ? { owner: group.owner } : {}),
      });
    }
  }
  const manifestIds = commandManifest.commands.map(({ id }) => id);
  const missing = manifestIds.filter((id) => !byId.has(id));
  const unknown = [...byId.keys()].filter((id) => !manifestIds.includes(id));
  if (missing.length || unknown.length) {
    throw new Error(
      `Agent Control acceptance catalogue mismatch: missing [${missing.join(", ")}], unknown [${unknown.join(", ")}]`
    );
  }
  return Object.freeze(manifestIds.map((id) => Object.freeze(byId.get(id))));
}

export const agentControlAcceptanceCatalog = buildAgentControlAcceptanceCatalog();

export const AGENT_CONTROL_ACCEPTANCE_SCENARIOS = Object.freeze([
  ...new Set(agentControlAcceptanceCatalog.map(({ scenario }) => scenario)),
]);
