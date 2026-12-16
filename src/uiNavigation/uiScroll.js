import { declaredTargets, locateUiTarget } from "./uiTargets.js";
import { createUiNavigationError } from "./uiNavigationModel.js";

const dimensions = {
  x: {
    size: "width",
    box: "offsetWidth",
    client: "clientWidth",
    border: "clientLeft",
    extent: "scrollWidth",
    offset: "scrollLeft",
    start: "left",
    overflow: "overflowX",
  },
  y: {
    size: "height",
    box: "offsetHeight",
    client: "clientHeight",
    border: "clientTop",
    extent: "scrollHeight",
    offset: "scrollTop",
    start: "top",
    overflow: "overflowY",
  },
};

function rendered(node) {
  if (!node.isConnected || node.closest('[inert], [aria-hidden="true"]')) return false;
  const rect = node.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== "hidden";
}

function resolve(id) {
  const matches = declaredTargets(document).filter(([key]) => key === id);
  if (!matches.length) throw createUiNavigationError("uiTargetNotFound");
  const target = matches.find(([, node]) => rendered(node))?.[1];
  if (!target) throw createUiNavigationError("uiTargetNotVisible");
  return target;
}

function axesFor(node) {
  const style = getComputedStyle(node);
  return Object.keys(dimensions).filter((axis) => {
    const { overflow, client } = dimensions[axis];
    return ["auto", "scroll"].includes(style[overflow]) && node[client] > 0;
  });
}

function containers(start) {
  const nodes = [];
  for (let node = start; node && node !== document.body; node = node.parentElement) {
    const axes = axesFor(node);
    if (axes.length) nodes.push({ node, axes });
  }
  return nodes;
}

function range(node, axis) {
  const { client, extent, offset } = dimensions[axis];
  const max = Math.max(0, node[extent] - node[client]);
  // WebViews round extents to integers but retain fractional scroll offsets.
  const position = Math.max(0, Math.min(max, node[offset]));
  return { position, max, percent: max ? (position * 100) / max : 0 };
}

function metrics(container) {
  if (!container) return null;
  const { node, axes } = container;
  const x = range(node, "x"),
    y = range(node, "y");
  return {
    axes,
    top: y.position,
    maxTop: y.max,
    clientHeight: node.clientHeight,
    percent: y.percent,
    left: x.position,
    maxLeft: x.max,
    clientWidth: node.clientWidth,
    percentX: x.percent,
  };
}

export function scrollTargetInfo() {
  const result = [];
  for (const [id, node] of declaredTargets(document)) {
    if (!id.startsWith("scroll:") || !rendered(node)) continue;
    const axes = axesFor(node);
    if (axes.length) result.push({ id, kind: "scroll", scroll: metrics({ node, axes }) });
  }
  return result;
}

export function readTargetScroll(id) {
  try {
    return metrics(containers(resolve(id))[0]);
  } catch (error) {
    if (error.reason === "uiTargetNotVisible") return null;
    throw error;
  }
}

// A covered WebView may pause animation frames. Always settle within a bounded time.
/** @returns {Promise<void>} */
function frame() {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cancelAnimationFrame(handle);
      resolve();
    }, 64);
    const handle = requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function scrollPlan(container, axis, params) {
  const { node } = container;
  const { position, max } = range(node, axis);
  const next = params.to
    ? ["top", "left"].includes(params.to)
      ? 0
      : max
    : params.percent !== undefined
      ? (max * params.percent) / 100
      : Math.min(max, Math.max(0, position + params.by));
  return { node, axis, position, next };
}

// Propagate the projected target position from each inner scroll area to its parent.
function revealPlans(target, parents) {
  const rect = target.getBoundingClientRect();
  const projected = { x: rect.left, y: rect.top };
  return parents.flatMap(({ node, axes }) =>
    axes.map((axis) => {
      const { position, max } = range(node, axis);
      const { start, border, client, size, box } = dimensions[axis];
      const bounds = node.getBoundingClientRect();
      // Menu zoom transitions scale the border box but leave client metrics and scroll
      // offsets in layout pixels. Measure in screen pixels and move in layout pixels.
      const scale = node[box] ? bounds[size] / node[box] : 1;
      const near = bounds[start] + node[border] * scale;
      const far = near + node[client] * scale;
      const first = projected[axis],
        last = first + rect[size];
      let delta = 0;
      if (first < near && last < far) delta = Math.max(first - near, last - far);
      if (last > far && first > near) delta = Math.min(first - near, last - far);
      const next = Math.min(max, Math.max(0, position + (scale > 0 ? delta / scale : delta)));
      projected[axis] -= (next - position) * scale;
      return { node, axis, position, next };
    })
  );
}

function requireVisibleDocument() {
  if (document.hidden) throw createUiNavigationError("uiTargetNotVisible");
}

export async function scrollUiTarget(method, params) {
  const target = resolve(params.target);
  requireVisibleDocument();
  const reveal = method === "ui.reveal";
  const parents = containers(reveal ? target.parentElement : target);
  const axis = params.axis ?? (["left", "right"].includes(params.to) ? "x" : "y");
  const container = reveal ? parents[0] : parents.find((item) => item.axes.includes(axis));
  if (!reveal && !container) throw createUiNavigationError("uiActionUnavailable");
  const plans = reveal ? revealPlans(target, parents) : [scrollPlan(container, axis, params)];
  const moves = plans.filter(({ position, next }) => position !== next);
  if (moves.length) {
    for (const node of new Set(moves.map((move) => move.node)))
      node.dispatchEvent(new Event("plvs-scroll-start", { bubbles: true }));
    const start = performance.now();
    const duration = params.durationMs ?? 0;
    for (;;) {
      requireVisibleDocument();
      const t = duration ? Math.min(1, (performance.now() - start) / duration) : 1;
      const progress = t * t * (3 - 2 * t);
      if (!target.isConnected || moves.some(({ node }) => !node.contains(target)))
        throw createUiNavigationError("uiTargetNotFound");
      if (!rendered(target)) throw createUiNavigationError("uiTargetNotVisible");
      for (const { node, axis, position, next } of moves) {
        node[dimensions[axis].offset] = position + (next - position) * progress;
      }
      if (t === 1) break;
      await frame();
    }
    // Settings follows scroll events on the next animation frame.
    await frame();
    requireVisibleDocument();
    await frame();
    requireVisibleDocument();
    if (resolve(params.target) !== target) throw createUiNavigationError("uiNotSettled");
  }
  if (reveal && !locateUiTarget(params.target).visible)
    throw createUiNavigationError("uiTargetNotVisible");
  return {
    target: params.target,
    changed: moves.some(({ node, axis, position }) => range(node, axis).position !== position),
    scroll: metrics(container),
  };
}
