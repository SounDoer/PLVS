const LABEL_GAP = 3;

// An edge annotation must leave the centred channel name readable in every lane.
export function fitsChannelBoundary({ boundary, metrics, thickness, widthLimit, vertical }) {
  if (!boundary || (!vertical && boundary.width > widthLimit)) return false;
  return metrics.every(({ width, height }) => {
    const free = (thickness - (vertical ? width : height)) / 2;
    return free >= (vertical ? boundary.width : boundary.height) + LABEL_GAP;
  });
}

export function minimumChannelLabels(count) {
  return count <= 2 ? count : Math.max(3, Math.ceil(count / 2));
}

export function measureChannelLabels(probes) {
  const [overhangProbe, ...labelProbes] = probes.children;
  const metrics = labelProbes.map((pair) => {
    const [full, minimum] = pair.children;
    const { width, height } = full.getBoundingClientRect();
    return { width, height, minWidth: Math.min(width, minimum.getBoundingClientRect().width) };
  });
  // Rail labels extend left into the panel padding and end halfway into the axis gap.
  return { metrics, overhang: overhangProbe.getBoundingClientRect().width };
}

/** Bottom labels have a cell per channel. Left labels share width but compete for height. */
export function fitChannelLabelRail({ placement, span, thickness, gap = 0, widthLimit, metrics }) {
  if (!metrics.some(({ width }) => width > 0)) return null;
  if (placement === "bottom") {
    const readable = metrics.filter(({ minWidth }) => minWidth > 0 && minWidth <= thickness);
    const showRow = readable.length >= minimumChannelLabels(metrics.length);
    return metrics.map(() => showRow);
  }
  const extents = metrics.map(({ minWidth, height }) =>
    minWidth > 0 && minWidth <= widthLimit ? height : 0
  );
  return fitChannelLabels(span, thickness, gap, extents);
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
