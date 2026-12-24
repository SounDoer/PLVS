/**
 * Single source of truth for PLVS brand mark geometry, platform icon palettes,
 * SVG renderers, and cross-platform ICO / ICNS container encoders.
 *
 * Locked specification (2026-12-24 — C2 Pure Minimalism / Zero FX):
 * - Mark: V2 Swiss Open Aperture P (Weight 10.4, Reach 38.5, Gap 6.0 on 128x128 grid)
 * - Stable & Preview: Calibrated Amber (#e57c0e)
 * - Dev: Instrument Cobalt (#008ad9)
 * - Plates: Pure matte flat Obsidian (#111114) & Warm Porcelain (#f7f4ef), zero baked glow/sheen/shadow
 * - Platform split: Frameless bare P on Windows / Web / Tray / Press Kit / Hardware;
 *   Apple HIG 824/1024 continuous squircle on macOS / Linux; full-bleed opaque square on iOS.
 */

export const BRAND_ICON_SPEC = Object.freeze({
  version: "2.0.0",
  markVariant: "v2-open-aperture",
  finishStyle: "pure-matte-flat",
  canvasSize: 128,
  mark: Object.freeze({
    yTop: 31,
    yBot: 97,
    bowlHeight: 37.5,
    opticalWeight: 10.4,
    horizontalStrokeRatio: 0.93,
    verticalNoseRatio: 0.97,
    loopReach: 38.5,
    apertureGap: 6.0,
    curvatureTension: 0.62,
    opticalCenterOffsetX: 1.5,
  }),
  bareViewBox: "24 24 80 80",
  plates: Object.freeze({
    dark: Object.freeze({
      bg: "#111114",
      border: "rgba(255, 255, 255, 0.08)",
    }),
    light: Object.freeze({
      bg: "#f7f4ef",
      border: "rgba(20, 18, 16, 0.08)",
    }),
  }),
  palettes: Object.freeze({
    stable: Object.freeze({
      solidHex: "#e57c0e",
    }),
    dev: Object.freeze({
      solidHex: "#008ad9",
    }),
  }),
});

// True Apple HIG macOS Icon Grid continuous squircle (824/1024 = 80.5% plate: 12.5..115.5 on 128x128)
function buildAppleSquirclePath(inset) {
  const min = Number(inset.toFixed(2));
  const max = Number((128 - inset).toFixed(2));
  const size = max - min;
  const c = Number((size * 0.292).toFixed(2));
  const h1 = Number((size * 0.152).toFixed(2));
  const h2 = Number((size * 0.082).toFixed(2));
  const m = Number((size * 0.042).toFixed(2));

  const a = Number((min + c).toFixed(2));
  const b = Number((max - c).toFixed(2));
  const p1 = Number((min + h1).toFixed(2));
  const p2 = Number((max - h1).toFixed(2));
  const q1 = Number((min + h2).toFixed(2));
  const q2 = Number((max - h2).toFixed(2));
  const d1 = Number((min + m).toFixed(2));
  const d2 = Number((max - m).toFixed(2));

  return [
    `M ${a} ${min} H ${b}`,
    `C ${p2} ${min}, ${q2} ${min}, ${d2} ${d1}`,
    `C ${max} ${q1}, ${max} ${p1}, ${max} ${a}`,
    `V ${b}`,
    `C ${max} ${p2}, ${max} ${q2}, ${d2} ${d2}`,
    `C ${q2} ${max}, ${p2} ${max}, ${b} ${max}`,
    `H ${a}`,
    `C ${p1} ${max}, ${q1} ${max}, ${d1} ${d2}`,
    `C ${min} ${q2}, ${min} ${p2}, ${min} ${b}`,
    `V ${a}`,
    `C ${min} ${p1}, ${min} ${q1}, ${d1} ${d1}`,
    `C ${q1} ${min}, ${p1} ${min}, ${a} ${min} Z`,
  ].join(" ");
}

export const SQUIRCLE_PATH = buildAppleSquirclePath(12.5);

function round2(n) {
  return Number(n.toFixed(2));
}

