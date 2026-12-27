import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import {
  BRAND_ICON_SPEC,
  buildIconComposerDocument,
  encodeIcns,
  encodeIco,
  renderAndroidForegroundSvg,
  renderBareMarkSvg,
  renderLayeredForegroundSvg,
  renderMacTrayMarkSvg,
  renderPlatedIconSvg,
} from "./brand-icon-spec.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const defaultRootDir = resolve(__dirname, "..");

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

const ICNS_CHUNKS = [
  { type: "icp4", size: 16 },
  { type: "ic11", size: 32 },
  { type: "icp5", size: 32 },
  { type: "ic12", size: 64 },
  { type: "icp6", size: 64 },
  { type: "ic07", size: 128 },
  { type: "ic13", size: 256 },
  { type: "ic08", size: 256 },
  { type: "ic14", size: 512 },
  { type: "ic09", size: 512 },
  { type: "ic10", size: 1024 },
];

const WINDOWS_STORE_PNGS = [
  { file: "Square30x30Logo.png", size: 30 },
  { file: "Square44x44Logo.png", size: 44 },
  { file: "StoreLogo.png", size: 50 },
  { file: "Square71x71Logo.png", size: 71 },
  { file: "Square89x89Logo.png", size: 89 },
  { file: "Square107x107Logo.png", size: 107 },
  { file: "Square142x142Logo.png", size: 142 },
  { file: "Square150x150Logo.png", size: 150 },
  { file: "Square284x284Logo.png", size: 284 },
  { file: "Square310x310Logo.png", size: 310 },
];

const IOS_PNGS = [
  { file: "AppIcon-20x20@1x.png", size: 20 },
  { file: "AppIcon-20x20@2x-1.png", size: 40 },
  { file: "AppIcon-20x20@2x.png", size: 40 },
  { file: "AppIcon-20x20@3x.png", size: 60 },
  { file: "AppIcon-29x29@1x.png", size: 29 },
  { file: "AppIcon-29x29@2x-1.png", size: 58 },
  { file: "AppIcon-29x29@2x.png", size: 58 },
  { file: "AppIcon-29x29@3x.png", size: 87 },
  { file: "AppIcon-40x40@1x.png", size: 40 },
  { file: "AppIcon-40x40@2x-1.png", size: 80 },
  { file: "AppIcon-40x40@2x.png", size: 80 },
  { file: "AppIcon-40x40@3x.png", size: 120 },
  { file: "AppIcon-60x60@2x.png", size: 120 },
  { file: "AppIcon-60x60@3x.png", size: 180 },
  { file: "AppIcon-76x76@1x.png", size: 76 },
  { file: "AppIcon-76x76@2x.png", size: 152 },
  { file: "AppIcon-83.5x83.5@2x.png", size: 167 },
  { file: "AppIcon-512@2x.png", size: 1024 },
];

const ANDROID_DENSITIES = [
  { dir: "mipmap-mdpi", launcher: 48, foreground: 108 },
  { dir: "mipmap-hdpi", launcher: 49, foreground: 162 },
  { dir: "mipmap-xhdpi", launcher: 96, foreground: 216 },
  { dir: "mipmap-xxhdpi", launcher: 144, foreground: 324 },
  { dir: "mipmap-xxxhdpi", launcher: 192, foreground: 432 },
];

