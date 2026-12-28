import { interfaceScale } from "../../preferences/interfaceScale.js";
import { renderDeviceFileName } from "./fileNameImage.js";

// Bound each display string in UTF-8 even when every code point needs four bytes.
function shortText(value, limit = 55) {
  const chars = Array.from(String(value ?? ""), (c) => (c < " " || c === "\u007f" ? " " : c));
  const side = Math.floor((limit - 1) / 2);
  return chars.length > limit
    ? chars.slice(0, side).join("") + "…" + chars.slice(-side).join("")
    : chars.join("");
}

export function dashboardRows(size, file, labels) {
  const { heightL, fontS, fontL } = interfaceScale(size);
  const summary =
    file && labels.summary ? 16 + Math.ceil(fontS * 1.3) + Math.ceil(fontL * 1.35) : 0;
  return [(labels.autoHideControls ? 1 : 0) | (file ? 2 : 0), heightL, summary];
}

// This cache is scoped to one USB connection. A Config can be lost, so
// repeating a token alone is safe only after the device confirms delivery.
export function dashboardDelivery(render = renderDeviceFileName) {
  let cached = null;
  let confirmed = 0;
  return {
    confirm(revision) {
      if (Number.isInteger(revision) && cached && revision <= cached.latest) {
        confirmed = Math.max(confirmed, revision);
      }
    },
    config(revision, display, size, rows, { footer, summary }) {
      if (!display.dashboard) return {};
      const file = rows[2] ? summary : null;
      const names = [
        footer.sourceLabel,
        footer.loudnessProfileName,
        footer.activePresetName,
        file?.fileName,
      ];
      const labels = [
        ...names.map((value) => shortText(value)),
        shortText(file?.metadata, 63),
        !!file?.warnings.length,
        file?.metrics
          .slice(0, 10)
          .map(({ label, value, unit }) => [
            label,
            value ?? "-",
            value == null ? "" : (unit ?? ""),
          ]) ?? [],
      ];
      const key = JSON.stringify([size, names, labels]);
      if (cached?.key !== key) {
        const { fontS, fontM } = interfaceScale(size);
        const width = display.body.width;
        const masks = names.map((name, index) => {
          if (!name) return null;
          // Native text grows into space unused by the selected metrics.
          if (index === 3 && /^[ -~]+$/.test(name) && name.length <= 55) return null;
          if (index === 3)
            return render(
              name,
              Math.min(460, Math.min(Math.floor(width * 0.4), fontM * 24) - 32),
              fontM
            );
          // Use the device's Inter subset for Latin labels.
          if (!/[^\x20-\x7e\u00a0-\u00ff\u2013\u2014\u2026\u2212]/u.test(name)) return null;
          return render(name, Math.min(460, Math.floor((width - 16) / 3) - 96), fontS, 400);
        });
        cached = {
          key,
          id: revision,
          latest: revision,
          payload: {
            labels,
            ...(masks.some(Boolean) && { masks }),
          },
        };
      }
      cached.latest = revision;
      return {
        dashboard: { rows: [...rows, cached.id], ...(confirmed < cached.id && cached.payload) },
      };
    },
  };
}