export function buildMarkPath(mark = BRAND_ICON_SPEC.mark) {
  const {
    yTop,
    yBot,
    bowlHeight,
    opticalWeight: sw,
    horizontalStrokeRatio,
    verticalNoseRatio,
    loopReach: reach,
    apertureGap: gap,
    curvatureTension: k,
    opticalCenterOffsetX,
  } = mark;

  const yBowlBot = yTop + bowlHeight;
  const yMid = yTop + bowlHeight / 2;
  const bh = round2(sw * horizontalStrokeRatio);
  const bv = round2(sw * verticalNoseRatio);
  const totalW = sw + reach;

  const xL = round2(64 - totalW / 2 + opticalCenterOffsetX);
  const xStemR = round2(xL + sw);
  const xR = round2(xStemR + reach);

  const ryOut = bowlHeight / 2;
  const yInTop = round2(yTop + bh);
  const yInBot = round2(yBowlBot - bh);
  const ryIn = round2((yInBot - yInTop) / 2);
  const rxIn = round2(reach - bv);
  const xInR = round2(xStemR + rxIn);

  const cOutX = round2(xStemR + reach * k);
  const cOutY1 = round2(yMid - ryOut * k);
  const cOutY2 = round2(yMid + ryOut * k);
  const cInX = round2(xStemR + rxIn * k);
  const cInY1 = round2(yMid - ryIn * k);
  const cInY2 = round2(yMid + ryIn * k);

  const xCut = round2(xStemR + gap);
  const cOutBotX = round2(xCut + (xR - xCut) * k);
  const cInBotX = round2(xCut + (xInR - xCut) * k);

  return [
    `M ${xL} ${yBot} V ${yTop} H ${xStemR}`,
    `C ${cOutX} ${yTop}, ${xR} ${cOutY1}, ${xR} ${yMid}`,
    `C ${xR} ${cOutY2}, ${cOutBotX} ${yBowlBot}, ${xCut} ${yBowlBot}`,
    `V ${yInBot}`,
    `C ${cInBotX} ${yInBot}, ${xInR} ${cInY2}, ${xInR} ${yMid}`,
    `C ${xInR} ${cInY1}, ${cInX} ${yInTop}, ${xStemR} ${yInTop}`,
    `V ${yBot} Z`,
  ].join(" ");
}

export const CANONICAL_MARK_PATH = buildMarkPath();

/**
 * Renders the frameless bare P mark SVG (single solid fill, Press Kit & Website compatible).
 */
export function renderBareMarkSvg({ identity = "stable", mode = "color", size = 1024 } = {}) {
  const palette = BRAND_ICON_SPEC.palettes[identity];
  if (!palette) throw new Error(`Unknown icon identity: ${identity}`);

  const fill = mode === "white" ? "#ffffff" : mode === "black" ? "#000000" : palette.solidHex;

  return [
    `<svg width="${size}" height="${size}" viewBox="${BRAND_ICON_SPEC.bareViewBox}" xmlns="http://www.w3.org/2000/svg">`,
    `  <path fill="${fill}" d="${CANONICAL_MARK_PATH}"/>`,
    `</svg>`,
    "",
  ].join("\n");
}

/**
 * Renders a pure matte flat plated PLVS App Icon SVG (macOS Squircle, iOS opaque Full-Bleed, or Android Round).
 */
