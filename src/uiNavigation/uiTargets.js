/**
 * Named pointer targets in the main WebView. A component names what it renders with
 * `data-ui-target="<kind>:<key>"`, or, inside a panel, with `data-ui-part="<part>"` under the panel
 * container's `data-ui-panel="<panelId>"`, which is addressed as `panel:<panelId>:<part>`. Agent
 * Control resolves only names a mounted component declared; it never accepts selectors, labels or
 * coordinates.
 */

// A kind, then the owner's own key: Device and Preset IDs keep whatever characters their family
// reports. Matching is an exact string comparison, never a selector, so the key needs no escaping.
const TARGET_ID = /^[a-z][a-z-]*:[^\s"'`\\<>]{1,256}$/;

export function isUiTargetId(value) {
  return typeof value === "string" && value.length <= 256 && TARGET_ID.test(value);
}

const CLIPPING_OVERFLOW = new Set(["auto", "scroll", "hidden", "clip"]);

function visibleRect(element, windowObject = globalThis.window) {
  if (!element?.isConnected) return null;
  const style = windowObject?.getComputedStyle?.(element);
  if (style && (style.visibility === "hidden" || style.display === "none")) return null;
  const rect = element.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return null;
  let left = Math.max(0, rect.left);
  let top = Math.max(0, rect.top);
  let right = Math.min(windowObject?.innerWidth ?? Infinity, rect.right);
  let bottom = Math.min(windowObject?.innerHeight ?? Infinity, rect.bottom);
  if (left >= right || top >= bottom) return null;
  // An inner list can clip a row while it is still inside the WebView.
  for (
    let parent = element.parentElement;
    parent && parent !== element.ownerDocument.body;
    parent = parent.parentElement
  ) {
    // Negative offsets can clip a target without increasing the scroll extent.
    const clipping = windowObject?.getComputedStyle?.(parent);
    const clipX = CLIPPING_OVERFLOW.has(clipping?.overflowX || clipping?.overflow);
    const clipY = CLIPPING_OVERFLOW.has(clipping?.overflowY || clipping?.overflow);
    if (!clipX && !clipY) continue;
    const bounds = parent.getBoundingClientRect();
    // Menu zoom transitions scale the border box but leave client metrics in layout pixels.
    if (clipX) {
      const scale = parent.offsetWidth ? bounds.width / parent.offsetWidth : 1;
      const start = bounds.left + parent.clientLeft * scale;
      left = Math.max(left, start);
      right = Math.min(right, start + parent.clientWidth * scale);
    }
    if (clipY) {
      const scale = parent.offsetHeight ? bounds.height / parent.offsetHeight : 1;
      const start = bounds.top + parent.clientTop * scale;
      top = Math.max(top, start);
      bottom = Math.min(bottom, start + parent.clientHeight * scale);
    }
    if (left >= right || top >= bottom) return null;
  }
  return { left, top, width: right - left, height: bottom - top };
}

function panelParts(root) {
  const entries = [];
  for (const panel of root.querySelectorAll("[data-ui-panel]")) {
    const panelId = panel.getAttribute("data-ui-panel");
    if (!panelId) continue;
    entries.push([`panel:${panelId}`, panel]);
    for (const part of panel.querySelectorAll("[data-ui-part]")) {
      // A nested panel container owns its own parts.
      if (part.closest("[data-ui-panel]") !== panel) continue;
      entries.push([`panel:${panelId}:${part.getAttribute("data-ui-part")}`, part]);
    }
  }
  return entries;
}

export function declaredTargets(root) {
  const entries = [];
  for (const element of root.querySelectorAll("[data-ui-target]")) {
    entries.push([element.getAttribute("data-ui-target"), element]);
  }
  return [...entries, ...panelParts(root)].filter(([id]) => isUiTargetId(id));
}

export function findVisibleUiTarget(id, root, windowObject) {
  return (
    declaredTargets(root).find(
      ([candidate, element]) => candidate === id && visibleRect(element, windowObject)
    )?.[1] ?? null
  );
}

/** Reads states exposed by the rendered element through native controls or ARIA. */
function targetState(element) {
  const state = {};
  for (const name of ["pressed", "expanded", "selected", "checked", "disabled"]) {
    const value = element.getAttribute(`aria-${name}`);
    if (value === "true" || value === "false") state[name] = value === "true";
    if (value === "mixed" && (name === "pressed" || name === "checked")) state[name] = value;
  }
  if (element.matches("button, input, select, textarea, option, optgroup, fieldset")) {
    state.disabled = element.matches(":disabled") || state.disabled === true;
  }
  if (element.matches('input[type="checkbox"], input[type="radio"]')) {
    state.checked = element.indeterminate ? "mixed" : element.checked;
  }
  if (element.matches("option")) state.selected = element.selected;
  return Object.keys(state).length ? state : undefined;
}

/** Every currently visible target, in document order, each id once. */
export function listUiTargets(root = globalThis.document) {
  const seen = new Set();
  const targets = [];
  for (const [id, element] of declaredTargets(root)) {
    if (seen.has(id) || !visibleRect(element)) continue;
    seen.add(id);
    const state = targetState(element);
    const listboxId = state?.expanded === true ? element.getAttribute("aria-controls") : null;
    const listbox = listboxId ? element.ownerDocument.getElementById(listboxId) : null;
    const options =
      listbox?.getAttribute("role") === "listbox"
        ? Array.from(listbox.querySelectorAll('[role="option"][data-select-value]'), (option) => ({
            value: option.getAttribute("data-select-value"),
            label: option.textContent.trim(),
            selected: option.getAttribute("data-state") === "checked",
            disabled: option.hasAttribute("data-disabled"),
          }))
        : null;
    targets.push({
      id,
      kind: id.split(":")[0],
      ...(state && { state }),
      ...(options?.length && { options }),
    });
  }
  return targets;
}

/**
 * Resolves a target in the main WebView first, then in the Dock toolbar and editor WebViews, whose
 * targets those windows report themselves. `surface` names the WebView the rect belongs to.
 *
 * @param {string} id
 * @param {() => { id: string, rect: any, surface: string }[]} [accessoryTargets]
 */
export function resolveUiTarget(id, accessoryTargets = () => []) {
  const main = locateUiTarget(id);
  if (main.found) return { ...main, surface: "main" };
  const accessory = accessoryTargets().find((target) => target.id === id);
  if (!accessory) return main;
  return {
    found: true,
    visible: true,
    rect: accessory.rect,
    viewport: null,
    surface: accessory.surface,
  };
}

/**
 * Where a target is, in CSS pixels relative to the main WebView viewport. A declared but hidden
 * target reports `visible: false`; an undeclared one reports `found: false`.
 */
export function locateUiTarget(id, root = globalThis.document) {
  const viewport = { width: globalThis.innerWidth, height: globalThis.innerHeight };
  const matches = declaredTargets(root).filter(([candidate]) => candidate === id);
  if (matches.length === 0) return { found: false, visible: false, rect: null, viewport };
  for (const [, element] of matches) {
    const rect = visibleRect(element);
    if (rect) {
      const state = targetState(element);
      return {
        found: true,
        visible: true,
        ...(state && { state }),
        rect: {
          x: Math.round(rect.left * 100) / 100,
          y: Math.round(rect.top * 100) / 100,
          width: Math.round(rect.width * 100) / 100,
          height: Math.round(rect.height * 100) / 100,
        },
        viewport,
      };
    }
  }
  return { found: true, visible: false, rect: null, viewport };
}
