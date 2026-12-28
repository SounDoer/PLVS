import assert from "node:assert/strict";
import process from "node:process";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { confirmWorkbenchQuit } from "./accept-window-workbench.mjs";

async function trayPixels({ target, artifact }) {
  assert.equal(target.kind, "tray");
  const { data, info } = await sharp(artifact.out)
    .ensureAlpha()
    .extractChannel("alpha")
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.equal(info.width, artifact.width);
  assert.equal(info.height, artifact.height);
  // Ignore transparent margins and the translucent shadow between the surfaces.
  const pixels = data.reduce((total, alpha) => total + Number(alpha >= 128), 0);
  assert.ok(pixels > 0, "Empty Tray screenshot");
  return pixels;
}

export async function assertTrayPickerCapture(root, expanded, itemCount) {
  const [menuPixels, expandedPixels] = await Promise.all([trayPixels(root), trayPixels(expanded)]);
  const dx = expanded.artifact.width - root.artifact.width;
  const dy = expanded.artifact.height - root.artifact.height;
  // The picker can sit beside or above/below the menu. Allow outward rounding of both
  // crop edges, but require at least one average menu item's worth of new surface.
  const rounding = 2;
  assert.ok(
    Math.min(dx, dy) >= -rounding &&
      Math.max(dx, dy) > rounding &&
      expandedPixels - menuPixels >= menuPixels / itemCount,
    `Expected the Tray crop to include the Source picker, got ${root.artifact.width}×${root.artifact.height} → ${expanded.artifact.width}×${expanded.artifact.height} (${menuPixels} → ${expandedPixels} visible pixels)`
  );
}

