import { describe, expect, it } from "vitest";
import { spatialScopeLabels, spatialScopeScene } from "../math/spatialScopeScene.js";
import { DEFAULT_DISPLAY } from "./deviceDisplay.js";
import {
  SPATIAL_SCOPE_NO_DIRECTIONS,
  SPATIAL_SCOPE_NO_READINGS,
  SPATIAL_SCOPE_TOO_MANY,
  buildDeviceSpatialScope,
  buildDeviceSpatialScopeScene,
  createSpatialScopeScenes,
  spatialScopeDeviceControls,
  spatialScopePlotSize,
} from "./deviceSpatialScope.js";

const ROLES_51 = ["L", "R", "C", "LFE", "Ls", "Rs"];
const ROLES_714 = ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs", "Ltf", "Rtf", "Ltr", "Rtr"];
const context = (roles) => ({ detectedLabels: roles, formatId: null });

/** The points in a uint16 byte array, back over 0..100. */
function points(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i += 4) {
    const x = bytes[i] | (bytes[i + 1] << 8);
    const y = bytes[i + 2] | (bytes[i + 3] << 8);
    out.push(x === 0xffff && y === 0xffff ? null : [(x / 65534) * 100, (y / 65534) * 100]);
  }
  return out;
}

const close = (actual, expected) => {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((point, i) => {
    if (expected[i] === null) return expect(point).toBeNull();
    expect(point[0]).toBeCloseTo(expected[i][0], 2);
    expect(point[1]).toBeCloseTo(expected[i][1], 2);
  });
};

