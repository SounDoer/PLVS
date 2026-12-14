import { buildPack, PackValidationError, parsePack, PRESET_PACK_VERSION } from "./packShape.js";
import { collectPackResourceIssues, isObjectRecord, packIssue } from "./packV2.js";
import { normalizePanelControlsById } from "../workspace/panelControlInstances.js";
import { normalizeDockControlsByPanelId } from "../dock/dockModuleControls.js";

// Staged separately from desktop import/export until the panel control planners speak format 2.
// Keep historical pack validation and Sharesets hashing in the original document's format.
export const PRESET_FORMAT_V2 = 2;
const modes = ["off", "decay", "hold"];
const levelModes = { off: "off", "3s": "decay", infinite: "hold" };
const legacyLevel = { off: "off", decay: "3s", hold: "infinite" };
const fields = new Map([
  ["spectrum", { old: "maxMode", local: "spectrumPeakHold" }],
  ["vectorscope", { old: "maxHold", local: "vectorscopePolarLevelPeakHold" }],
  ["stereo-map", { old: "maxHold", local: "stereoMapPeakHold" }],
  ["levelMeter", { old: "peakHold", local: "levelMeterPeakHold" }],
]);

// Use after the existing Workspace or Dock normalizer has resolved old aliases and defaults.
// The historical boolean spectrumPeakHold meant Decay. Only strings override legacy settings.
export function migratePeakHoldControls(normalized, source = normalized) {
  const result = { ...normalized };
  function replace(old, key, convert) {
    if (!Object.hasOwn(normalized, old)) return;
    const mode = source?.[key];
    delete result[old];
    result[key] = modes.includes(mode) ? mode : convert(normalized[old]);
  }
  const booleanMode = (value) => (value ? "hold" : "off");
  replace("spectrumMaxMode", "spectrumPeakHold", (value) => value);
  replace("stereoMapHold", "stereoMapPeakHold", booleanMode);
  replace("vectorscopePolarLevelMaxHold", "vectorscopePolarLevelPeakHold", booleanMode);
  replace("levelMeterPeakHold", "levelMeterPeakHold", (value) => levelModes[value]);
  return result;
}

// Let the existing planners check all other controls, including the Level Meter readout
// dependency. Never store this projection. The old boolean fields cannot encode Decay.
function projectForValidation(item, index) {
  for (const surface of ["workspace", "dock"]) {
    const panels = item[surface]?.panels;
    if (!Array.isArray(panels)) continue;
    panels.forEach((panel, i) => {
      const field = fields.get(panel?.moduleId);
      const controls = panel?.controls;
      const path = `$.items[${index}].${surface}.panels[${i}].controls`;
      if (!isObjectRecord(controls)) {
        throw new PackValidationError("Invalid format 2 Preset controls.", [
          packIssue("invalidControls", path, "controls must be an object."),
        ]);
      }
      if (
        surface === "dock" &&
        (panel.moduleId === "transport" ||
          (panel.moduleId === "levelMeter" &&
            ("showLabels" in controls || "readout" in controls)) ||
          (panel.moduleId === "loudness" && "showReadouts" in controls))
      ) {
        throw new PackValidationError("Legacy Dock controls require Preset format 1.");
      }
      if (!field) return;
      if (field.old !== "peakHold" && Object.hasOwn(controls, field.old)) {
        throw new PackValidationError("Invalid format 2 Preset control.", [
          packIssue("unknownField", `${path}.${field.old}`, "Legacy Peak Hold field."),
        ]);
      }
      if (!Object.hasOwn(controls, "peakHold")) return;
      const mode = controls.peakHold;
      if (!modes.includes(mode)) {
        throw new PackValidationError("Invalid format 2 Peak Hold mode.", [
          packIssue("invalidEnum", `${path}.peakHold`, "Invalid Peak Hold mode."),
        ]);
      }
      delete controls.peakHold;
      if (field.old === "peakHold") controls.peakHold = legacyLevel[mode];
    });
  }
  item.formatVersion = 1;
}

// Workspace IDs follow layout traversal, even when the panel definitions are out of order.
function layoutKeys(node) {
  if (!node) return [];
  return node.type === "panel" ? [node.key] : node.children.flatMap(layoutKeys);
}