const ANDROID_BACKGROUND_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="ic_launcher_background">#111114</color>
</resources>
`;

function writeFileEnsureDir(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

async function svgToPngBuffer(svg, size, density = 384) {
  return sharp(Buffer.from(svg), { density })
    .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function buildIcnsFromSvg(svg) {
  const uniqueSizes = [...new Set(ICNS_CHUNKS.map((c) => c.size))];
  const cache = new Map();
  await Promise.all(
    uniqueSizes.map(async (size) => {
      cache.set(size, await svgToPngBuffer(svg, size));
    })
  );
  return encodeIcns(ICNS_CHUNKS.map(({ type, size }) => ({ type, png: cache.get(size) })));
}

async function buildIcoFromSvg(svg) {
  const frames = await Promise.all(
    ICO_SIZES.map(async (size) => ({
      width: size,
      height: size,
      png: await svgToPngBuffer(svg, size),
    }))
  );
  return encodeIco(frames);
}

function buildExportProofHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PLVS Brand Icons — Export Verification Sheet</title>
  <style>
    body { margin: 0; font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif; background: #0c0c0f; color: #f2f2f2; padding: 32px; }
    h1 { font-size: 20px; margin: 0 0 6px; }
    p { color: #a1a1aa; font-size: 13px; margin: 0 0 24px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 16px; }
    .card { background: #16161a; border: 1px solid #2a2a30; border-radius: 12px; padding: 16px; display: flex; flex-direction: column; align-items: center; gap: 10px; }
    .card.light { background: #f2efe9; border-color: #d6d2c9; color: #18181b; }
    .card img { width: 112px; height: 112px; object-fit: contain; }
    .card img.sm { width: 32px; height: 32px; image-rendering: auto; }
    .label { font-size: 12px; font-weight: 600; text-align: center; }
    .sub { font-size: 11px; opacity: 0.7; font-family: monospace; text-align: center; }
  </style>
</head>
<body>
  <h1>PLVS Brand Icons — Export Verification (${BRAND_ICON_SPEC.markVariant})</h1>
  <p>Generated from scripts/brand-icon-spec.mjs. Inspect Light/Dark dual-state plates, bare marks, and tray icons.</p>
  <div class="grid">
    <div class="card"><img src="macos-dark-1024.png" alt="macOS Dark" /><div class="label">Stable · macOS Dark</div><div class="sub">Default .icns</div></div>
    <div class="card light"><img src="macos-light-1024.png" alt="macOS Light" /><div class="label">Stable · macOS Light</div><div class="sub">Warm Porcelain</div></div>
    <div class="card"><img src="dev-macos-dark-1024.png" alt="Dev Dark" /><div class="label">Dev · macOS Dark</div><div class="sub">Cobalt P</div></div>
    <div class="card light"><img src="dev-macos-light-1024.png" alt="Dev Light" /><div class="label">Dev · macOS Light</div><div class="sub">Cobalt P</div></div>
    <div class="card"><img src="ios-dark-1024.png" alt="iOS Dark" /><div class="label">iOS Full-Bleed Dark</div><div class="sub">1024x1024 opaque</div></div>
    <div class="card light"><img src="ios-light-1024.png" alt="iOS Light" /><div class="label">iOS Full-Bleed Light</div><div class="sub">1024x1024 opaque</div></div>
    <div class="card"><img src="mark-color.svg" alt="Bare Color" /><div class="label">Bare Mark · Color</div><div class="sub">#e57c0e solid</div></div>
    <div class="card"><img src="mark-white.svg" alt="Bare White" /><div class="label">Bare Mark · White</div><div class="sub">Hardware / Dark</div></div>
    <div class="card light"><img src="mark-black.svg" alt="Bare Black" /><div class="label">Bare Mark · Black</div><div class="sub">Press Kit / Print</div></div>
    <div class="card"><img src="macos-foreground-p.svg" alt="Layered Foreground" /><div class="label">Liquid Glass Layer</div><div class="sub">Tinted / Clear P</div></div>
    <div class="card"><img class="sm" src="tray-dark-32.png" alt="Tray Dark" /><div class="label">Tray Dark (32px)</div><div class="sub">tray-dark.png</div></div>
    <div class="card light"><img class="sm" src="tray-light-32.png" alt="Tray Light" /><div class="label">Tray Light (32px)</div><div class="sub">tray-light.png</div></div>
  </div>
</body>
</html>
`;
}

