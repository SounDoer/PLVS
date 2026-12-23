import { resolve } from "node:path";
import process from "node:process";
import { measureOfficial } from "./metering/official.mjs";

function details(row) {
  const values = Object.fromEntries(row.checks.map((check) => [check.metric, check.observed]));
  if (row.source === "adm")
    return `channels=${values.channelCount}, with peaks=${values.audible}; layout=${values.loudnessLayout}`;
  if (row.source === "lfe")
    return `active=${values.active}; integratedLufs=${values.integratedLufs}, truePeakMaxDbtp=${values.truePeakMaxDbtp}`;
  return row.checks
    .map(({ metric, observed, min, max }) =>
      min === undefined
        ? `${metric}=${observed}`
        : `${metric}=${observed}, expected [${min}, ${max}]`
    )
    .join("; ");
}

try {
  if (process.argv.length !== 3)
    throw new Error("Usage: npm run verify:official-audio -- <test-media-directory>");
  const rows = await measureOfficial(resolve(process.argv[2]), { quick: true });
  for (const row of rows) console.log(`${row.status.toUpperCase()} ${row.name} (${details(row)})`);
  console.log("EBU test sequences © EBU.");
  const failures = rows.filter((row) => row.status !== "pass").length;
  if (failures) throw new Error(`${failures} official audio cases failed.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