export async function runTrayContract({
  invoke,
  instances,
  until,
  steps,
  firstInstance,
  screenshotPath,
}) {
  const inspect = () => invoke(["tray", "inspect"]);
  const tokens = ({ revision, uiGeneration }) => [
    "--expected-revision",
    String(revision),
    "--expected-ui-generation",
    String(uiGeneration),
  ];
  const action = (name, item, state = inspect(), options) =>
    invoke(["tray", name, ...(item ? ["--item", item] : []), ...tokens(state)], options);
  const initial = await until(
    () => invoke(["tray", "inspect"], { allowUnavailable: true }),
    "the owning Workbench's Tray"
  );
  const supportsPanel = process.platform !== "linux";
  assert.equal(initial.presentation, supportsPanel ? "panel" : "native");
  assert.equal(invoke(["capabilities"]).features.tray.panel, supportsPanel);

  const owner = `workbench:${firstInstance}`;
  const source = initial.items.find(({ key }) => key === `${owner}:source`);
  const profile = initial.items.find(({ key }) => key === `${owner}:loudness-profile`);
  const preset = initial.items.find(({ key }) => key === `${owner}:preset`);
  const automatic = source.items.find(({ text }) => text === "Automatic");
  assert.equal(automatic.checked, true);
  assert.ok(preset);
  assert.equal(initial.items.indexOf(profile), initial.items.indexOf(source) + 1);
  const off = profile.items.find(({ text }) => text === "Off");
  const activeProfile = profile.items.find(({ checked }) => checked);
  assert.equal(initial.visible, supportsPanel ? false : null);

  if (supportsPanel) {
    const screenshot = (state, path) =>
      invoke(["visual", "screenshot", "--target", "tray", ...tokens(state), "--out", path]);
    const root = action("open");
    assert.equal(root.visible, true);
    const rootCapture = screenshot(root, join(dirname(screenshotPath), "tray-root.png"));
    const openedSource = action("open", source.key);
    assert.equal(openedSource.navigation.pickerKey, source.key);
    action("activate", automatic.key, root, { expectedError: "uiGenerationConflict" });
    assert.equal(action("activate", automatic.key).visible, true);
    const group = source.items.find(({ kind }) => kind === "group");
    if (group) assert.deepEqual(action("open", group.key).navigation.groupKeys, [group.key]);
    const expanded = inspect();
    assert.equal(expanded.navigation.pickerKey, source.key);
    await assertTrayPickerCapture(
      rootCapture,
      screenshot(expanded, screenshotPath),
      root.items.length
    );
    assert.equal(action("open", profile.key).navigation.pickerKey, profile.key);
    assert.equal(action("activate", off.key).visible, true);
    await until(
      () =>
        inspect()
          .items.find(({ key }) => key === profile.key)
          .items.find(({ key }) => key === off.key).checked,
      "the active Loudness Profile changes to Off"
    );
    if (activeProfile && activeProfile.key !== off.key) {
      action("activate", activeProfile.key);
      await until(
        () =>
          inspect()
            .items.find(({ key }) => key === profile.key)
            .items.find(({ key }) => key === activeProfile.key).checked,
        "the original Loudness Profile is restored"
      );
    }
    assert.equal(action("open", preset.key).navigation.pickerKey, preset.key);
    assert.equal(action("activate", `${owner}:window`).visible, true);
    assert.equal(invoke(["window", "inspect"]).visible, false);
    assert.equal(action("activate", `${owner}:window`).visible, true);
    assert.equal(invoke(["window", "inspect"]).visible, true);
    assert.equal(action("close").visible, false);
    invoke(["visual", "screenshot", "--target", "tray", "--out", screenshotPath], {
      expectedError: "targetUnavailable",
    });
    action("open");
    assert.equal(action("activate", `${owner}:settings`).visible, false);
    await until(
      () => invoke(["ui", "inspect"]).surfaces.find(({ kind }) => kind === "settings"),
      "Settings opened from the Tray"
    );
    steps.push(
      "open the Tray pickers, switch Loudness Profile, verify screenshot and stale tokens, toggle visibility and open Settings"
    );
  } else {
    action("open", source.key, initial, { expectedError: "controlUnavailable" });
    invoke(["visual", "screenshot", "--target", "tray", "--out", screenshotPath], {
      expectedError: "targetUnavailable",
    });
    steps.push("inspect the Linux host menu and confirm the custom panel is unavailable");
  }

  const revision = invoke(["window", "inspect"]).revision;
  invoke(["window", "hide", "--expected-revision", String(revision)]);
  const hidden = invoke(["window", "inspect"]);
  assert.equal(hidden.visible, false);
  assert.equal(
    invoke(["window", "locate", "--expected-revision", String(hidden.revision)]).visible,
    true
  );
  assert.equal(invoke(["window", "inspect"]).visible, true);
  steps.push("hide and locate the Workbench through Window Control");

  if (supportsPanel) {
    action("open");
    assert.equal(action("activate", "app:new-workbench").visible, false);
  } else {
    invoke(["workbench", "open", "--expected-revision", String(invoke(["inspect"]).revision)]);
  }
  const peer = await until(
    () => instances().find(({ instanceId }) => instanceId !== firstInstance),
    "a second Workbench"
  );
  const branchKey = `workbench:${peer.instanceId}`;
  const branch = await until(
    () => inspect().items.find(({ key }) => key === branchKey),
    "Tray menu for the second Workbench"
  );
  assert.ok(branch.items.some(({ key }) => key === `${branchKey}:locate`));
  if (supportsPanel) {
    assert.equal(action("open", branchKey).navigation.branchKey, branchKey);
    assert.equal(action("activate", `${branchKey}:locate`).visible, true);
    await until(() => {
      const state = inspect();
      assert.equal(state.visible, true);
      if (!state.navigation.branchKey) return false;
      assert.equal(state.navigation.branchKey, branchKey);
      const closed = action("close", null, state, { allowUiGenerationConflict: true });
      return closed?.visible === false;
    }, "the located Workbench's Tray panel closes");
  }
  const peerWindow = await until(
    () => invoke(["window", "inspect"], { instance: peer.instanceId, allowUnavailable: true }),
    "Agent Control in the second Workbench"
  );
  invoke(["window", "locate", "--expected-revision", String(peerWindow.revision)], {
    instance: peer.instanceId,
  });
  invoke(["tray", "inspect"], { instance: peer.instanceId, expectedError: "controlUnavailable" });
  const peerRevision = invoke(["inspect"], { instance: peer.instanceId }).revision;
  invoke(["workbench", "quit", "--expected-revision", String(peerRevision)], {
    instance: peer.instanceId,
  });
  await confirmWorkbenchQuit(invoke, until, peer.instanceId);
  await until(() => instances().length === 1, "the second Workbench exits");
  steps.push("verify Tray ownership, peer branch Locate, and per-Workbench Window Control");
}
