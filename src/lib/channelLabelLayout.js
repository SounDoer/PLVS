const LABEL_GAP = 3;

export function minimumChannelLabels(count) {
  return count <= 2 ? count : Math.max(3, Math.ceil(count / 2));
}

/** Pick an evenly spaced subset of complete labels centered on their own lane. */
export function fitChannelLabels(span, thickness, gap, extents) {
  const candidates = [];
  for (const [index, extent] of extents.entries()) {
    const start = (index + 0.5) * thickness + index * gap - extent / 2;
    if (extent > 0 && start >= 0 && start + extent <= span) {
      candidates.push({ index, start, extent });
    }
  }
  const minimum = minimumChannelLabels(extents.length);
  for (let slots = candidates.length; slots >= minimum && slots > 0; slots--) {
    const visible = Array(extents.length).fill(false);
    let end = 0;
    let overlaps = false;
    for (let slot = 0; slot < slots; slot++) {
      const i =
        slots > 1
          ? Math.round((slot * (candidates.length - 1)) / (slots - 1))
          : Math.floor(candidates.length / 2);
      const { index, start, extent } = candidates[i];
      if (start < end) {
        overlaps = true;
        break;
      }
      visible[index] = true;
      end = start + extent + LABEL_GAP;
    }
    if (!overlaps) return visible;
  }
  return Array(extents.length).fill(false);
}
