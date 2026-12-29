import { CENTI_DB_NO_VALUE, decodeCentiDb, encodeCentiDb } from "../lib/packedHistoryCodecs.js";

function base64(array) {
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  if ("toBase64" in bytes && typeof bytes.toBase64 === "function") return bytes.toBase64();
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(binary);
}

function unpack(text) {
  const bytes = atob(text);
  const data = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) data[i] = bytes.charCodeAt(i);
  return data.buffer;
}

const channelLevels = new Set([
  "peakDb",
  "rmsDb",
  "truePeakMaxByChannel",
  "samplePeakMaxByChannel",
]);
const spectrumRows = new Set([
  "dbList",
  "dbListB",
  "smoothDb",
  "smoothDbB",
  "primary",
  "secondary",
]);

// The slab already owns centi-dB rows. Borrow them only for this synchronous
// serialization. A missing secondary bin means NaN, not the primary silence
// sentinel. Preserve its original Float32 encoding and the short-row format.
export function spectrumHistoryRow(row) {
  if (!row) return undefined;
  const a = row.packedDbList;
  const b = row.packedDbListB;
  return {
    timestampMs: row.timestampMs,
    dbList: a instanceof Int16Array && a.length >= 32 ? { $cdb: base64(a) } : row.dbList,
    dbListB:
      b instanceof Int16Array && b.length >= 32 && !b.includes(CENTI_DB_NO_VALUE)
        ? { $cdb: base64(b) }
        : row.dbListB,
  };
}

// Archived spectrum rows often already use centi-dB. Never round a Live
// curve to fit. A single different Float32 (including NaN or -0) opts out.
function exactCentiDb(array) {
  let codes;
  for (let i = 0; i < array.length; i++) {
    const code = encodeCentiDb(array[i]);
    if (Object.is(code, -0) || !Object.is(Math.fround(decodeCentiDb(code)), array[i])) return null;
    codes ??= new Int16Array(array.length);
    codes[i] = code;
  }
  return codes;
}

// Preserve silence (-Infinity) separately from a missing value (null). All
// payloads are projections, never the history objects, controllers or stores.
export function encodePacket(packet) {
  return JSON.stringify(packet, (key, value) => {
    const typed = ArrayBuffer.isView(value);
    if (typed || (Array.isArray(value) && value.length >= 8 && typeof value[0] === "number")) {
      const list = /** @type {ArrayLike<number>} */ (value);
      if (list.length >= 8 && (typed || value.every((n) => typeof n === "number"))) {
        // Small multichannel readings previously used JSON doubles. Preserve
        // that precision and keep compact literal lists when they are cheaper.
        if (list.length < 32 && channelLevels.has(key)) {
          const packed = base64(Float64Array.from(list));
          const plain = Array.from(list);
          if (
            plain.every((n) => typeof n === "number") &&
            JSON.stringify(plain).length > packed.length + 11
          )
            return { $f64: packed };
        }
        if (list.length >= 32) {
          const array = value instanceof Float32Array ? value : Float32Array.from(list);
          const codes = spectrumRows.has(key) && exactCentiDb(array);
          return codes ? { $cdb: base64(codes) } : { $f32: base64(array) };
        }
      }
      if (typed) return Array.from(list);
    }
    if (typeof value === "number" && !Number.isFinite(value)) return { $db: String(value) };
    return value;
  });
}

export function decodePacket(text) {
  return JSON.parse(text, (key, value) => {
    // Spectrogram retains many rows. Keep packed levels at their decoded
    // Float32 precision without expanding each row into a JS number array.
    const levels = key === "dbList" || key === "dbListB";
    if (typeof value?.$cdb === "string") {
      const codes = new Int16Array(unpack(value.$cdb));
      if (levels) return Float32Array.from(codes, decodeCentiDb);
      return Array.from(codes, (code) => Math.fround(decodeCentiDb(code)));
    }
    if (typeof value?.$f64 === "string") return Array.from(new Float64Array(unpack(value.$f64)));
    if (typeof value?.$f32 === "string") {
      const floats = new Float32Array(unpack(value.$f32));
      return levels ? floats : Array.from(floats);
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
