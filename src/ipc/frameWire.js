/**
 * Decoder for the binary frame envelope (`https://github.com/SounDoer/PLVS/blob/39a710db60eca7d478627d9e24806a45b10c0ba6/docs/history/notes/perf/protocol.md` §3).
 *
 * One channel message carries the whole frame:
 *
 *   [ u32 LE jsonLen ][ JSON envelope, UTF-8 ][ padding ][ section 0 ][ section 1 ] ...
 *
 * The envelope is the same payload shape the frontend already consumes, except that each band row
 * has been replaced by a descriptor -- `{ "$bin": 0, "dtype": "f32", "len": 958 }` -- naming a
 * section in the tail. Decoding swaps every descriptor back for a typed array view over the
 * received buffer, so everything downstream still sees an indexable, `.length`-bearing row.
 *
 * Sections carry no offset table: they sit in `$bin` order, each starting at the next offset its
 * element size divides. The descriptor is self-describing on every frame by design -- frames are
 * dropped when the webview falls behind, so a format announced once would take the session with it.
 *
 * Version 2: a `$bin` may appear more than once, always with the same dtype and length. Each
 * appearance becomes its own view over that one section's bytes. A live visual history tick uses
 * this for Spectrum and Stereo Map rows that are bit-for-bit the frame's live rows. Nothing
 * downstream writes into a decoded row; shared bytes rely on that.
 */

/** Bumped only if the layout above changes. Present so a mismatch fails loudly, not subtly. */
export const FRAME_WIRE_VERSION = 2;

const SECTION_TYPES = {
  u8: { view: Uint8Array, bytesPerElement: 1 },
  f32: { view: Float32Array, bytesPerElement: 4 },
  f64: { view: Float64Array, bytesPerElement: 8 },
  i16: { view: Int16Array, bytesPerElement: 2 },
};

/** The section area starts here so every element size below divides its offset. */
const SECTION_AREA_ALIGNMENT = 8;

/**
 * @param {number} offset
 * @param {number} alignment
 */
function alignUp(offset, alignment) {
  const remainder = offset % alignment;
  return remainder === 0 ? offset : offset + (alignment - remainder);
}

function isDescriptor(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && "$bin" in value;
}

/**
 * Walk the envelope, collecting every `$bin` descriptor together with where it sits, so the caller
 * can overwrite it once the section offsets are known. Descriptors never nest inside one another.
 */
function collectDescriptors(node, found) {
  if (node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (let index = 0; index < node.length; index += 1) {
      const child = node[index];
      if (isDescriptor(child)) found.push({ parent: node, key: index, descriptor: child });
      else collectDescriptors(child, found);
    }
    return;
  }
  for (const key of Object.keys(node)) {
    const child = node[key];
    if (isDescriptor(child)) found.push({ parent: node, key, descriptor: child });
    else collectDescriptors(child, found);
  }
}

/**
 * @param {ArrayBuffer} buffer one channel message
 * @template {object} [T=import("./types.js").AudioFramePayload<Float32Array>]
 * @returns {T} the frame, with every band row as a typed array view over `buffer`
 */
export function decodeFrameWire(buffer) {
  if (!(buffer instanceof ArrayBuffer)) {
    throw new TypeError("frame wire: expected an ArrayBuffer");
  }
  if (buffer.byteLength < 4) {
    throw new Error("frame wire: message is too short to hold a length prefix");
  }

  const jsonLength = new DataView(buffer).getUint32(0, true);
  if (4 + jsonLength > buffer.byteLength) {
    throw new Error(
      `frame wire: envelope claims ${jsonLength} bytes but only ${buffer.byteLength - 4} remain`
    );
  }

  const frame = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, jsonLength)));
  if (frame.wireVersion !== FRAME_WIRE_VERSION) {
    throw new Error(
      `frame wire: version ${frame.wireVersion} is not the ${FRAME_WIRE_VERSION} this build decodes`
    );
  }

  const found = [];
  collectDescriptors(frame, found);
  found.sort((left, right) => left.descriptor.$bin - right.descriptor.$bin);

  let offset = alignUp(4 + jsonLength, SECTION_AREA_ALIGNMENT);
  let section = null;
  for (let index = 0; index < found.length; index += 1) {
    const { parent, key, descriptor } = found[index];
    if (section && descriptor.$bin === section.bin) {
      if (descriptor.dtype !== section.dtype || descriptor.len !== section.len) {
        throw new Error(`frame wire: section ${section.bin} is described two different ways`);
      }
    } else {
      const bin = section ? section.bin + 1 : 0;
      if (descriptor.$bin !== bin) {
        throw new Error(`frame wire: section ${bin} is missing, found $bin ${descriptor.$bin}`);
      }
      const type = SECTION_TYPES[descriptor.dtype];
      if (!type) throw new Error(`frame wire: unknown dtype ${descriptor.dtype}`);

      offset = alignUp(offset, type.bytesPerElement);
      const byteLength = descriptor.len * type.bytesPerElement;
      if (offset + byteLength > buffer.byteLength) {
        throw new Error(`frame wire: section ${bin} runs past the end of the message`);
      }
      section = { bin, dtype: descriptor.dtype, len: descriptor.len, type, offset };
      offset += byteLength;
    }
    parent[key] = new section.type.view(buffer, section.offset, section.len);
  }

  return frame;
}

/**
 * Frames arrive as one binary message: a JSON envelope with Spectrum's band rows moved into typed
 * sections behind it (`src-tauri/src/ipc/frame_encode.rs`). Tauri hands a `Raw` body to the channel
 * as an ArrayBuffer, so what reaches `onFrame` is the same frame shape as before, with those rows
 * as typed array views.
 */
export function frameFromChannelMessage(message) {
  const body =
    message && typeof message === "object" && "message" in message ? message.message : message;
  if (body instanceof ArrayBuffer) return decodeFrameWire(body);
  return body && typeof body === "object" ? body : null;
}
