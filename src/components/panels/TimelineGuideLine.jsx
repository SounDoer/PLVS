// Project the endpoints directly. Rotating a parent group can leave WebView2 using
// the previous axis scale for non-scaling strokes and their dash pattern.
/**
 * @param {{
 *   geometry: ReturnType<typeof import("../../math/panelOrientation.js").panelOrientation>,
 *   fraction: number,
 *   width: number,
 *   height: number,
 *   stroke: string,
 *   children?: import("react").ReactNode,
 * }} props
 */
export function TimelineGuideLine({
  geometry,
  fraction,
  width,
  height,
  stroke,
  children,
  ...attrs
}) {
  const position = geometry.timePosition(fraction);
  const x = geometry.vertical ? 0 : position * width;
  const y = geometry.vertical ? position * height : 0;
  return (
    <line
      {...attrs}
      x1={x}
      y1={y}
      x2={geometry.vertical ? width : x}
      y2={geometry.vertical ? y : height}
      stroke={stroke}
      strokeWidth="var(--ui-chart-guide-width)"
      strokeDasharray="var(--ui-chart-dash)"
      vectorEffect="non-scaling-stroke"
    >
      {children}
    </line>
  );
}
