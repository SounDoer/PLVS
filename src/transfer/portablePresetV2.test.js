import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizePanelControls } from "../lib/panelControls.js";
import { normalizeDockModuleControls } from "../dock/dockModuleControls.js";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";
import { buildPack, parseClipboardItem, parsePack, parseSharedPackText } from "./packShape.js";
import { planPackImport } from "./mergeIntoLibrary.js";
const readPresetPackV2 = (raw) => parsePack(raw, "presets");
const writePresetPackV2 = (items, options = {}) => buildPack("presets", items, options);

const downloads = [
  "dialogue-delivery-review-v1",
  "dynamics-headroom-v1",
  "essential-monitoring-v1",
  "meter-bridge-v1",
  "meter-bridge-v2",
  "multichannel-monitoring-v1",
  "multichannel-monitoring-v2",
  "spectral-inspection-v1",
  "stereo-field-check-v1",
];
const modules = ["levelMeter", "vectorscope", "spectrum", "stereo-map"];

function stored(id = "mix") {
  return {
    ...structuredClone(DEFAULT_WORKSPACE_STATE),
    id,
    name: id,
    loudnessProfileActive: "off",
    dock: {
      enabled: true,
      edge: "top",
      monitor: null,
      reserveSpace: false,
      height: 72,
      panelsById: Object.fromEntries(
        modules.map((moduleId) => [moduleId, { id: moduleId, moduleId }])
      ),
      panelOrder: [...modules],
      panelSizesById: {},
      controlsByPanelId: {},
    },
  };
}

function candidate() {
  return writePresetPackV2(readPresetPackV2(buildPack("presets", [stored()])).items);
}

