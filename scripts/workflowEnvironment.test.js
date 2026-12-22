import { readFileSync, readdirSync } from "node:fs";
import { parse } from "yaml";
import { expect, it } from "vitest";

const workflows = readdirSync(".github/workflows")
  .filter((name) => /\.ya?ml$/.test(name))
  .map((file) => ({
    file,
    jobs: parse(readFileSync(".github/workflows/" + file, "utf8")).jobs,
  }));

// Resolve only the matrix keys used by runs-on, including labels from include rows.
function runnerSelections(job) {
  const runner = JSON.stringify(job["runs-on"] ?? "");
  const matrix = job.strategy?.matrix ?? {};
  const values = [runner];
  for (const [, dot, bracket] of runner.matchAll(/\bmatrix(?:\.([\w-]+)|\['([^']+)'\])/g)) {
    const key = dot ?? bracket;
    values.push(matrix[key], ...(matrix.include ?? []).map((row) => row[key]));
  }
  return JSON.stringify(values);
}

it("separates runner labels from unrelated versions in the same matrix", () => {
  const job = {
    "runs-on": "${{ matrix.os }}",
    strategy: {
      matrix: {
        os: ["ubuntu-24.04"],
        node: ["node-latest"],
        include: [{ os: "macos-26", tool: "tool-latest" }],
      },
    },
  };
  expect(runnerSelections(job)).not.toMatch(/-latest\b/);
  job.strategy.matrix.include[0].os = "macos-latest";
  expect(runnerSelections(job)).toContain("macos-latest");
});

it("pins hosted images including matrix selections", () => {
  for (const { file, jobs } of workflows) {
    for (const [name, job] of Object.entries(jobs)) {
      expect(runnerSelections(job), file + " / " + name).not.toMatch(/-latest\b/);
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
