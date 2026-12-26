import { act, fireEvent } from "@testing-library/react";
import { vi } from "vitest";
import { installKeyboardNavigationTracking } from "../lib/keyboardNavigation.js";
import { DELAY_MS } from "../lib/motion.js";

function dwell(enter) {
  const fake = vi.isFakeTimers();
  if (!fake) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    enter();
    act(() => vi.advanceTimersByTime(DELAY_MS));
  } finally {
    if (!fake) vi.useRealTimers();
  }
}

export function hoverForTip(element) {
  dwell(() => {
    fireEvent.mouseEnter(element);
    fireEvent.pointerMove(element, { pointerType: "mouse" });
  });
}
export function pointerForTip(element) {
  dwell(() => fireEvent.pointerEnter(element));
}
export function tabForTip(element) {
  const dispose = installKeyboardNavigationTracking();
  try {
    dwell(() => {
      fireEvent.keyDown(document, { key: "Tab" });
      act(() => element.focus());
    });
  } finally {
    dispose();
  }
}
