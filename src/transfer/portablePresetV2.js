import { normalizePanelControls } from "../lib/panelControls.js";
import { isObjectRecord, packIssue } from "./packV2.js";

// Keep the source format intact for Sharesets hashing. Only adapt the planner input.
export function currentPresetControls(raw, issues) {
  const projected = structuredClone(raw);
  for (const surface of ["workspace", "dock"]) {
    const panels = projected[surface]?.panels;
    if (!Array.isArray(panels)) continue;
    panels.forEach((panel, index) => {
      if (!isObjectRecord(panel?.controls)) return;
      const { moduleId, controls } = panel;
      const path = `$.${surface}.panels[${index}].controls`;
      function rename(oldName, newName) {
        if (Object.hasOwn(controls, newName))
          issues.push(
            packIssue(
              "unknownField",
              path + "." + newName,
              "Unknown format 1 field: " + newName + "."
            )
          );
        if (!Object.hasOwn(controls, oldName)) return;
        controls[newName] = controls[oldName];
        delete controls[oldName];
      }
      if (moduleId === "levelMeter") {
        const readout = controls.readoutByMode;
        if (["maxHold", "samplePeakMax"].includes(readout?.peak))
          issues.push(
            packIssue("invalidEnum", path + ".readoutByMode.peak", "Invalid format 1 readout.")
          );
        if (readout?.peak === "peakHold") readout.peak = "samplePeakMax";
        rename("peakHold", "maxHold");
        if (!Object.hasOwn(controls, "maxHold")) return;
        const mode = controls.maxHold;
        if (mode === "3s") controls.maxHold = "decay";
        else if (mode === "infinite") controls.maxHold = "hold";
        else if (mode !== "off")
          issues.push(packIssue("invalidEnum", path + ".peakHold", "Invalid format 1 Peak Hold."));
      } else if (moduleId === "spectrum") {
        rename("maxMode", "maxHold");
        rename("peakLabels", "peakMarkers");
      } else if (
        ["stereo-map", "vectorscope"].includes(moduleId) &&
        Object.hasOwn(controls, "maxHold")
      ) {
        if (typeof controls.maxHold !== "boolean")
          issues.push(packIssue("invalidType", path + ".maxHold", "maxHold must be a boolean."));
        controls.maxHold = controls.maxHold ? "hold" : "off";
      }
    });
  }
  return projected;
}

// Historical saved Presets can still contain the pre-upgrade fields when compared with
// a fresh import. Preserve unrelated controls, local geometry and absent rows verbatim.
function migrateRow(row) {
  if (!row) return row;
  const result = { ...row };
  const normalized = normalizePanelControls(row);
  function replace(key, aliases) {
    if (![key, ...aliases].some((name) => Object.hasOwn(row, name))) return;
    for (const name of aliases) delete result[name];
    result[key] = normalized[key];
  }
  replace("levelMeterMaxHold", ["levelMeterPeakHold"]);
  if (["peakHold", "maxHold"].includes(row.levelMeterReadoutByMode?.peak))
    result.levelMeterReadoutByMode = { ...row.levelMeterReadoutByMode, peak: "samplePeakMax" };
  replace("spectrumPeakMarkers", ["spectrumPeakLabels"]);
  replace("spectrumMaxHold", [
    "spectrumMaxMode",
    "spectrumMaxDecay",
    "spectrumPeakHold",
    "spectrumMaxHoldTrace",
  ]);
  replace("vectorscopePolarLevelMaxHold", ["vectorscopePolarLevelPeakHold"]);
  replace("stereoMapMaxHold", ["stereoMapHold", "stereoMapPeakHold"]);
  return result;
}

export function migrateStoredMaxHold(raw) {
  const item = { ...raw };
  const migrate = (rows) =>
    Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, migrateRow(row)]));
  if (raw.panelControlsById) item.panelControlsById = migrate(raw.panelControlsById);
  if (raw.dock?.controlsByPanelId)
    item.dock = { ...raw.dock, controlsByPanelId: migrate(raw.dock.controlsByPanelId) };
  return item;
}
