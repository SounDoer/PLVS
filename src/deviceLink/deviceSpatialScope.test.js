import { describe, expect, it } from "vitest";
import {
  SPATIAL_BAND_POSITIONS,
  spatialBandWidth,
  spatialScopeLabels,
  spatialScopeScene,
} from "../math/spatialScopeScene.js";
import { SPATIAL_BAND_COUNT } from "../lib/WaveformVisualHistorySlab.js";
import { DEFAULT_DISPLAY } from "./deviceDisplay.js";
import {
  SPATIAL_SCOPE_NO_BANDS,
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
const context = (roles) => ({ overrideLabels: roles });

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
    expect(spatialScopeDeviceControls(resolve, false, roles)).toEqual({
      colors: {
        primary: "var(--primary)",
        secondary: "#00f",
        grid: "#333",
        axisLabel: "var(--ui-text-annotation)",
        band: "var(--ui-spectrum-primary)",
        bandB: "var(--ui-spectrum-secondary)",
      },
      fillOpacity: 0.2,
    });
    expect(spatialScopeDeviceControls(resolve, true, roles).colors).toMatchObject({
      primary: "var(--ui-spectrum-primary-snap)",
      secondary: "var(--ui-spectrum-secondary-snap)",
      band: "var(--ui-spectrum-primary-snap)",
      bandB: "var(--ui-spectrum-secondary-snap)",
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
    // Manual labels name the speakers; their directions come from the layout behind them.
    const manual = buildDeviceSpatialScope({
      generation: 1,
      panel: 1,
      panelControls: {},
      rmsDb: [-10, -10],
      peakLabelContext: { overrideLabels: ["Vox", "Gtr"], spatialDirectionLabels: ["L", "R"] },
    });
    expect(manual.data.message).toBeUndefined();
    expect(manual.curves.active).toEqual([1, 1]);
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
    const labels = spatialScopeLabels(scene, ROLES_51, {
      size: plot,
      font: DEFAULT_DISPLAY.label.charWidth / 0.65,
      height: DEFAULT_DISPLAY.label.lineHeight,
      widths: ROLES_51.map((name) => name.length * DEFAULT_DISPLAY.label.charWidth),
    });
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
    expect(first.data.bandHalfWidth).toBe(40 * 0.09);
    expect(first.curves.bandPos).toHaveLength(SPATIAL_BAND_COUNT);
    first.curves.bandPos.forEach((byte, i) =>
      expect(byte / 254).toBeCloseTo(SPATIAL_BAND_POSITIONS[i], 2)
    );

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

  it("sends Frequency Bands from the row the panel shows, in the scene's order", () => {
    const rmsDb = [-10, -10, -10, -10, -10, -10];
    // Channel c's band i stores code c * 40 + i, the LFE (index 3) none at all.
    const row = (offset) => ({
      timestampMs: offset,
      spatialBands: Uint8Array.from({ length: 6 * SPATIAL_BAND_COUNT }, (_, k) =>
        Math.floor(k / SPATIAL_BAND_COUNT) === 3
          ? 0
          : Math.floor(k / SPATIAL_BAND_COUNT) * 40 + (k % SPATIAL_BAND_COUNT) + offset
      ),
    });
    const hist = [row(0), row(1)];
    const input = (panelControls, selectedMediaTimestampMs = null) =>
      buildDeviceSpatialScope({
        generation: 1,
        panel: 2,
        panelControls,
        rmsDb,
        peakLabelContext: context(ROLES_51),
        visualWaveformHist: hist,
        selectedMediaTimestampMs,
      });
    expect(input({}).curves.bands).toBeUndefined();
    const on = { spatialScopeFrequencyBands: true };
    const scene = spatialScopeScene({
      directions: ROLES_51,
      rmsDb,
      layered: true,
      azimuthDeg: 0,
      elevationDeg: 0,
    });
    const expected = (offset) =>
      scene.channels.flatMap(({ channelIndex }) =>
        Array.from({ length: SPATIAL_BAND_COUNT }, (_, i) => {
          const width = spatialBandWidth(
            row(offset).spatialBands[channelIndex * SPATIAL_BAND_COUNT + i]
          );
          return width > 0 ? Math.max(1, Math.round(width * 254)) : 0;
        })
      );
    const live = input(on);
    expect(live.data.note).toBeUndefined();
    expect(live.curves.bands).toEqual(expected(1));
    // A Snapshot reads the row nearest its time.
    expect(input(on, 0).curves.bands).toEqual(expected(0));
    // A band too faint to round to a byte still has width.
    expect(live.curves.bands).toContain(1);

    const none = buildDeviceSpatialScope({
      generation: 1,
      panel: 2,
      panelControls: on,
      rmsDb,
      peakLabelContext: context(ROLES_51),
      visualWaveformHist: [],
    });
    expect(none.data.note).toBe(SPATIAL_SCOPE_NO_BANDS);
    expect(none.curves.bands).toBeUndefined();
  });
});

it("enlarges both live and fixed geometry only for manual label hiding", () => {
  const scenes = createSpatialScopeScenes();
  const input = {
    generation: 1,
    panel: 3,
    panelControls: {},
    rmsDb: ROLES_714.map(() => 0),
    peakLabelContext: context(ROLES_714),
    scenes,
    size: { width: 68, height: 200 },
  };
  const small = buildDeviceSpatialScopeScene({ ...input, nowMs: 0 });
  const shown = buildDeviceSpatialScopeScene({
    ...input,
    size: { width: 300, height: 300 },
    nowMs: 100,
  });
  const hidden = buildDeviceSpatialScopeScene({ ...input, showAxes: false, nowMs: 200 });
  expect(small.data.labelText).toEqual([]);
  expect(small.curves.labelPos).toEqual([]);
  expect(shown.data.labelText).toHaveLength(11);
  expect(shown.curves.ring).toEqual(small.curves.ring);
  expect(hidden.data.labelText).toEqual([]);
  expect(hidden.curves.labelPos).toEqual([]);
  expect(points(shown.curves.ring)[24][0]).toBeCloseTo(90);
  expect(points(hidden.curves.ring)[24][0]).toBeCloseTo(95);
  expect(hidden.data.bandHalfWidth).toBeCloseTo(45 * 0.09);
  expect(buildDeviceSpatialScope({ ...input, showAxes: false }).curves.tips).toEqual(
    hidden.curves.spokes
  );
  expect(buildDeviceSpatialScope(input).curves.tips).toEqual(shown.curves.spokes);
});
