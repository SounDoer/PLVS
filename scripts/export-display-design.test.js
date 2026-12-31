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

it("exports Remote's default control metrics and both pre-connection appearances separately", () => {
  const design = JSON.parse(
    execFileSync(process.execPath, ["scripts/export-display-design.mjs", "--remote"], {
      encoding: "utf8",
    })
  );
  expect(design).toMatchObject({
    schema: 1,
    fontM: 14,
    icon: 14,
    surfaceRadius: 8,
    spacing: [0, 4, 8, 12],
    dark: {
      background: "#070707",
      readySurface: "#363636",
      text: "#f2f2f2",
      accentText: "#f2f2f2",
    },
    light: {
      background: "#e7e7e7",
      panel: "#fdf9f6",
      readySurface: "#e3e0dd",
      accentText: "#282828",
      accent: "#d97700",
    },
  });
  expect(design).not.toHaveProperty("profiles");
});
