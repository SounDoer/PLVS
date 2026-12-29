import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { it, expect } from "vitest";
import { auditActions, discoverActions } from "./guiActionInventory.js";
import { exceptions, guiActionOwners } from "./guiActionOwners.js";
import { commandEntryById } from "./commandManifest.js";
import { METHOD_TABLE } from "./handlers/index.js";

it("assigns GUI actions independently of command registration and platform availability", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const observed = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/(?<!\.test)\.jsx?$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const file = relative(root, path).split(sep).join("/");
    if (file.startsWith("generated/")) continue;
    const source = readFileSync(path, "utf8");
    if (!file.endsWith(".jsx") && !/\bmenuItem\b/.test(source)) continue;
    const actions = discoverActions(source);
    if (actions.length) observed[file] = actions;
  }
  expect(
    auditActions(observed, guiActionOwners, exceptions, commandEntryById, METHOD_TABLE)
  ).toEqual([]);
});

it.each([
  ["workspace/PanelHeader.jsx", "<button onClick={launch}>Open</button>"],
  ["components/ConfirmDialog.jsx", "<Button disabled onClick={launch}>Open</Button>"],
  ["dock/accessories/DockHeader.jsx", '<IconButton aria-label="open" onClick={launch}/>'],
  ["tray/TrayWorkbenchPanel.jsx", '<div role="menuitem" onClick={launch}>Open</div>'],
  [
    "components/PresetsPopover.jsx",
    "<Button onClick={e => { e.stopPropagation(); focus(); launch() }}>Open</Button>",
  ],
  ["hooks/useTray.js", 'menuItem("app:open","Open",launch)'],
])("detects a second control, replacement and stale owner in %s", (file, operation) => {
  const read = (a, b = "") => ({
    [file]: discoverActions("const render = () => enabled && [" + a + "," + b + "]"),
  });
  const single = read(operation);
  const [key] = single[file];
  expect(single[file]).toHaveLength(1);
  const check = (observed, route = "window.show", table = METHOD_TABLE) =>
    auditActions(observed, { [file]: [[route, key]] }, {}, commandEntryById, table);
  expect(check(single)).toEqual([]);
  expect(check(read(operation, operation))).toEqual([file + " unclassified " + key]);
  expect(check(read(operation.replace("launch", "erase")))).toEqual([
    expect.stringContaining("stale"),
    expect.stringContaining("unclassified"),
  ]);
  expect(check(single, "window.show", {})).toEqual([expect.stringContaining("missing command")]);
  expect(check(single, "window.show+missing")).toEqual([
    expect.stringContaining("missing command"),
  ]);
  expect(check(single, "@anything")).toEqual([expect.stringContaining("unexplained")]);
});

it("requires a live declaration and a reason for every exception", () => {
  const row = { "Fallback.jsx": [["@crash", "button:Reload"]] };
  const observed = { "Fallback.jsx": ["button:Reload"] };
  const check = (current, reason) =>
    auditActions(current, row, { "@crash": reason }, commandEntryById, METHOD_TABLE);
  expect(check(observed, exceptions["@crash"])).toEqual([]);
  expect(check(observed, " ")).toEqual([expect.stringContaining("unexplained")]);
  expect(check({}, exceptions["@crash"])).toEqual([expect.stringContaining("stale")]);
  expect(auditActions({}, {}, exceptions, commandEntryById, METHOD_TABLE)).toContain(
    "Unused exception @crash"
  );
});
