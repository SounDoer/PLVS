import process from "node:process";
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("exports the two Guition displays' dashboard sizes and boot colors without a WebView", () => {
  const design = JSON.parse(
    execFileSync(process.execPath, ["scripts/export-display-design.mjs"], { encoding: "utf8" })
  );
  expect(design.profiles.default).toEqual({
    sizes: [11, 11, 14, 14, 14, 18, 26],
    icon: 14,
    chartStart: 32,
    bar: 34,
    summary: 56,
  });
  expect(design.profiles["extra-large"].sizes).toEqual([15, 15, 18, 18, 18, 24, 32]);
  expect(design.roles).toMatchObject({
    mutedText: "var(--muted-foreground)",
    headerLivePressed: "var(--ui-live-hover)",
    liveBorder: "var(--ui-live-border)",
  });
  expect(design.boot).toMatchObject({
    panel: "#1c1c1c",
    annotation: "#c7c7c7",
    accent: "#d97700",
  });
});
