import { normalizeInterfaceSize } from "../settings/defaults.js";

function scale(fontS, fontM, fontL, heightS, icon, chartStart) {
  const heightM = heightS + 4;
  // Fixed insets and icon targets still need room when Small uses 12px text.
  const widthBase = Math.max(fontM, 13);
  const toggle = 2 * Math.round(heightS / 3);
  return Object.freeze({
    fontS,
    fontM,
    fontL,
    heightS,
    icon,
    heightM,
    heightL: heightS + 8,
    widthS: widthBase * 24,
    widthM: widthBase * 32,
    widthL: widthBase * 40,
    toggle,
    switchWidth: toggle * 2 - 4,
    toggleThumb: toggle - 4,
    sliderTrack: toggle / 2,
    heightCap: heightM * 20,
    chartStart,
  });
}

// CSS pixels. Resolve once per profile so JS geometry and CSS share the same rounding.
const scales = {
  small: scale(10, 12, 16, 24, 14, 28),
  default: scale(11, 14, 18, 26, 14, 32),
  large: scale(13, 15, 21, 28, 16, 36),
  "extra-large": scale(15, 18, 24, 32, 18, 40),
};

export function interfaceScale(size) {
  return scales[normalizeInterfaceSize(size)];
}
