import { expect, it } from "vitest";
import { spatialScopeScene, spatialScopeLabels } from "./spatialScopeScene.js";

function scene(elevationDeg, options = {}) {
  return spatialScopeScene({
    directions: ["L", "R", "Ltf", "Rtf"],
    rmsDb: [-10, -20, -30, -40],
    layered: false,
    azimuthDeg: 0,
    elevationDeg,
    ...options,
  });
}

it.each([7, 30, 45, 67.5, 80, 90])(
  "centres both projected rings together at %s degrees",
  (tilt) => {
    const { rings, centre } = scene(tilt);
    const ys = rings.flat().map(([, y]) => y);
    expect(Math.min(...ys)).toBeCloseTo(100 - Math.max(...ys), 8);
    expect(Math.min(...ys)).toBeGreaterThan(0);
    expect(scene(tilt, { azimuthDeg: 112, rmsDb: Array(4).fill(-Infinity) }).centre).toEqual(
      centre
    );
  }
);

it("includes the overhead spoke when it projects above the upper ring", () => {
  const { rings, channels } = scene(7, { directions: ["L", "R", "Ctm"] });
  const bottom = Math.max(...rings.flat().map(([, y]) => y));
  expect(channels.find((ch) => ch.channelIndex === 2).end[1]).toBeCloseTo(100 - bottom, 8);
});

it("preserves Top and single-bed origins", () => {
  expect(scene(30, { layered: true }).centre).toEqual([50, 50]);
  expect(scene(30, { directions: ["L", "R"] }).centre).toEqual([50, 50]);
});

const roles = "L R C LFE Lb Rb Ls Rs Ltf Rtf Ltr Rtr".split(" ");
function layout(size, font, tilt, yaw = 16.04281826366305) {
  const projection = scene(tilt ?? 0, {
    directions: roles,
    rmsDb: roles.map(() => -10),
    layered: tilt == null,
    azimuthDeg: yaw,
  });
  return spatialScopeLabels(projection, roles, {
    size,
    font,
    height: font,
    widths: roles.map((name) => Math.ceil(name.length * 0.59 * font) + 1),
  });
}

it("keeps the ring independent of automatic suppression and enlarges it only by request", () => {
  expect(layout(100, 12)).toHaveLength(11);
  expect(layout(100, 16)).toEqual([]);
  expect(layout(191, 16)).toHaveLength(11);
  for (const showAxes of [true, false]) {
    const radius = showAxes ? 40 : 45;
    const projected = scene(80, { showAxes });
    expect(projected.rings[0][24][0]).toBeCloseTo(50 + radius);
    expect(projected.bandHalfWidth).toBeCloseTo(radius * 0.09);
    expect(projected.centre[1]).toBeCloseTo(50);
  }
});

it("keeps names together and separated through the 7.1.4 camera sweep", () => {
  const scale = 191 / 100;
  let previous;
  let maxStep = 0;
  let minimumGap = Infinity;
  for (let step = 0; step <= 276; step++) {
    const labels = layout(191, 12, 7 + step * 0.3);
    expect(labels).toHaveLength(11);
    labels.forEach(({ x, y, width }, i) => {
      if (previous) {
        maxStep = Math.max(maxStep, Math.hypot(x - previous[i].x, y - previous[i].y) * scale);
      }
      for (const other of labels.slice(0, i)) {
        minimumGap = Math.min(
          minimumGap,
          Math.max(
            (Math.abs(x - other.x) - (width + other.width) / 2) * scale,
            Math.abs(y - other.y) * scale - 12
          )
        );
      }
    });
    previous = labels;
  }
  expect(maxStep).toBeLessThan(2);
  expect(minimumGap).toBeGreaterThanOrEqual(2 - 1e-6);
});

it("never returns a partial or out-of-bounds label set on a narrow rotating plot", () => {
  for (let yaw = 0; yaw < 360; yaw += 5) {
    const labels = layout(100, 12, 30, yaw);
    expect([0, 11]).toContain(labels.length);
    expect(
      labels.every(({ x, y, width }) => x >= width / 2 && x <= 100 - width / 2 && y >= 6 && y <= 94)
    ).toBe(true);
  }
});

it("shares movement near the displacement limit as the panel grows or the camera tilts", () => {
  for (let size = 273; size <= 286; size++) {
    expect(layout(size, 12, 65, 172)).toHaveLength(11);
  }
  expect(layout(120, 12, 58.3, 163)).toHaveLength(11);
  expect(layout(120, 12, 58.6, 163)).toHaveLength(11);
});

it("allows adjacent speakers to take up the remaining displacement before hiding names", () => {
  for (const size of [137, 138, 139]) expect(layout(size, 12, 65, 146)).toHaveLength(11);
  for (const tilt of [58.3, 58.6]) expect(layout(110, 12, tilt, 40)).toHaveLength(11);
});

it("separates front and elevated names sharing one Top spoke", () => {
  const directions = ["L", "R", "C", "Ctf"];
  const projection = scene(30, { directions, layered: true });
  const labels = spatialScopeLabels(projection, directions, {
    size: 320,
    font: 12,
    height: 12,
    widths: [9, 9, 9, 23],
  });
  expect(labels).toHaveLength(4);
  const pair = labels.filter((l) => l.label.startsWith("C"));
  expect(Math.abs(pair[0].x - pair[1].x) * 3.2).toBeGreaterThanOrEqual(18);
});

it("keeps the front and height names steady at a near-coincident 3D projection", () => {
  const before = layout(105, 12, 58.3, 8);
  const after = layout(105, 12, 58.6, 8);
  expect(before).toHaveLength(11);
  expect(after).toHaveLength(11);
  after.forEach(({ x, y }, i) => {
    expect(Math.hypot(x - before[i].x, y - before[i].y) * 1.05).toBeLessThan(2);
  });
});

it("accepts a shared Top spoke at exactly the displacement limit across resizes", () => {
  const directions = ["L", "R", "C", "Ctf"];
  for (const size of [303, 304, 305]) {
    const labels = spatialScopeLabels(scene(30, { directions, layered: true }), directions, {
      size,
      font: 12,
      height: 12,
      widths: [9, 9, 11, 33],
    });
    expect(labels).toHaveLength(4);
  }
});
