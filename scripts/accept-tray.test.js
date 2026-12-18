import sharp from "sharp";
import { expect, it } from "vitest";
import { assertTrayPickerCapture } from "./accept-tray.mjs";

async function tray(width, height, opacity = 1) {
  const out = await sharp({
    create: { width, height, channels: 4, background: { r: 20, g: 20, b: 20, alpha: opacity } },
  })
    .png()
    .toBuffer();
  return { target: { kind: "tray" }, artifact: { width, height, out } };
}

it.each([
  [156, 339, 398, 339],
  [195, 425, 498, 425],
  [234, 510, 596, 510],
  [210, 340, 210, 550],
  [210, 340, 480, 339],
])("accepts a Tray picker expanding %i×%i to %i×%i", async (w, h, width, height) => {
  await assertTrayPickerCapture(await tray(w, h), await tray(width, height), 11);
});

it.each([
  [420, 340],
  [421, 341],
  [500, 120],
  [426, 340],
  [420, 346],
])("rejects a missing picker or clipped menu at %i×%i", async (width, height) => {
  await expect(
    assertTrayPickerCapture(await tray(420, 340), await tray(width, height), 11)
  ).rejects.toThrow(/Source picker/);
});

it("rejects a wider stacked crop with only the menu and its shadow", async () => {
  const root = await tray(156, 339);
  const expanded = await tray(236, 345, 0.2);
  expanded.artifact.out = await sharp(expanded.artifact.out)
    .composite([{ input: root.artifact.out, left: 0, top: 0 }])
    .png()
    .toBuffer();
  await expect(assertTrayPickerCapture(root, expanded, 11)).rejects.toThrow(/Source picker/);
});

it("rejects transparent screenshots and screenshots from other targets", async () => {
  const root = await tray(150, 350);
  await expect(assertTrayPickerCapture(root, await tray(500, 350, 0), 11)).rejects.toThrow(
    /Empty Tray/
  );
  const other = await tray(500, 350);
  other.target.kind = "main";
  await expect(assertTrayPickerCapture(root, other, 11)).rejects.toThrow();
});
