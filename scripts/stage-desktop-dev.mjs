// Copy a Windows dev build into a fresh long-run directory. Keep the
// disposable test profile outside bin and never change a running copy.
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const script = fileURLToPath(import.meta.url);
const native = resolve(dirname(script), "../src-tauri");
const config = (name) => JSON.parse(readFileSync(join(native, name), "utf8")).bundle;

export function checkDesktopTray(exe) {
  for (const theme of ["dark", "light"]) {
    const icon = join("icons", `tray-${theme}.png`);
    const path = join(dirname(exe), icon);
    if (!readFileSync(path).equals(readFileSync(join(native, icon))))
      throw new Error(`Unexpected tray icon in ${path}`);
  }
}

export function stageDesktopDev(destination, source = join(native, "target/release")) {
  const resources = Object.values(config("tauri.conf.json").resources);
  const tools = config("tauri.cli-sidecar.conf.json").externalBin.map(
    (path) => basename(path) + ".exe"
  );
  checkDesktopTray(join(source, "plvs.exe"));
  mkdirSync(destination);
  for (const path of ["plvs.exe", ...tools, ...resources]) {
    // Tauri marks directories with a trailing slash. On Linux cpSync can
    // create that destination as its own parent before checking for collisions.
    const relative = path.replace(/\/$/, "");
    cpSync(join(source, relative), join(destination, relative), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  }
  checkDesktopTray(join(destination, "plvs.exe"));
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const [command, directory] = process.argv.slice(2);
  if (!directory || !["stage", "check"].includes(command))
    throw new Error("Usage: node scripts/stage-desktop-dev.mjs stage|check <bin-directory>");
  if (command === "stage") stageDesktopDev(resolve(directory));
  else checkDesktopTray(join(resolve(directory), "plvs.exe"));
  console.log(`Verified Windows tray resources in ${resolve(directory)}`);
}