describe("Portable Preset format 2", () => {
  it.each(downloads)(
    "keeps %s intact through file, paste, migration and duplicate review",
    (name) => {
      const text = readFileSync(`sharesets/catalogue/artifacts/${name}.plvspreset`, "utf8");
      const raw = JSON.parse(text);
      expect(parseClipboardItem(text)).toEqual(parseSharedPackText(text));
      const before = readPresetPackV2(raw);
      const copy = structuredClone(before);
      const pack = writePresetPackV2(before.items, { loudnessProfiles: before.loudnessProfiles });
      expect(pack.version).toBe(2);
      expect(pack.items[0].formatVersion).toBe(2);
      const after = readPresetPackV2(JSON.parse(JSON.stringify(pack)));
      expect(after).toEqual(copy);
      expect(before).toEqual(copy);
      expect(raw).toEqual(JSON.parse(text));
      const review = planPackImport("presets", after, {
        existingItems: copy.items,
        existingProfiles: copy.loudnessProfiles,
      });
      expect(review.itemPlan[0].disposition).toBe("skipped");
      expect(review.profileAdditions).toEqual([]);
      expect(review.itemAdditions).toEqual([]);
    }
  );

  it("compares pre-upgrade Library rows without rewriting them or hiding other differences", () => {
    const raw = JSON.parse(
      readFileSync("sharesets/catalogue/artifacts/stereo-field-check-v1.plvspreset", "utf8")
    );
    const parsed = readPresetPackV2(raw);
    const existingItems = structuredClone(parsed.items);
    for (const controls of Object.values(existingItems[0].panelControlsById)) {
      controls.spectrumMaxMode = controls.spectrumPeakHold;
      delete controls.spectrumPeakHold;
      controls.stereoMapHold = controls.stereoMapPeakHold === "hold";
      delete controls.stereoMapPeakHold;
      controls.vectorscopePolarLevelMaxHold = controls.vectorscopePolarLevelPeakHold === "hold";
      delete controls.vectorscopePolarLevelPeakHold;
    }
    const original = structuredClone(existingItems);
    const review = () =>
      planPackImport("presets", parsed, {
        existingItems,
        existingProfiles: parsed.loudnessProfiles,
      }).itemPlan[0].disposition;
    expect(review()).toBe("skipped");
    expect(existingItems).toEqual(original);
    Object.values(existingItems[0].panelControlsById)[0].stereoMapHold = true;
    expect(review()).toBe("duplicated");
    raw.items[0].workspace.panels.find((p) => p.moduleId === "vectorscope").controls.maxHold =
      "hold";
    expect(() => readPresetPackV2(raw)).toThrow();
  });
  it("writes item format 2 and the pack envelope at 2", () => {
    const pack = buildPack("presets", [stored()]);
    expect(pack.version).toBe(2);
    expect(pack.items[0].formatVersion).toBe(2);
    expect(parseClipboardItem(JSON.stringify(pack))).toEqual(
      parseSharedPackText(JSON.stringify(pack))
    );
  });

  it.each(["off", "decay", "hold"])("round trips %s in both surfaces by panel key", (mode) => {
    const pack = candidate();
    const doc = pack.items[0];
    doc.workspace.panels.reverse();
    for (const panel of [...doc.workspace.panels, ...doc.dock.panels]) {
      if (modules.includes(panel.moduleId)) panel.controls.peakHold = mode;
    }
    const parsed = readPresetPackV2(pack);
    const item = parsed.items[0];
    for (const controls of [item.panelControlsById, item.dock.controlsByPanelId]) {
      expect(controls.levelMeter.levelMeterPeakHold).toBe(mode);
      expect(controls.spectrum.spectrumPeakHold).toBe(mode);
      expect(controls.vectorscope.vectorscopePolarLevelPeakHold).toBe(mode);
      expect(controls["stereo-map"].stereoMapPeakHold).toBe(mode);
    }
    const output = writePresetPackV2(parsed.items);
    expect(readPresetPackV2(output)).toEqual(parsed);
    const serialized = JSON.stringify(output);
    expect(serialized).not.toMatch(/"maxMode"|"maxHold"/);
    if (mode === "off") expect(serialized).not.toContain('"peakHold":');
  });

  it("resolves a shared profile in a mixed pack and rejects a missing dependency", () => {
    const profile = { id: "test", name: "Test", referenceLufs: -23, rules: [] };
    const presets = ["one", "two"].map((id) => ({
      ...stored(id),
      loudnessProfileActive: "profile:test",
    }));
    const pack = buildPack("presets", presets, { loudnessProfiles: [profile] });
    const before = readPresetPackV2(pack);
    const upgraded = writePresetPackV2(before.items, { loudnessProfiles: before.loudnessProfiles });
    pack.items[0].formatVersion = 1;
    for (const panel of pack.items[0].workspace.panels) {
      if (panel.moduleId === "spectrum") {
        panel.controls.maxMode = panel.controls.peakHold;
        delete panel.controls.peakHold;
      }
      if (panel.moduleId === "vectorscope") {
        panel.controls.maxHold = true;
        delete panel.controls.peakHold;
      }
    }
    expect(readPresetPackV2(pack)).toEqual(before);
    expect(readPresetPackV2(upgraded)).toEqual(before);
    upgraded.dependencies = [];
    expect(() => readPresetPackV2(upgraded)).toThrow();
  });

  it("keeps a Level Meter peak readout and rejects it when Off", () => {
    const pack = candidate();
    const controls = pack.items[0].dock.panels[0].controls;
    controls.peakHold = "decay";
    controls.readoutByMode = { peak: "peakHold" };
    const imported = readPresetPackV2(pack);
    expect(imported.items[0].dock.controlsByPanelId.levelMeter.levelMeterReadoutByMode.peak).toBe(
      "peakHold"
    );
    expect(readPresetPackV2(writePresetPackV2(imported.items))).toEqual(imported);
    controls.peakHold = "off";
    expect(() => readPresetPackV2(pack)).toThrow();
  });

  it("keeps the two Spectrum instances distinct and treats a real edit as a copy", () => {
    const raw = JSON.parse(
      readFileSync("sharesets/catalogue/artifacts/spectral-inspection-v1.plvspreset", "utf8")
    );
    const before = readPresetPackV2(raw);
    const pack = writePresetPackV2(before.items);
    const panels = pack.items[0].workspace.panels;
    const spectra = panels.filter((panel) => panel.moduleId === "spectrum");
    expect(spectra.map((panel) => panel.controls.peakHold).sort()).toEqual(["decay", "hold"]);
    panels.reverse();
    expect(readPresetPackV2(pack)).toEqual(before);
    spectra[0].controls.peakHold = "off";
    const review = planPackImport("presets", readPresetPackV2(pack), {
      existingItems: before.items,
    });
    expect(review.itemPlan[0].disposition).toBe("duplicated");
  });

  it("rejects format 2 fields in format 1 and mixed names in format 2", () => {
    const old = buildPack("presets", [stored()]);
    old.items[0].formatVersion = 1;
    old.items[0].dock.panels[2].controls = { peakHold: "hold" };
    expect(() => readPresetPackV2(old)).toThrow();
    const next = candidate();
    next.items[0].dock.panels[2].controls = { peakHold: "decay", maxMode: "hold" };
    expect(() => readPresetPackV2(next)).toThrow();
  });

  it("rejects obsolete controls, invalid modes and future documents", () => {
    const pack = candidate();
    const panel = pack.items[0].dock.panels[1];
    for (const patch of [
      { maxHold: false },
      { peakHold: true },
      { peakHold: "3s" },
      { peakHold: null },
    ]) {
      panel.controls = patch;
      expect(() => readPresetPackV2(pack)).toThrow();
    }
    const valid = candidate();
    valid.items[0].formatVersion = 3;
    expect(() => readPresetPackV2(valid)).toThrow(/newer version/);
  });

  it("migrates legacy packs and both Level Meter intervals", () => {
    for (const [old, mode] of [
      ["3s", "decay"],
      ["infinite", "hold"],
    ]) {
      const item = stored();
      item.panelControlsById.levelMeter.levelMeterPeakHold = old;
      const legacy = { app: "PLVS", kind: "preset-pack", version: 1, items: [item] };
      expect(
        readPresetPackV2(legacy).items[0].panelControlsById.levelMeter.levelMeterPeakHold
      ).toBe(mode);
      expect(
        readPresetPackV2(buildPack("presets", [item])).items[0].panelControlsById.levelMeter
          .levelMeterPeakHold
      ).toBe(mode);
    }
  });
});

