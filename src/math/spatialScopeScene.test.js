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

// The display harness reads these projected points directly. Preserve the wire precision
// for inputs and integer label boxes for outputs. No renderer-specific font is required.
it("shares speaker layout cases with the firmware", async () => {
  const cases = [];
  function sample(name, directions, size, font, height, tilt, yaw = 0, widths = null) {
    const projection = scene(tilt ?? 0, {
      directions,
      rmsDb: directions.map(() => -10),
      layered: tilt == null,
      azimuthDeg: yaw,
    });
    const measured = widths ?? directions.map((s) => Math.ceil(s.length * 0.59 * font) + 1);
    const labels = spatialScopeLabels(projection, directions, {
      size,
      font,
      height,
      widths: measured,
    });
    const point = (xy) => xy.map((v) => Math.round((v / 100) * 65534));
    const upper = projection.rings[1];
    cases.push({
      name,
      size,
      font,
      height,
      centre: point(projection.centre),
      opposite: upper ? [point(upper[0]), point(upper[upper.length / 2])] : [],
      speakers: projection.channels.map((ch) => [
        ...point(ch.end),
        Number(ch.upper),
        measured[ch.channelIndex],
      ]),
      boxes: labels.map(({ x, y, channelIndex }) => [
        Math.round((x * size) / 100 - measured[channelIndex] / 2),
        Math.round((y * size) / 100 - height / 2),
      ]),
    });
  }
  sample("stereo", ["L", "R"], 148, 11, 14, null);
  sample(
    "unequal widths",
    ["L", "R", "C", "LFE", "Ls", "Rs"],
    184,
    12,
    15,
    null,
    0,
    [8, 9, 9, 23, 16, 19]
  );
  sample("shared spoke", ["L", "R", "C", "Ctf"], 304, 12, 12, null, 0, [9, 9, 11, 33]);
  sample("narrow", roles, 100, 16, 20, null);
  sample("large", roles, 264, 16, 20, null);
  sample("overhead", ["L", "R", "Ctm"], 240, 14, 18, 7);
  for (const tilt of [7, 15, 30, 45, 60, 67.5, 80, 90]) {
    sample(`tilt ${tilt}`, roles, 191, 12, 12, tilt, 16.04281826366305);
  }
  for (const yaw of [0, 45, 100, 180, 270]) {
    sample(`yaw ${yaw}`, roles, 180, 12, 15, 30, yaw);
  }
  expect(cases.find((c) => c.name === "narrow").boxes).toEqual([]);
  expect(cases.find((c) => c.name === "large").boxes).toHaveLength(11);
  const lines = cases.map((c) => JSON.stringify(c));
  await expect(`[\n${lines.join(",\n")}\n]\n`).toMatchFileSnapshot(
    "../../fixtures/spatial-labels.json"
  );
});