describe("Spatial Scope on the hardware display", () => {
  it("draws with the panel's colours, the Snapshot variants in a Snapshot", () => {
    const resolve = (css) => css;
    const roles = { secondaryData: "#00f", grid: "#333" };
    expect(spatialScopeDeviceControls(resolve, false, roles).colors).toEqual({
      primary: "var(--primary)",
      secondary: "#00f",
      grid: "#333",
      axisLabel: "var(--ui-text-annotation)",
    });
    expect(spatialScopeDeviceControls(resolve, true, roles).colors).toMatchObject({
      primary: "var(--ui-spectrum-primary-snap)",
      secondary: "var(--ui-spectrum-secondary-snap)",
    });
  });

  it("sends each speaker's level and each bed's outline from the desktop's scene", () => {
    const rmsDb = [-6, -20, -80, -3, -100, -40, -12, -30, -50, -100, -70, -60];
    const scene = spatialScopeScene({
      directions: ROLES_714,
      rmsDb,
      layered: false,
      azimuthDeg: 30,
      elevationDeg: 20,
    });
    const panelControls = {
      spatialScopeView: "spatial",
      spatialScopeAzimuthDeg: 30,
      spatialScopeElevationDeg: 20,
    };
    const message = buildDeviceSpatialScope({
      generation: 2,
      panel: 7,
      panelControls,
      rmsDb,
      peakLabelContext: context(ROLES_714),
    });
    expect(message).toMatchObject({ type: "panelData", generation: 2, panel: 7, data: {} });
    // LFE has no direction; the order is the scene's, by azimuth.
    close(
      points(message.curves.tips),
      scene.channels.map((ch) => ch.tip)
    );
    expect(message.curves.active).toEqual(scene.channels.map((ch) => (ch.active ? 1 : 0)));
    close(points(message.curves.hull), scene.beds[0].hull);
    close(points(message.curves.hullB), scene.beds[1].hull);
    expect(message.curves.centres).toBeUndefined();

    const withCentres = buildDeviceSpatialScope({
      generation: 2,
      panel: 7,
      panelControls: { ...panelControls, spatialScopeEnergyCenters: true },
      rmsDb: rmsDb.map((db, i) => (i >= 8 ? -120 : db)),
      peakLabelContext: context(ROLES_714),
    });
    // The upper bed fell below the display floor: its centre is absent.
    const [main, upper] = points(withCentres.curves.centres);
    expect(main).not.toBeNull();
    expect(upper).toBeNull();
  });

  it("explains a panel it cannot draw, as the desktop panel does", () => {
    const frame = (rmsDb, roles, display) =>
      buildDeviceSpatialScope({
        generation: 1,
        panel: 1,
        panelControls: {},
        rmsDb,
        peakLabelContext: context(roles),
        display,
      }).data.message;
    expect(frame([], [])).toBe(SPATIAL_SCOPE_NO_READINGS);
    expect(frame([-10, -10], ["L", "Weird"])).toBe(SPATIAL_SCOPE_NO_DIRECTIONS);
    const small = { ...DEFAULT_DISPLAY, moduleChannels: { "spatial-scope": 4 } };
    expect(frame(Array(6).fill(-10), ROLES_51, small)).toBe(SPATIAL_SCOPE_TOO_MANY);
    expect(frame(Array(6).fill(-10), ROLES_51)).toBeUndefined();
  });

  it("sends the fixed parts when they change and every second, with labels for the display's font", () => {
    const scenes = createSpatialScopeScenes();
    const size = { width: 300, height: 260 };
    const input = (nowMs, panelControls = {}) => ({
      generation: 1,
      panel: 3,
      panelControls,
      rmsDb: [-10, -20, -30, -40, -50, -60],
      peakLabelContext: context(ROLES_51),
      size,
      scenes,
      nowMs,
    });
    const first = buildDeviceSpatialScopeScene(input(0));
    const plot = spatialScopePlotSize(size);
    expect(plot).toBe(Math.min(300 - 8, 260 - DEFAULT_DISPLAY.insets.chart[1] - 4));
    const scene = spatialScopeScene({
      directions: ROLES_51,
      rmsDb: [-10, -20, -30, -40, -50, -60],
      layered: true,
      azimuthDeg: 0,
      elevationDeg: 0,
    });
    const labels = spatialScopeLabels(
      scene,
      ROLES_51,
      (100 * (DEFAULT_DISPLAY.label.charWidth / 0.65)) / plot
    );
    expect(first.data.labelText).toEqual(labels.map(({ label }) => label));
    close(
      points(first.curves.labelPos),
      labels.map(({ x, y }) => [x, y])
    );
    close(points(first.curves.ring), scene.rings[0]);
    expect(first.curves.ringB).toBeUndefined();
    close(
      points(first.curves.spokes),
      scene.channels.map((ch) => ch.end)
    );
    expect(first.curves.upper).toEqual([0, 0, 0, 0, 0]);
    close(points(first.curves.centre), [scene.centre]);

    // Levels do not move the fixed parts; nothing is due until a second has passed.
    expect(buildDeviceSpatialScopeScene(input(50))).toBeNull();
    expect(buildDeviceSpatialScopeScene(input(500))).toBeNull();
    expect(buildDeviceSpatialScopeScene(input(1000))).not.toBeNull();
    // A new camera is sent at once, once the last check is 100 ms old.
    const turned = { spatialScopeView: "spatial", spatialScopeAzimuthDeg: 50 };
    expect(buildDeviceSpatialScopeScene(input(1050, turned))).toBeNull();
    expect(buildDeviceSpatialScopeScene(input(1100, turned))).not.toBeNull();
  });

  it("sends a second ring in 3D when the layout has upper speakers", () => {
    const message = buildDeviceSpatialScopeScene({
      generation: 1,
      panel: 3,
      panelControls: { spatialScopeView: "spatial" },
      rmsDb: Array(12).fill(-20),
      peakLabelContext: context(ROLES_714),
      size: { width: 400, height: 400 },
      scenes: createSpatialScopeScenes(),
      nowMs: 0,
    });
    expect(points(message.curves.ringB)).toHaveLength(96);
    expect(message.curves.upper.filter(Boolean)).toHaveLength(4);
  });
});
