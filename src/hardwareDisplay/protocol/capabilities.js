/**
 * What the connected display reports about itself in Hello (docs/hardware-display-protocol.md): its layout
 * limits, its geometry and what each module can draw. PLVS prepares ticks, columns and layouts for
 * these, so no display's sizes are built in; `DEFAULT_DISPLAY` is what firmware from before it
 * reported them draws with.
 */

/**
 * @typedef {[number, number, number, number]} Insets left, top, right, bottom
 * @typedef {{ chart: Insets, chartWithTopInset?: Insets, meterVertical: Insets, meterHorizontal: Insets }} PanelInsets
 * @typedef {{
 *   limits: { maxPanels: number, maxNodes: number, maxChildren: number, maxChannels: number },
 *   body: { width: number, height: number },
 *   gap: number,
 *   dashboard?: boolean,
 *   followsInterfaceSize?: boolean,
 *   acceptsChartStart?: boolean,
 *   sharedTypography?: boolean,
 *   positionedTimeTicks?: boolean,
 *   approximateStats?: boolean,
 *   insets: PanelInsets,
 *   insetsBare: PanelInsets | null,
 *   modulePanels: Record<string, number>,
 *   moduleChannels: Record<string, number>,
 * }} DeviceDisplay
 */

/** @type {Readonly<DeviceDisplay>} */
export const DEFAULT_DISPLAY = Object.freeze({
  limits: Object.freeze({ maxPanels: 8, maxNodes: 16, maxChildren: 4, maxChannels: 16 }),
  // 800×480, a 56 px Header, 4 px gaps and 8 px margins.
  body: Object.freeze({ width: 784, height: 416 }),
  gap: 4,
  insets: Object.freeze({
    chart: /** @type {Insets} */ ([40, 34, 12, 22]),
    meterVertical: /** @type {Insets} */ ([40, 34, 12, 28]),
    meterHorizontal: /** @type {Insets} */ ([36, 34, 12, 24]),
  }),
  /** The insets with axes and labels hidden; null where the display always draws them. */
  insetsBare: null,
  /** Panels of one module it draws, where fewer than `maxPanels`. */
  modulePanels: Object.freeze({}),
  /** Channels a module draws, where fewer than `maxChannels`. */
  moduleChannels: Object.freeze({ waveform: 8 }),
});

const positive = (value) => Number.isInteger(value) && value > 0;
const size = (value) =>
  Array.isArray(value) && value.length === 2 && value.every(positive) ? value : null;
const insets = (value) =>
  Array.isArray(value) && value.length === 4 && value.every((v) => Number.isInteger(v) && v >= 0)
    ? /** @type {Insets} */ (value)
    : null;

function counts(value, fallback) {
  if (!value || typeof value !== "object") return fallback;
  return Object.fromEntries(Object.entries(value).filter(([, count]) => positive(count)));
}

/**
 * The display behind a Hello; whatever it does not report, or reports unusably, is the default.
 * @param {Record<string, any> | null | undefined} hello as Rust passes it on
 * @returns {DeviceDisplay}
 */
export function displayFromHello(hello) {
  const base = DEFAULT_DISPLAY;
  const limit = (key) => (positive(hello?.[key]) ? hello[key] : base.limits[key]);
  const body = size(hello?.body);
  const inset = (key) => insets(hello?.insets?.[key]) ?? base.insets[key];
  const chartWithTopInset = insets(hello?.insets?.chartWithTopInset);
  const bareWithTopInset = insets(hello?.insetsBare?.chartWithTopInset);
  const bare = ["chart", "meterVertical", "meterHorizontal"].map((key) =>
    insets(hello?.insetsBare?.[key])
  );
  return {
    limits: {
      maxPanels: limit("maxPanels"),
      maxNodes: limit("maxNodes"),
      maxChildren: limit("maxChildren"),
      maxChannels: limit("maxChannels"),
    },
    ...(hello?.dashboard === true &&
      hello.interfaceSizing === true &&
      hello.sharedTypography === true &&
      hello.gap === 4 &&
      body &&
      body[0] >= 800 &&
      body[1] >= 400 &&
      size(hello.resolution)?.[0] === body[0] + 8 &&
      hello.resolution[1] === body[1] + 60 && { dashboard: true }),
    ...(hello?.interfaceSizing === true && { followsInterfaceSize: true }),
    ...(hello?.positionedTimeTicks === true && { positionedTimeTicks: true }),
    ...(hello?.approximateStats === true && { approximateStats: true }),
    ...(hello?.sharedTypography === true && { sharedTypography: true }),
    ...(hello?.chartStart === true && { acceptsChartStart: true }),
    body: body ? { width: body[0], height: body[1] } : base.body,
    gap: Number.isInteger(hello?.gap) && hello.gap >= 0 ? hello.gap : base.gap,
    insets: {
      chart: inset("chart"),
      ...(chartWithTopInset ? { chartWithTopInset } : {}),
      meterVertical: inset("meterVertical"),
      meterHorizontal: inset("meterHorizontal"),
    },
    insetsBare: bare.every(Boolean)
      ? {
          chart: bare[0],
          ...(bareWithTopInset ? { chartWithTopInset: bareWithTopInset } : {}),
          meterVertical: bare[1],
          meterHorizontal: bare[2],
        }
      : null,
    modulePanels: counts(hello?.modulePanels, base.modulePanels),
    moduleChannels: counts(hello?.moduleChannels, base.moduleChannels),
  };
}

/**
 * The display as it draws with the Workbench's Hide Axes & Labels: without them, panels whose
 * display can hide them give the labels' space to the plot.
 * @param {DeviceDisplay} display
 * @param {boolean} axes false while axes and labels are hidden
 * @returns {DeviceDisplay}
 */
export function displayWithAxes(display, axes) {
  return axes || !display.insetsBare ? display : { ...display, insets: display.insetsBare };
}

/** Pixels an inset takes off a frame's width and height. */
export const insetWidth = (/** @type {Insets} */ [left, , right]) => left + right;
export const insetHeight = (/** @type {Insets} */ [, top, , bottom]) => top + bottom;

/** The most channels of a module the display draws. */
export function displayChannels(display, moduleId) {
  return Math.min(
    display.limits.maxChannels,
    display.moduleChannels[moduleId] ?? display.limits.maxChannels
  );
}
