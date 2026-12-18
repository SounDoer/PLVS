import { readFileSync, readdirSync } from "node:fs";
import { parse } from "yaml";
import { expect, it } from "vitest";

it("sets up the pinned npm before each workflow job uses it", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  expect(manifest.packageManager).toMatch(/^npm@\d+\.\d+\.\d+$/);
  for (const file of readdirSync(".github/workflows").filter((name) => /\.ya?ml$/.test(name))) {
    const workflow = parse(readFileSync(`.github/workflows/${file}`, "utf8"));
    for (const [job, { steps = [] }] of Object.entries(workflow.jobs)) {
      const firstUse = steps.findIndex(({ run }) => /\b(?:npm|npx)\s/.test(run));
      if (firstUse < 0) continue;
      const setup = steps.findIndex(({ run }) => run?.includes("bash scripts/setup-ci-npm.sh"));
      const node = steps.findIndex(({ uses }) => uses?.startsWith("actions/setup-node@"));
      expect(node >= 0 && node < setup && setup < firstUse, `${file}: ${job}`).toBe(true);
    }
  }
});