export function renderPlatedIconSvg({
  identity = "stable",
  appearance = "dark",
  shape = "squircle",
  size = 1024,
} = {}) {
  const palette = BRAND_ICON_SPEC.palettes[identity];
  if (!palette) throw new Error(`Unknown icon identity: ${identity}`);
  const plate = appearance === "light" ? BRAND_ICON_SPEC.plates.light : BRAND_ICON_SPEC.plates.dark;

  let baseShape = "";
  let borderMarkup = "";
  let markTransform = "";

  if (shape === "fullbleed") {
    baseShape = `<rect x="0" y="0" width="128" height="128" fill="${plate.bg}"/>`;
    // Scale slightly up on full-bleed iOS canvas so visual ratio matches the 824/1024 macOS squircle plate
    markTransform = ` transform="translate(64 64) scale(1.12) translate(-64 -64)"`;
  } else if (shape === "round") {
    baseShape = `<circle cx="64" cy="64" r="56" fill="${plate.bg}"/>`;
    borderMarkup = `  <circle cx="64" cy="64" r="55.55" fill="none" stroke="${plate.border}" stroke-width="0.9"/>`;
  } else {
    baseShape = `<path d="${SQUIRCLE_PATH}" fill="${plate.bg}"/>`;
    borderMarkup = `  <path d="${SQUIRCLE_PATH}" fill="none" stroke="${plate.border}" stroke-width="0.9"/>`;
  }

  return [
    `<svg width="${size}" height="${size}" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg">`,
    `  ${baseShape}`,
    `  <path fill="${palette.solidHex}"${markTransform} d="${CANONICAL_MARK_PATH}"/>`,
    borderMarkup,
    `</svg>`,
    "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Renders the Android adaptive icon foreground layer (safe inside the 66% center mask).
 */
export function renderAndroidForegroundSvg({ identity = "stable", size = 432 } = {}) {
  const palette = BRAND_ICON_SPEC.palettes[identity];
  if (!palette) throw new Error(`Unknown icon identity: ${identity}`);

  return [
    `<svg width="${size}" height="${size}" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg">`,
    `  <path fill="${palette.solidHex}" transform="translate(64 64) scale(0.84) translate(-64 -64)" d="${CANONICAL_MARK_PATH}"/>`,
    `</svg>`,
    "",
  ].join("\n");
}

/**
 * Renders the standalone monochrome foreground layer on a 128x128 squircle grid
 * for Apple Icon Composer / macOS 26 Liquid Glass Tinted & Clear appearances.
 */
export function renderLayeredForegroundSvg({ color = "#ffffff", size = 1024 } = {}) {
  return [
    `<svg width="${size}" height="${size}" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg">`,
    `  <path fill="${color}" d="${CANONICAL_MARK_PATH}"/>`,
    `</svg>`,
    "",
  ].join("\n");
}

/**
 * Encodes an array of { width, height, png: Buffer } frames into a Vista+ multi-frame Windows .ico buffer.
 */
export function encodeIco(frames) {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new Error("encodeIco requires at least one PNG frame");
  }

  const headerSize = 6;
  const entrySize = 16;
  const dirSize = headerSize + frames.length * entrySize;
  const totalDataSize = frames.reduce((sum, frame) => sum + frame.png.length, 0);
  const out = Buffer.alloc(dirSize + totalDataSize);

  out.writeUInt16LE(0, 0); // Reserved
  out.writeUInt16LE(1, 2); // Resource type: 1 = ICO
  out.writeUInt16LE(frames.length, 4);

  let dataOffset = dirSize;
  frames.forEach((frame, index) => {
    if (frame.width < 1 || frame.width > 256 || frame.height < 1 || frame.height > 256) {
      throw new Error(`Invalid ICO frame dimensions: ${frame.width}x${frame.height}`);
    }
    const pos = headerSize + index * entrySize;
    out.writeUInt8(frame.width === 256 ? 0 : frame.width, pos);
    out.writeUInt8(frame.height === 256 ? 0 : frame.height, pos + 1);
    out.writeUInt8(0, pos + 2);
    out.writeUInt8(0, pos + 3);
    out.writeUInt16LE(1, pos + 4);
    out.writeUInt16LE(32, pos + 6);
    out.writeUInt32LE(frame.png.length, pos + 8);
    out.writeUInt32LE(dataOffset, pos + 12);

    frame.png.copy(out, dataOffset);
    dataOffset += frame.png.length;
  });

  return out;
}

export function inspectIco(buffer) {
  if (buffer.length < 6) throw new Error("ICO buffer too short");
  const reserved = buffer.readUInt16LE(0);
  const type = buffer.readUInt16LE(2);
  const count = buffer.readUInt16LE(4);
  if (reserved !== 0 || type !== 1) {
    throw new Error(`Invalid ICO header (reserved=${reserved}, type=${type})`);
  }

  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const pos = 6 + i * 16;
    const rawW = buffer.readUInt8(pos);
    const rawH = buffer.readUInt8(pos + 1);
    const size = buffer.readUInt32LE(pos + 8);
    const offset = buffer.readUInt32LE(pos + 12);
    entries.push({
      width: rawW === 0 ? 256 : rawW,
      height: rawH === 0 ? 256 : rawH,
      size,
      offset,
    });
  }
  return { count, entries };
}

/**
 * Encodes an array of { type: 4-char OSType, png: Buffer } chunks into a macOS .icns buffer.
 */
export function encodeIcns(chunks) {
  if (!Array.isArray(chunks) || chunks.length === 0) {
    throw new Error("encodeIcns requires at least one PNG chunk");
  }

  const totalLength = 8 + chunks.reduce((sum, chunk) => sum + 8 + chunk.png.length, 0);
  const out = Buffer.alloc(totalLength);

  out.write("icns", 0, 4, "ascii");
  out.writeUInt32BE(totalLength, 4);

  let offset = 8;
  for (const chunk of chunks) {
    if (typeof chunk.type !== "string" || chunk.type.length !== 4) {
      throw new Error(`Invalid ICNS OSType: ${chunk.type}`);
    }
    const chunkLen = 8 + chunk.png.length;
    out.write(chunk.type, offset, 4, "ascii");
    out.writeUInt32BE(chunkLen, offset + 4);
    chunk.png.copy(out, offset + 8);
    offset += chunkLen;
  }

  return out;
}

export function inspectIcns(buffer) {
  if (buffer.length < 8) throw new Error("ICNS buffer too short");
  const magic = buffer.toString("ascii", 0, 4);
  const totalLength = buffer.readUInt32BE(4);
  if (magic !== "icns" || totalLength !== buffer.length) {
    throw new Error(`Invalid ICNS header (magic=${magic}, length=${totalLength}/${buffer.length})`);
  }

  const chunks = [];
  let offset = 8;
  while (offset < totalLength) {
    const type = buffer.toString("ascii", offset, offset + 4);
    const length = buffer.readUInt32BE(offset + 4);
    chunks.push({ type, length, dataLength: length - 8 });
    offset += length;
  }

  return { magic, totalLength, chunks };
}
