import { interfaceScale } from "../../preferences/interfaceScale.js";
import { renderDeviceFileName } from "./fileNameImage.js";

const utf8 = new TextEncoder();

// Include the terminator in the device's 224-byte field. Let LVGL fit
// native labels against actual column widths, even for long ASCII names.
function shortText(value, bytes = 223, source = false) {
  const chars = Array.from(String(value ?? ""), (c) => (c < " " || c === "\u007f" ? " " : c));
  const text = chars.join("");
  if (utf8.encode(text).length <= bytes) return text;
  // Keep enough tail for Desktop's seven stem characters and the extension.
  const suffix = source ? "…" : "…" + chars.slice(-13).join("");
  let remaining = bytes - utf8.encode(suffix).length;
  let head = "";
  for (const c of chars) {
    remaining -= utf8.encode(c).length;
    if (remaining < 0) break;
    head += c;
  }
  return head + suffix;
}

// A multilingual mask cannot grow after transmission. Reserve a conservative
// width for every requested column, including the gap before it. If the row
// is dense, the device still guarantees the minimum name area before overflow.
function fileMaskWidth(width, { fontM, fontL }, metrics, warning) {
  const minimum = Math.min(Math.floor(width * 0.4), fontM * 24) - 12;
  const meta = (text) => text.length * Math.ceil(fontM * 1.2);
  const columns = metrics.reduce(
    (used, [label, value, unit]) =>
      used + 12 + Math.max(meta(label), value.length * fontL + 4 + meta(unit)),
    0
  );
  return Math.min(460, Math.max(minimum, width - 16 - columns) - (warning ? 20 : 0));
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
        ...names.map((value, i) => shortText(value, 223, i === 0)),
        shortText(file?.metadata, 255),
        !!file?.warnings.length,
        file?.metrics
          .slice(0, 10)
          .map(({ label, value, unit }) => [
            label,
            value ?? "-",
            value == null ? "" : (unit ?? ""),
          ]) ?? [],
      ];
      const width = display.body.width;
      const key = JSON.stringify([size, width, names, labels]);
      if (cached?.key !== key) {
        const scale = interfaceScale(size);
        const fields = names.slice(0, 3).filter(Boolean).length;
        const masks = names.map((name, index) => {
          if (!name) return null;
          if (index === 3) {
            if (/^[ -~]+$/.test(name)) return null;
            return render(name, fileMaskWidth(width, scale, labels[6], labels[5]), scale.fontM);
          }
          // Use the device's Inter subset for Latin labels.
          if (!/[^\x20-\x7e\u00a0-\u00ff\u2013\u2014\u2026\u2212]/u.test(name)) return null;
          return render(
            name,
            Math.min(460, Math.floor((width - 16) / fields) - 96),
            scale.fontS,
            400
          );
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