export async function generateBrandIcons({ rootDir = defaultRootDir, exportDir = null } = {}) {
  const srcTauriDir = join(rootDir, "src-tauri");
  const iconsDir = join(srcTauriDir, "icons");
  const devIconsDir = join(iconsDir, "dev");
  const written = [];

  const write = (filePath, content) => {
    writeFileEnsureDir(filePath, content);
    written.push(filePath);
  };

  // 1. Canonical SVG sources in src-tauri/
  const appIconSvg = renderBareMarkSvg({
    identity: "stable",
    mode: "color",
    size: 1024,
    solid: true,
  });
  const trayDarkSvg = renderBareMarkSvg({ identity: "stable", mode: "white", size: 32 });
  const trayLightSvg = renderBareMarkSvg({ identity: "stable", mode: "black", size: 32 });

  write(join(srcTauriDir, "app-icon.svg"), appIconSvg);
  write(join(srcTauriDir, "tray-icon-dark.svg"), trayDarkSvg);
  write(join(srcTauriDir, "tray-icon-light.svg"), trayLightSvg);

  // 2. Render SVGs for desktop & mobile targets
  const stableMacDarkSvg = renderPlatedIconSvg({
    identity: "stable",
    appearance: "dark",
    shape: "squircle",
  });
  const stableMacLightSvg = renderPlatedIconSvg({
    identity: "stable",
    appearance: "light",
    shape: "squircle",
  });
  const stableWinBareSvg = renderBareMarkSvg({
    identity: "stable",
    mode: "color",
    size: 1024,
    solid: false,
  });
  const stableIosDarkSvg = renderPlatedIconSvg({
    identity: "stable",
    appearance: "dark",
    shape: "fullbleed",
  });
  const stableIosLightSvg = renderPlatedIconSvg({
    identity: "stable",
    appearance: "light",
    shape: "fullbleed",
  });
  const stableAndroidRoundSvg = renderPlatedIconSvg({
    identity: "stable",
    appearance: "dark",
    shape: "round",
  });
  const stableAndroidFgSvg = renderAndroidForegroundSvg({ identity: "stable" });

  const devMacDarkSvg = renderPlatedIconSvg({
    identity: "dev",
    appearance: "dark",
    shape: "squircle",
  });
  const devMacLightSvg = renderPlatedIconSvg({
    identity: "dev",
    appearance: "light",
    shape: "squircle",
  });
  const devWinBareSvg = renderBareMarkSvg({
    identity: "dev",
    mode: "color",
    size: 1024,
    solid: false,
  });

  // 3. Stable & Preview primary desktop icons
  const [stableIcns, stableIco, trayDarkPng, trayLightPng, trayMacPng] = await Promise.all([
    buildIcnsFromSvg(stableMacDarkSvg),
    buildIcoFromSvg(stableWinBareSvg),
    svgToPngBuffer(trayDarkSvg, 32),
    svgToPngBuffer(trayLightSvg, 32),
    // 72 dpi draws the SVG at its own size; resampling would blur the aligned edges.
    svgToPngBuffer(renderMacTrayMarkSvg(), 44, 72),
  ]);

  write(join(iconsDir, "icon.icns"), stableIcns);
  write(join(iconsDir, "icon.ico"), stableIco);
  write(join(iconsDir, "tray-dark.png"), trayDarkPng);
  write(join(iconsDir, "tray-light.png"), trayLightPng);
  write(join(iconsDir, "tray.png"), trayMacPng);

  // Generic desktop PNGs (Linux / fallback -> Obsidian Dark Squircle)
  const desktopPngs = [
    { file: "32x32.png", size: 32 },
    { file: "64x64.png", size: 64 },
    { file: "128x128.png", size: 128 },
    { file: "128x128@2x.png", size: 256 },
    { file: "icon.png", size: 512 },
  ];
  for (const { file, size } of desktopPngs) {
    write(join(iconsDir, file), await svgToPngBuffer(stableMacDarkSvg, size));
  }

  // Windows Store logo PNGs (frameless bare Amber P, consistent with icon.ico)
  for (const { file, size } of WINDOWS_STORE_PNGS) {
    write(join(iconsDir, file), await svgToPngBuffer(stableWinBareSvg, size));
  }

  // iOS full-bleed opaque icons
  const iosDir = join(iconsDir, "ios");
  for (const { file, size } of IOS_PNGS) {
    write(join(iosDir, file), await svgToPngBuffer(stableIosDarkSvg, size));
  }

  // Android launcher & adaptive foreground icons
  const androidDir = join(iconsDir, "android");
  write(join(androidDir, "values", "ic_launcher_background.xml"), ANDROID_BACKGROUND_XML);
  for (const { dir, launcher, foreground } of ANDROID_DENSITIES) {
    write(
      join(androidDir, dir, "ic_launcher.png"),
      await svgToPngBuffer(stableMacDarkSvg, launcher)
    );
    write(
      join(androidDir, dir, "ic_launcher_round.png"),
      await svgToPngBuffer(stableAndroidRoundSvg, launcher)
    );
    write(
      join(androidDir, dir, "ic_launcher_foreground.png"),
      await svgToPngBuffer(stableAndroidFgSvg, foreground)
    );
  }

  // 4. Dev identity icons (Instrument Cobalt P)
  const [devIcns, devIco] = await Promise.all([
    buildIcnsFromSvg(devMacDarkSvg),
    buildIcoFromSvg(devWinBareSvg),
  ]);
  write(join(devIconsDir, "icon.icns"), devIcns);
  write(join(devIconsDir, "icon.ico"), devIco);
  for (const { file, size } of [
    { file: "32x32.png", size: 32 },
    { file: "128x128.png", size: 128 },
    { file: "128x128@2x.png", size: 256 },
  ]) {
    write(join(devIconsDir, file), await svgToPngBuffer(devMacDarkSvg, size));
  }

  // 5. Apple Icon Composer documents: light, dark and tinted appearances on macOS 26
  for (const [identity, dir] of [
    ["stable", iconsDir],
    ["dev", devIconsDir],
  ]) {
    for (const [file, content] of Object.entries(buildIconComposerDocument({ identity }))) {
      write(join(dir, "icon.icon", file), content);
    }
  }

  // 6. Optional gitignored high-res dual-state export (Apple Icon Composer / Website / Hardware / Promo)
  if (exportDir) {
    write(join(exportDir, "mark-color.svg"), appIconSvg);
    write(
      join(exportDir, "mark-black.svg"),
      renderBareMarkSvg({ identity: "stable", mode: "black", size: 1024 })
    );
    write(
      join(exportDir, "mark-white.svg"),
      renderBareMarkSvg({ identity: "stable", mode: "white", size: 1024 })
    );
    write(
      join(exportDir, "dev-mark-color.svg"),
      renderBareMarkSvg({ identity: "dev", mode: "color", size: 1024, solid: true })
    );
    write(join(exportDir, "macos-dark.svg"), stableMacDarkSvg);
    write(join(exportDir, "macos-light.svg"), stableMacLightSvg);
    write(
      join(exportDir, "macos-foreground-p.svg"),
      renderLayeredForegroundSvg({ color: "#ffffff" })
    );
    write(join(exportDir, "macos-dark-1024.png"), await svgToPngBuffer(stableMacDarkSvg, 1024));
    write(join(exportDir, "macos-light-1024.png"), await svgToPngBuffer(stableMacLightSvg, 1024));
    write(join(exportDir, "dev-macos-dark-1024.png"), await svgToPngBuffer(devMacDarkSvg, 1024));
    write(join(exportDir, "dev-macos-light-1024.png"), await svgToPngBuffer(devMacLightSvg, 1024));
    write(join(exportDir, "ios-dark-1024.png"), await svgToPngBuffer(stableIosDarkSvg, 1024));
    write(join(exportDir, "ios-light-1024.png"), await svgToPngBuffer(stableIosLightSvg, 1024));
    write(join(exportDir, "tray-dark-32.png"), trayDarkPng);
    write(join(exportDir, "tray-light-32.png"), trayLightPng);
    write(join(exportDir, "index.html"), buildExportProofHtml());
  }

  return { writtenCount: written.length, written };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const exportDir = args.has("--export") ? join(defaultRootDir, "artifacts", "brand-icons") : null;
  const result = await generateBrandIcons({ rootDir: defaultRootDir, exportDir });
  console.log(`Generated ${result.writtenCount} brand icon assets.`);
  if (exportDir) {
    console.log(`Exported dual-state source kit to ${exportDir}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error("Failed to generate brand icons:", error);
    process.exit(1);
  });
}
