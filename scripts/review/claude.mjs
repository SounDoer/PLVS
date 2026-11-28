import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";

const result = spawnSync(
  process.env.PLVS_CLAUDE_BIN || "claude",
  [
    "--print",
    "--output-format",
    "json",
    "--json-schema",
    readFileSync("result.schema.json", "utf8"),
    "--no-session-persistence",
    "--restricted",
    "--strict-mcp-config",
    "--tools",
    "Read,Glob,Grep",
  ],
  {
    input: readFileSync(0, "utf8"),
    encoding: "utf8",
    timeout: 285_000,
    killSignal: "SIGKILL",
  }
);

if (result.stderr) process.stderr.write(result.stderr);
try {
  if (result.error) throw result.error;
  const response = JSON.parse(result.stdout);
  if (result.status !== 0 || response.is_error || !response.structured_output) {
    throw new Error(
      response.result || response.errors?.join("\n") || "No structured review returned"
    );
  }
  console.log(JSON.stringify(response.structured_output));
} catch (error) {
  console.error(`Claude review failed: ${error.message}`);
  process.exitCode = 1;
}
