import { displayRowRevision } from "../lib/displayRows.js";
import { encodePacket } from "./wire.js";

const rowSections = new Set(["holds", "spectrumResultsByKey", "stereoMapResultsByKey"]);

// The projection contains either one frequency grid per key or one flat
// record of curves per key. Include keys and field names, not only versions:
// moving the same Hold to another tab changes the packet.
function signature(name, section) {
  const grids = name === "bandCentersByKey";
  if (!grids && !rowSections.has(name)) return null;
  const parts = [];
  for (const [key, entry] of Object.entries(section)) {
    if (!entry) return null;
    parts.push(key);
    if (grids) {
      const revision = displayRowRevision(entry);
      if (revision === undefined) return null;
      parts.push(revision);
    } else {
      for (const [field, row] of Object.entries(entry)) {
        if (row == null) {
          parts.push(field, row === null ? null : false);
          continue;
        }
        const revision = displayRowRevision(row);
        if (revision === undefined) return null;
        parts.push(field, revision);
      }
      parts.push(null);
    }
  }
  return parts;
}

// One previous encoding per section, shared by the current publisher only.
// A hit skips conversion, never the per-viewer delivery check.
export function createSectionEncoder() {
  const previous = new Map();
  return (name, value) => {
    const parts = signature(name, value);
    if (!parts) return encodePacket(value);
    const cached = previous.get(name);
    if (
      cached &&
      cached.parts.length === parts.length &&
      parts.every((part, i) => part === cached.parts[i])
    )
      return cached.text;
    const text = encodePacket(value);
    previous.set(name, { parts, text });
    return text;
  };
}