describe("historical local control precedence", () => {
  it.each([
    [{ spectrumPeakHold: true }, "decay"],
    [{ spectrumMaxDecay: true }, "decay"],
    [{ spectrumMaxHold: true }, "decay"],
    [{ spectrumMaxHoldTrace: true }, "hold"],
    [{ spectrumMaxMode: "off", spectrumPeakHold: true }, "off"],
    [{ spectrumMaxMode: "decay", spectrumPeakHold: "hold" }, "hold"],
  ])("migrates %j", (raw, mode) => {
    expect(normalizePanelControls(raw).spectrumPeakHold).toBe(mode);
  });
  it("preserves explicit false and historical short Dock names", () => {
    const local = (raw) => normalizePanelControls(raw);
    expect(local({ vectorscopePolarLevelPeakHold: true }).vectorscopePolarLevelPeakHold).toBe(
      "hold"
    );
    expect(
      local({ vectorscopePolarLevelMaxHold: false, vectorscopePolarLevelPeakHold: true })
        .vectorscopePolarLevelPeakHold
    ).toBe("off");
    expect(local({ stereoMapHold: true }).stereoMapPeakHold).toBe("hold");
    expect(normalizeDockModuleControls("spectrum", { peakHold: true }).spectrumPeakHold).toBe(
      "decay"
    );
    expect(
      normalizeDockModuleControls("correlation", { polarLevelPeakHold: true })
        .vectorscopePolarLevelPeakHold
    ).toBe("hold");
    expect(normalizeDockModuleControls("stereoMap", { hold: true }).stereoMapPeakHold).toBe("hold");
  });
});
