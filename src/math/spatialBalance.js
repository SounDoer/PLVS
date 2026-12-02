const DISPLAY_FLOOR_DB = -84;

// Nominal speaker directions for display, in degrees from front and from ear level.
// Channel order belongs to the monitored layout and can differ between two equal-sized inputs.
const directions = {
  L: [-30, 0],
  R: [30, 0],
  C: [0, 0],
  Ls: [-100, 0],
  Rs: [100, 0],
  Lb: [-145, 0],
  Rb: [145, 0],
  Cs: [180, 0],
  Lw: [-60, 0],
  Rw: [60, 0],
  Lc: [-15, 0],
  Rc: [15, 0],
  Ltf: [-45, 45],
  Rtf: [45, 45],
  Ltm: [-90, 45],
  Rtm: [90, 45],
  Ltr: [-135, 45],
  Rtr: [135, 45],
  Ctf: [0, 45],
  Ctm: [0, 90],
  Ctr: [180, 45],
};
const positions = new Map(
  Object.entries(directions).map(([role, [azimuth, elevation]]) => {
    const a = (azimuth * Math.PI) / 180;
    const e = (elevation * Math.PI) / 180;
    return [
      role,
      {
        azimuth,
        upper: elevation > 0,
        horizontal: elevation === 90 ? [0, 0, 0] : [Math.sin(a), 0, Math.cos(a)],
        vector: [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)],
      },
    ];
  })
);

export function spatialBalance(labels, rmsDb, layered = false) {
  const channels = [];
  const beds = Array.from({ length: 2 }, () => ({
    weighted: [0, 0, 0],
    total: 0,
    strongest: -Infinity,
  }));
  for (const [i, label] of labels.entries()) {
    if (label === "LFE") continue;
    const db = Number.isFinite(rmsDb[i]) ? rmsDb[i] : -Infinity;
    const direction = positions.get(label);
    if (!direction) return null;
    const power = 10 ** (db / 10);
    const bed = beds[Number(direction.upper)];
    const vector = layered ? direction.horizontal : direction.vector;
    bed.total += power;
    bed.strongest = Math.max(bed.strongest, db);
    vector.forEach((v, k) => {
      bed.weighted[k] += v * power;
    });
    channels.push({
      vector,
      upper: direction.upper,
      azimuth: direction.azimuth,
      channelIndex: i,
      label,
      radius: Math.min(1, Math.max(0, (db - DISPLAY_FLOOR_DB) / -DISPLAY_FLOOR_DB)),
    });
  }
  channels.sort((a, b) => a.azimuth - b.azimuth);
  return {
    channels,
    centres: beds.map(({ weighted, total, strongest }) =>
      strongest > DISPLAY_FLOOR_DB ? weighted.map((v) => v / total) : null
    ),
  };
}
