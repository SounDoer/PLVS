import { ESLint } from "eslint";
import { expect, it } from "vitest";

const eslint = new ESLint();
async function violations(path, code) {
  const [result] = await eslint.lintText(code, { filePath: "src/" + path });
  expect(result.fatalErrorCount).toBe(0);
  return result.messages
    .filter(({ ruleId }) => ruleId === "plvs-ui/desktop-controls")
    .map(({ messageId }) => messageId);
}

it.each(["components", "dock", "workspace", "tray", "onboarding"])(
  "guards desktop controls in %s",
  async (folder) => {
    const source = `
    import * as Popover from "@radix-ui/react-popover";
    export const view = <><span title="help" /><select /><input type={"checkbox"} />
      <input type="range" /><button className="peer-disabled:cursor-not-allowed" /></>;
  `;
    expect(await violations(folder + "/Probe.jsx", source)).toEqual([
      "overlay",
      "title",
      "select",
      "checkbox",
      "range",
      "cursor",
    ]);
  }
);

it("allows component titles, SVG descriptions, shared controls and drag feedback", async () => {
  expect(
    await violations(
      "dock/Probe.jsx",
      `
    export const view = <><Header title="Sources" /><svg><title>Channels</title></svg>
      <Checkbox /><RangeInput /><Select /><div className="cursor-no-drop" /></>;
  `
    )
  ).toEqual([]);
});

it("checks the disabled class branch without restricting enabled drag feedback", async () => {
  expect(
    await violations(
      "components/Probe.jsx",
      'export const classes = disabled => disabled ? "opacity-50 cursor-not-allowed" : "cursor-no-drop";'
    )
  ).toEqual(["cursor"]);
});
