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
        vector: [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)],
      },
    ];
  })
);

export function spatialBalance(labels, rmsDb) {
  const channels = [];
  const weighted = [0, 0, 0];
  let total = 0;
  let strongest = -Infinity;
  let lfe;
  for (const [i, label] of labels.entries()) {
    const db = Number.isFinite(rmsDb[i]) ? rmsDb[i] : -Infinity;
    if (label === "LFE") {
      lfe = db;
      continue;
    }
    const direction = positions.get(label);
    if (!direction) return null;
    const power = 10 ** (db / 10);
    total += power;
    strongest = Math.max(strongest, db);
    direction.vector.forEach((v, k) => {
      weighted[k] += v * power;
    });
    channels.push({
      ...direction,
      channelIndex: i,
      label,
      radius: Math.min(1, Math.max(0, (db + 60) / 60)),
    });
  }
  channels.sort((a, b) => a.azimuth - b.azimuth);
  return { channels, lfe, centre: strongest > -60 ? weighted.map((v) => v / total) : null };
}
