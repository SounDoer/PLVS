import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkDesktopTray, stageDesktopDev } from "./stage-desktop-dev.mjs";

it("stages both tray themes and refuses a missing or swapped image before a Windows run", () => {
  const root = mkdtempSync(join(tmpdir(), "plvs-dev-stage-"));
  try {
    const source = join(root, "release");
    const bin = join(root, "bin");
    const exe = join(bin, "plvs.exe");
    const resources = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).bundle
      .resources;
    for (const file of [
      "plvs.exe",
      "plvs-cli.exe",
      "ffmpeg.exe",
      "ffprobe.exe",
      ...Object.values(resources),
    ]) {
      const path = join(source, file);
      if (file.endsWith("/")) mkdirSync(path, { recursive: true });
      else {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(
          path,
          file.startsWith("icons/") ? readFileSync(join("src-tauri", file)) : file
        );
      }
    }
    stageDesktopDev(bin, source);
    checkDesktopTray(exe);
    expect(readFileSync(join(bin, "plvs-cli.exe"), "utf8")).toBe("plvs-cli.exe");
    expect(() => stageDesktopDev(bin, source)).toThrow(/EEXIST/);
    const light = join(bin, "icons/tray-light.png");
    writeFileSync(light, readFileSync(join(bin, "icons/tray-dark.png")));
    expect(() => checkDesktopTray(exe)).toThrow(/tray-light.png/);
    rmSync(light);
    expect(() => checkDesktopTray(exe)).toThrow(/tray-light.png/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
