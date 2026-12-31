// Optional maintainer commands for trusted sibling checkouts. No app build uses this entry point.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import process from "node:process";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const remote = args.includes("--remote");
const target = remote
  ? "PLVS-Remote/App/generate-connection-assets.py"
  : "PLVS-Hardware/tools/display_design.py";
const tool = fileURLToPath(new URL(`../../${target}`, import.meta.url));
if (!existsSync(tool)) throw new Error(`Expected a trusted sibling checkout with ${target}`);
const python = process.platform === "win32" ? "python" : "python3";
const result = spawnSync(
  python,
  [tool, "--desktop", desktop, ...args.filter((arg) => arg !== "--remote")],
  {
    stdio: "inherit",
  }
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
