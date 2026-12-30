// Optional maintainer commands for trusted sibling checkouts. No app build uses this entry point.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import process from "node:process";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const tool = fileURLToPath(new URL("../../PLVS-Hardware/tools/display_design.py", import.meta.url));
if (!existsSync(tool)) {
  throw new Error("Expected a sibling PLVS-Hardware checkout with tools/display_design.py");
}
const python = process.platform === "win32" ? "python" : "python3";
const result = spawnSync(python, [tool, "--desktop", desktop, ...process.argv.slice(2)], {
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
