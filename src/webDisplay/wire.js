// Preserve silence (-Infinity) separately from a missing value (null). All
// payloads are projections, never the history objects, controllers or stores.
export function encodePacket(packet) {
  return JSON.stringify(packet, (_, value) => {
    // Long analysis vectors dominate the traffic. Use their native Float32
    // precision instead of repeatedly printing 16 decimal places per band.
    const typed = ArrayBuffer.isView(value);
    if (typed || (Array.isArray(value) && value.length >= 32 && typeof value[0] === "number")) {
      const list = /** @type {ArrayLike<number>} */ (value);
      if (list.length >= 32 && (typed || value.every((n) => typeof n === "number"))) {
        const array = value instanceof Float32Array ? value : Float32Array.from(list);
        const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
        if ("toBase64" in bytes && typeof bytes.toBase64 === "function")
          return { $f32: bytes.toBase64() };
        let binary = "";
        for (let i = 0; i < bytes.length; i += 8192)
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
        return { $f32: btoa(binary) };
      }
      if (typed) return Array.from(list);
    }
    if (typeof value === "number" && !Number.isFinite(value)) return { $db: String(value) };
    return value;
  });
}

export function decodePacket(text) {
  return JSON.parse(text, (_, value) => {
    if (typeof value?.$f32 === "string") {
      const bytes = atob(value.$f32);
      const data = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) data[i] = bytes.charCodeAt(i);
      return Array.from(new Float32Array(data.buffer));
    }
    return typeof value?.$db === "string" ? Number(value.$db) : value;
  });
}

export function fields(source, names) {
  if (!source) return undefined;
  return Object.fromEntries(names.split(" ").map((name) => [name, source[name]]));
}

// Multiple tabs can request the same analysis key with different overlays.
export function spectrumSnapshotKey(key, { withMaxHold = false } = {}) {
  return JSON.stringify([key, withMaxHold]);
}
export function vectorscopeSnapshotKey(
  key,
  { withMaxHold = false, withPolarLevel = withMaxHold } = {}
) {
  return JSON.stringify([key, withMaxHold, withPolarLevel]);
}
export function stereoMapSnapshotKey(key, mode, range, { withHold = false } = {}) {
  return JSON.stringify([key, mode, range.lowerBound, range.upperBound, withHold]);
}
