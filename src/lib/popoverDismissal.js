// Radix waits for click to dismiss an outside press. Native dragging can consume
// that click, so header backgrounds notify open popovers before handing off.
export const DISMISS_POPOVERS = "plvs-dismiss-popovers";

export function dismissPopovers() {
  window.dispatchEvent(new Event(DISMISS_POPOVERS));
}

/** @param {import("react").PointerEvent<HTMLElement>} event */
export function dismissOnHeaderPress(event) {
  if (event.button === 0 && event.target === event.currentTarget) dismissPopovers();
}
