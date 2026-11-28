import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import process from "node:process";

const bundled = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
const codex = process.env.PLVS_CODEX_BIN || (existsSync(bundled) ? bundled : "codex");
const result = spawnSync(
  codex,
  [
    "--ask-for-approval",
    "never",
    "exec",
    "--ignore-user-config",
    "--skip-git-repo-check",
    "--sandbox",
    "read-only",
    "--ephemeral",
    "--color",
    "never",
    "--output-schema",
    "result.schema.json",
    "-",
  ],
  { stdio: "inherit", timeout: 285_000, killSignal: "SIGKILL" }
);

if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
