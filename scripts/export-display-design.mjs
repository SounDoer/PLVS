// A read-only export. The firmware checkout and its toolchains are optional.
import { INTERFACE_SIZE_OPTIONS } from "../src/settings/defaults.js";
import { UI_PREFERENCES } from "../src/preferences/data.js";
import { interfaceScale } from "../src/preferences/interfaceScale.js";
import { deviceInterfaceSize } from "../src/hardwareDisplay/layout/interfaceSize.js";
import { dashboardRows } from "../src/hardwareDisplay/protocol/dashboard.js";
import {
  DASHBOARD_ROLE_TOKENS,
  THEME_ROLE_COLORS,
} from "../src/hardwareDisplay/protocol/themeColor.js";
import { BUILTIN_THEMES_V2 } from "../src/theme/builtinThemesV2.js";
import { compileTheme } from "../src/theme/compileTheme.js";

const profiles = Object.fromEntries(
  INTERFACE_SIZE_OPTIONS.map(({ id }) => {
    const { icon, chartStart } = interfaceScale(id);
    const sizes = deviceInterfaceSize(id, { sharedTypography: true, dashboard: true });
    const [, bar, summary] = dashboardRows(id, true, { summary: true });
    return [id, { sizes, icon, chartStart, bar, summary }];
  })
);

const roles = {
  ...THEME_ROLE_COLORS,
  ...Object.fromEntries(
    Object.entries(DASHBOARD_ROLE_TOKENS).map(([name, token]) => [name, `var(${token})`])
  ),
};
// Before Config there is no Workbench. Use the opaque Dark surface underneath
// --ui-surface-panel and the same theme bindings as the connected display.
const dark = compileTheme(BUILTIN_THEMES_V2["plvs-dark"]).css;
const boot = {};
for (const role of [
  "background",
  "panel",
  "text",
  "mutedText",
  "annotation",
  "accent",
  "feedbackWarning",
  "feedbackDanger",
]) {
  const token = /^var\((--[\w-]+)\)$/.exec(roles[role])?.[1];
  const value = dark[token === "--ui-surface-panel" ? "--card" : token];
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`Expected opaque boot color for ${role}`);
  boot[role] = value;
}

const { spaceRem, radii, chart } = UI_PREFERENCES;
if (!/^\d+px$/.test(radii.card)) throw new Error("Expected a pixel card radius");
console.log(
  JSON.stringify(
    {
      schema: 1,
      profiles,
      roles,
      boot,
      chart,
      spacing: spaceRem.map((rem) => rem * 16),
      surfaceRadius: parseInt(radii.card, 10),
    },
    null,
    2
  )
);
