import { readFileSync, readdirSync } from "node:fs";
import { parse } from "yaml";
import { expect, it } from "vitest";

const workflows = readdirSync(".github/workflows")
  .filter((name) => /\.ya?ml$/.test(name))
  .map((file) => ({
    file,
    jobs: parse(readFileSync(".github/workflows/" + file, "utf8")).jobs,
  }));

it("pins hosted images including matrix selections", () => {
  for (const { file, jobs } of workflows) {
    for (const [name, job] of Object.entries(jobs)) {
      const runner = JSON.stringify(job["runs-on"] ?? "");
      expect(runner, file + " / " + name).not.toMatch(/-latest\b/);
      if (/\bmatrix(?:\.|\[)/.test(runner)) {
        expect(JSON.stringify(job.strategy?.matrix ?? {}), file + " / " + name).not.toMatch(
          /-latest\b/
        );
      }
    }
  }
});

it("sets up the pinned npm before each workflow job uses it", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  expect(manifest.packageManager).toMatch(/^npm@\d+\.\d+\.\d+$/);
  for (const { file, jobs } of workflows) {
    for (const [job, { steps = [] }] of Object.entries(jobs)) {
      const firstUse = steps.findIndex(({ run }) => /\b(?:npm|npx)\s/.test(run));
      if (firstUse < 0) continue;
      const setup = steps.findIndex(({ run }) => run?.includes("bash scripts/setup-ci-npm.sh"));
      const node = steps.findIndex(({ uses }) => uses?.startsWith("actions/setup-node@"));
      expect(node >= 0 && node < setup && setup < firstUse, `${file}: ${job}`).toBe(true);
    }
  }
});
