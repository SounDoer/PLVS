import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  BRAND_ICON_SPEC,
  CANONICAL_MARK_PATH,
  encodeIcns,
  encodeIco,
  inspectIcns,
  inspectIco,
  renderBareMarkSvg,
  renderPlatedIconSvg,
} from "./brand-icon-spec.mjs";
import { generateBrandIcons } from "./generate-brand-icons.mjs";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("PLVS brand icon pipeline", () => {
  it("produces a single-fill presskit-compatible app-icon SVG", () => {
    const svg = renderBareMarkSvg({ identity: "stable", mode: "color", solid: true });
    expect(svg).toContain(`viewBox="${BRAND_ICON_SPEC.bareViewBox}"`);
    expect(svg).toContain(`fill="${BRAND_ICON_SPEC.palettes.stable.solidHex}"`);
    expect(svg).toContain(CANONICAL_MARK_PATH);
    expect(svg).not.toContain("url(#");
  });

  it("matches the macOS icon grid's plate size and corner rounding on every corner", async () => {
    const { data, info } = await sharp(Buffer.from(renderPlatedIconSvg({ size: 1024 })))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(1024);
    const opaque = (x, y) => data[(y * info.width + x) * info.channels + 3] > 200;
    const firstOpaque = (at) => {
      let i = 0;
      while (i < 512 && !opaque(...at(i))) i += 1;
      return i;
    };

    const edges = [
      firstOpaque((i) => [i, 512]),
      firstOpaque((i) => [1023 - i, 512]),
      firstOpaque((i) => [512, i]),
      firstOpaque((i) => [512, 1023 - i]),
    ];
    expect(edges).toEqual([100, 100, 100, 100]);

    // A 185.4 px radius cuts about 54 px per axis off the plate's diagonal; a boxier plate
    // looks out of place beside other Dock and app switcher icons.
    const corners = [
      firstOpaque((i) => [i, i]),
      firstOpaque((i) => [1023 - i, i]),
      firstOpaque((i) => [i, 1023 - i]),
      firstOpaque((i) => [1023 - i, 1023 - i]),
    ].map((i) => i - 100);
    for (const cut of corners) {
      expect(cut).toBeGreaterThanOrEqual(52);
      expect(cut).toBeLessThanOrEqual(57);
    }
  });

  it("encodes valid multi-frame ICO and macOS ICNS containers", async () => {
    const png16 = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 4,
        background: { r: 229, g: 124, b: 14, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    const png256 = await sharp({
      create: {
        width: 256,
        height: 256,
        channels: 4,
        background: { r: 229, g: 124, b: 14, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const ico = encodeIco([
      { width: 16, height: 16, png: png16 },
      { width: 256, height: 256, png: png256 },
    ]);
    const parsedIco = inspectIco(ico);
    expect(parsedIco.count).toBe(2);
    expect(parsedIco.entries.map((e) => e.width)).toEqual([16, 256]);
    expect(ico.subarray(parsedIco.entries[0].offset, parsedIco.entries[0].offset + 8)).toEqual(
      PNG_MAGIC
    );

    const icns = encodeIcns([
      { type: "icp4", png: png16 },
      { type: "ic08", png: png256 },
    ]);
    const parsedIcns = inspectIcns(icns);
    expect(parsedIcns.magic).toBe("icns");
    expect(parsedIcns.chunks.map((c) => c.type)).toEqual(["icp4", "ic08"]);
  });

  it("generates complete stable, dev, tray, mobile, and exported dual-state assets", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "plvs-icons-"));
    const exportDir = join(tempRoot, "artifacts", "brand-icons");
    try {
      const result = await generateBrandIcons({ rootDir: tempRoot, exportDir });
      expect(result.writtenCount).toBeGreaterThan(50);

      // Verify Windows frameless ICO frames (stable and dev differ)
      const stableIcoBuf = readFileSync(join(tempRoot, "src-tauri/icons/icon.ico"));
      const devIcoBuf = readFileSync(join(tempRoot, "src-tauri/icons/dev/icon.ico"));
      expect(inspectIco(stableIcoBuf).entries.map((e) => e.width)).toEqual([
        16, 24, 32, 48, 64, 128, 256,
      ]);
      expect(inspectIco(devIcoBuf).entries.map((e) => e.width)).toEqual([
        16, 24, 32, 48, 64, 128, 256,
      ]);
      expect(stableIcoBuf.equals(devIcoBuf)).toBe(false);

      // Verify macOS Obsidian-plated ICNS chunks (stable and dev differ)
      const stableIcnsBuf = readFileSync(join(tempRoot, "src-tauri/icons/icon.icns"));
      const devIcnsBuf = readFileSync(join(tempRoot, "src-tauri/icons/dev/icon.icns"));
      expect(inspectIcns(stableIcnsBuf).chunks.map((c) => c.type)).toEqual([
        "icp4",
        "ic11",
        "icp5",
        "ic12",
        "icp6",
        "ic07",
        "ic13",
        "ic08",
        "ic14",
        "ic09",
        "ic10",
      ]);
      expect(stableIcnsBuf.equals(devIcnsBuf)).toBe(false);

      // Verify the layered macOS 26 documents, and that each identity's bundle uses its own
      const layered = [
        ["src-tauri/icons/icon.icon", "stable", "src-tauri/tauri.conf.json"],
        ["src-tauri/icons/dev/icon.icon", "dev", "src-tauri/tauri.dev.conf.json"],
      ];
      for (const [dir, identity, configPath] of layered) {
        const { groups } = JSON.parse(readFileSync(join(tempRoot, dir, "icon.json"), "utf8"));
        const mark = readFileSync(join(tempRoot, dir, "Assets", groups[0].layers[0]["image-name"]));
        expect(mark.toString()).toContain(BRAND_ICON_SPEC.palettes[identity].solidHex);
        const { icon } = JSON.parse(readFileSync(configPath, "utf8")).bundle;
        expect(icon).toContain(dir.replace("src-tauri/", ""));
        expect(icon).toContain(dir.replace("src-tauri/", "").replace(/\.icon$/, ".icns"));
        for (const file of ["icon.json", "Assets/mark.svg"]) {
          expect(readFileSync(join(dir, file), "utf8")).toBe(
            readFileSync(join(tempRoot, dir, file), "utf8")
          );
        }
      }

      // Verify distinct dark/light 32x32 tray PNGs
      const trayDark = readFileSync(join(tempRoot, "src-tauri/icons/tray-dark.png"));
      const trayLight = readFileSync(join(tempRoot, "src-tauri/icons/tray-light.png"));
      expect(trayDark.equals(trayLight)).toBe(false);
      expect((await sharp(trayDark).metadata()).width).toBe(32);
      expect((await sharp(trayLight).metadata()).width).toBe(32);

      // Verify the macOS menu bar template: 22pt at 2x, mark 16pt tall with sharp edges
      const trayMac = sharp(join(tempRoot, "src-tauri/icons/tray.png")).ensureAlpha();
      const { data, info } = await trayMac.raw().toBuffer({ resolveWithObject: true });
      expect([info.width, info.height]).toEqual([44, 44]);
      const alpha = (x, y) => data[(y * info.width + x) * info.channels + 3];
      expect([alpha(9, 30), alpha(10, 30), alpha(13, 30)]).toEqual([0, 255, 255]);
      expect([alpha(12, 5), alpha(12, 6), alpha(12, 37), alpha(12, 38)]).toEqual([0, 255, 255, 0]);

      // Verify iOS 1024px icon is full-bleed opaque (corner alpha = 255)
      const iosCorner = await sharp(join(tempRoot, "src-tauri/icons/ios/AppIcon-512@2x.png"))
        .extract({ left: 0, top: 0, width: 1, height: 1 })
        .raw()
        .toBuffer();
      expect(iosCorner[3]).toBe(255);

      // Verify exported Light vs Dark 1024px plates differ
      const lightExport = readFileSync(join(exportDir, "macos-light-1024.png"));
      const darkExport = readFileSync(join(exportDir, "macos-dark-1024.png"));
      expect(lightExport.equals(darkExport)).toBe(false);
      expect((await sharp(lightExport).metadata()).width).toBe(1024);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
