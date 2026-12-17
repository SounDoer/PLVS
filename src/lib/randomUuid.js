/**
 * Random version 4 UUID for identifiers the app creates (Presets, Themes, drafts, operations).
 *
 * Browsers expose `crypto.randomUUID` only in secure contexts. A page served over plain http from
 * a LAN address, such as the Remote Display page on an iPad, is not one, while
 * `crypto.getRandomValues` stays available everywhere. Use this instead of calling
 * `crypto.randomUUID` directly; ESLint rejects direct calls under `src/`.
 *
 * @returns {string}
 */
export function randomUuid() {
  const source = globalThis.crypto;
  if (typeof source?.randomUUID === "function") return source.randomUUID();
  if (typeof source?.getRandomValues !== "function") {
    throw new Error("No cryptographic random source is available.");
  }
  const bytes = source.getRandomValues(new Uint8Array(16));
  // RFC 9562: version 4 in the high nibble of byte 6, variant 10xx in byte 8.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
