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
      if (moduleId === "levelMeter") {
        if (!Object.hasOwn(controls, "peakHold")) return;
        const mode = controls.peakHold;
        if (mode === "3s") controls.peakHold = "decay";
        else if (mode === "infinite") controls.peakHold = "hold";
        else if (mode !== "off")
          issues.push(packIssue("invalidEnum", `${path}.peakHold`, "Invalid format 1 Peak Hold."));
        return;
      }
      if (!["spectrum", "stereo-map", "vectorscope"].includes(moduleId)) return;
      if (Object.hasOwn(controls, "peakHold")) {
        issues.push(
          packIssue("unknownField", `${path}.peakHold`, "Unknown format 1 field: peakHold.")
        );
      }
      if (moduleId === "spectrum" && Object.hasOwn(controls, "maxMode")) {
        controls.peakHold = controls.maxMode;
        delete controls.maxMode;
      } else if (moduleId !== "spectrum" && Object.hasOwn(controls, "maxHold")) {
        if (typeof controls.maxHold !== "boolean") {
          issues.push(packIssue("invalidType", `${path}.maxHold`, "maxHold must be a boolean."));
        }
        controls.peakHold = controls.maxHold ? "hold" : "off";
        delete controls.maxHold;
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
  replace("levelMeterPeakHold", []);
  replace("spectrumPeakHold", [
    "spectrumMaxMode",
    "spectrumMaxDecay",
    "spectrumMaxHold",
    "spectrumMaxHoldTrace",
  ]);
  replace("vectorscopePolarLevelPeakHold", ["vectorscopePolarLevelMaxHold"]);
  replace("stereoMapPeakHold", ["stereoMapHold"]);
  return result;
}

export function migrateStoredPeakHold(raw) {
  const item = { ...raw };
  const migrate = (rows) =>
    Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, migrateRow(row)]));
  if (raw.panelControlsById) item.panelControlsById = migrate(raw.panelControlsById);
  if (raw.dock?.controlsByPanelId)
    item.dock = { ...raw.dock, controlsByPanelId: migrate(raw.dock.controlsByPanelId) };
  return item;
}
