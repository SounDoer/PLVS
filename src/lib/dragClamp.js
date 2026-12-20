/**
 * @param {{x:number,y:number}} pos
 * @param {{w:number,h:number}} panel
 * @param {{w:number,h:number}} win
 * @returns {{x:number,y:number}}
 */
export function clampPanelPos(pos, panel, win) {
  return {
    x: Math.max(0, Math.min(pos.x, win.w - panel.w)),
    y: Math.max(0, Math.min(pos.y, win.h - panel.h)),
  };
}

// Percentages in translate refer to the rendered panel. Keep the saved position
// intact when the viewport shrinks or a wrapped form grows taller.
export function floatingPosition(pos) {
  const { x, y } = pos ?? { x: 0, y: 64 };
  const dx = pos ? `clamp(8px - ${x}px, 0px, 100dvw - 100% - ${x + 8}px)` : "calc(50dvw - 50%)";
  const dy = `clamp(8px - ${y}px, 0px, 100dvh - 100% - ${y + 8}px)`;
  return { left: x, top: y, translate: dx + " " + dy };
}