function migrateSurface(surface, controlsById, definitions) {
  surface.panelOrder?.forEach((id, i) => {
    if (!controlsById[id]) return;
    const migrated = migratePeakHoldControls(controlsById[id]);
    const panel = definitions?.[i];
    const field = fields.get(panel?.moduleId);
    if (field) migrated[field.local] = panel.controls.peakHold ?? "off";
    controlsById[id] = migrated;
  });
}

function checkSize(raw) {
  const issues = collectPackResourceIssues(raw);
  if (issues.length) throw new PackValidationError("Invalid Preset Pack.", issues);
}

export function readPresetPackV2(raw) {
  checkSize(raw);
  const projection = structuredClone(raw);
  if (projection?.version === PRESET_PACK_VERSION && Array.isArray(projection.items)) {
    projection.items.forEach((item, index) => {
      if (item?.formatVersion === PRESET_FORMAT_V2) projectForValidation(item, index);
    });
  }
  const parsed = parsePack(projection, "presets");
  parsed.items.forEach((preset, index) => {
    if (raw.version === 1) {
      preset.panelControlsById = normalizePanelControlsById(
        preset.panelsById,
        preset.panelControlsById
      );
    }
    const item = raw.version === PRESET_PACK_VERSION ? raw.items[index] : null;
    const v2 = item?.formatVersion === PRESET_FORMAT_V2 ? item : null;
    const byKey = new Map(v2?.workspace.panels.map((panel) => [panel.key, panel]));
    const definitions = layoutKeys(v2?.workspace.layout).map((key) => byKey.get(key));
    migrateSurface(preset, preset.panelControlsById, definitions);
    if (preset.dock?.panelsById) {
      // A Dock panel with default settings can have no stored control row at all.
      preset.dock.controlsByPanelId = normalizeDockControlsByPanelId(
        preset.dock.panelsById,
        preset.dock.controlsByPanelId,
        preset.dock.controlsByModuleId
      );
      migrateSurface(preset.dock, preset.dock.controlsByPanelId, v2?.dock.panels);
    }
  });
  return parsed;
}

// Equal explicit sizes and flexible sizes otherwise both export without weights. On re-import
// they produce different stored trees and an unnecessary copy in the Library.
function preserveEqualWeights(layout, tree) {
  if (layout?.type !== "split") return;
  const sizes = tree.sizes;
  if (
    !layout.weights &&
    sizes?.length === layout.children.length &&
    sizes.every((size) => Number.isFinite(size) && size > 0 && size === sizes[0])
  ) {
    layout.weights = [...sizes];
  }
  layout.children.forEach((child, index) => preserveEqualWeights(child, tree.children[index]));
}

function writeSurface(panels, surface, controlsById) {
  panels?.forEach((panel, i) => {
    const field = fields.get(panel.moduleId);
    if (!field) return;
    const mode = controlsById?.[surface.panelOrder[i]]?.[field.local];
    if (!modes.includes(mode)) throw new PackValidationError("Invalid Peak Hold mode.");
    delete panel.controls[field.old];
    if (mode !== "off") panel.controls.peakHold = mode;
  });
}

// Input is a migrated Library snapshot. Supply the legacy Level Meter value only while the
// current snapshot builder validates readoutByMode. Leave caller-owned records untouched.
export function writePresetPackV2(presets, options = {}) {
  const projected = structuredClone(presets);
  for (const preset of projected) {
    for (const controls of [preset.panelControlsById, preset.dock?.controlsByPanelId]) {
      for (const row of Object.values(controls ?? {})) {
        if (row && Object.hasOwn(row, "levelMeterPeakHold")) {
          row.levelMeterPeakHold = legacyLevel[row.levelMeterPeakHold];
        }
      }
    }
  }
  const pack = buildPack("presets", projected, options);
  pack.items.forEach((item, index) => {
    const preset = presets[index];
    item.formatVersion = PRESET_FORMAT_V2;
    preserveEqualWeights(item.workspace.layout, preset.tree);
    writeSurface(item.workspace.panels, preset, preset.panelControlsById);
    writeSurface(item.dock.panels, preset.dock, preset.dock.controlsByPanelId);
  });
  checkSize(pack);
  return pack;
}
