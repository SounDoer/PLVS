import { interfaceScale } from "../preferences/interfaceScale.js";

/** Intrinsic content may scroll; it must never grow its native host past the shared editor cap. */
export function deriveAuthoringLayout({
  width,
  height,
  bodyScrollHeight = 0,
  bodyClientHeight = 0,
  preview = false,
  view,
  interfaceSize,
  webviewScale = 1,
}) {
  const scale = interfaceScale(interfaceSize);
  const naturalHeight = Math.ceil(height + Math.max(0, bodyScrollHeight - bodyClientHeight));
  const bounded = view === "theme" || view === "profile" || view === "mix";
  // Request the preferred width, not a measurement already clipped to the current host.
  // This lets a larger Interface Size grow the window while CSS still fits narrow monitors.
  const preferredWidth = bounded
    ? scale.widthM
    : view === "feedback" || view === "closeConfirmation"
      ? scale.widthS
      : view === "libraryConflict"
        ? scale.widthM
        : width;
  return {
    width: preview ? Math.max(816, Math.ceil(width) + 16) : Math.ceil(preferredWidth) + 16,
    height: preview
      ? 800
      : (bounded ? Math.min(naturalHeight, scale.heightCap) : naturalHeight) + 16,
    preview,
    webviewScale,
  };
}
