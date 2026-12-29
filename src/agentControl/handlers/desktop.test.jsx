/** @vitest-environment jsdom */
import { act, render, screen, fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BlockingEditorsProvider } from "../../hooks/BlockingEditorsContext.jsx";
import { UiNavigationProvider, useUiNavigation } from "../../uiNavigation/UiNavigationContext.jsx";
import { CloseConfirmDialog } from "../../components/CloseConfirmDialog.jsx";
import * as clipboard from "../../ipc/clipboard.js";
import { AGENT_CONTROL_PROMPT_STARTER } from "../promptStarter.js";
import { desktopHandlers } from "./desktop.js";
import { placementRequest } from "../appSnapshot.js";

function fixture() {
  const actions = {
    retryAutostart: vi.fn(),
    stats: { onShowMissing: vi.fn() },
    addPanel: vi.fn(),
    confirmPinnedAdd: vi.fn(),
  };
  const state = {
    uiNavigation: null,
    desktopActions: actions,
    workspace: { placementNotice: null },
  };
  const clock = { current: () => 2 };
  const flush = vi.fn();
  const run = (method, params = {}) =>
    desktopHandlers[method].run(
      /** @type {any} */ ({
        clock,
        live: () => state,
        requestId: "test",
        flush,
        request: { method, params: { expectedRevision: 2, ...params } },
      })
    );
  return { run, state, actions, clock, flush };
}

it("binds closing and saving to the top dialog and checks again after response delivery", async () => {
  const { run, state, clock } = fixture();
  const onConfirm = vi.fn(),
    onSaveAndQuit = vi.fn();
  function Dialog() {
    state.uiNavigation = useUiNavigation();
    return (
      <CloseConfirmDialog
        multiple
        open
        onConfirm={onConfirm}
        onSaveAndQuit={onSaveAndQuit}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
      />
    );
  }
  render(
    <BlockingEditorsProvider>
      <UiNavigationProvider>
        <Dialog />
      </UiNavigationProvider>
    </BlockingEditorsProvider>
  );
  const { uiGeneration, topSurfaceId } = state.uiNavigation.inspectUi();
  const params = { surfaceId: topSurfaceId, expectedUiGeneration: uiGeneration };
  const choice = { ...params, choice: "tray", remember: "yes" };
  await expect(run("desktop.closeChoice", { ...choice, choice: "quit" })).rejects.toMatchObject({
    reason: "controlUnavailable",
  });
  await expect(run("desktop.closeChoice", { ...choice, surfaceId: "old" })).rejects.toMatchObject({
    reason: "controlUnavailable",
  });
  const response = await run("desktop.closeChoice", choice);
  expect(response.awaitDelivery).toBe(true);
  expect(onConfirm).not.toHaveBeenCalled();
  await act(async () => response.afterResponse());
  expect(onConfirm).toHaveBeenCalledWith("tray", true);
  const save = await run("desktop.saveAndQuit", { ...params, name: " Keep " });
  await act(async () => save.afterResponse());
  expect(onSaveAndQuit).toHaveBeenCalledWith("Keep");
  const stale = await run("desktop.closeChoice", choice);
  clock.current = () => 3;
  await expect(Promise.resolve().then(stale.afterResponse)).rejects.toMatchObject({
    reason: "revisionConflict",
  });
  expect(onConfirm).toHaveBeenCalledTimes(1);
  clock.current = () => 2;
  const pending = await run("desktop.closeChoice", choice);
  fireEvent.click(screen.getByText("Save as Preset…"));
  fireEvent.change(screen.getByLabelText("New preset name"), {
    target: { value: "Keep my draft" },
  });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "close action" }), { key: "ArrowDown" });
  fireEvent.click(screen.getByRole("option", { name: "Minimize to Tray" }));
  expect(screen.queryByLabelText("New preset name")).toBeNull();
  const current = { ...params, expectedUiGeneration: state.uiNavigation.inspectUi().uiGeneration };
  await expect(Promise.resolve().then(pending.afterResponse)).rejects.toMatchObject({
    reason: "uiGenerationConflict",
  });
  await expect(
    run("desktop.closeChoice", { ...current, choice: "quit", remember: "no" })
  ).rejects.toMatchObject({ reason: "controlUnavailable" });
  await expect(
    run("desktop.saveAndQuit", { ...current, name: "Replacement" })
  ).rejects.toMatchObject({ reason: "controlUnavailable" });
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(onSaveAndQuit).toHaveBeenCalledOnce();
});

it("uses the application actions and refuses stale placement notices with identical contents", async () => {
  const { run, state, actions, flush } = fixture();
  const write = vi.spyOn(clipboard, "writeClipboardText").mockResolvedValue(undefined);
  try {
    await run("desktop.copyPrompt");
    expect(write).toHaveBeenCalledWith(AGENT_CONTROL_PROMPT_STARTER);
    await run("desktop.retryAutostart");
    expect(actions.retryAutostart).toHaveBeenCalledOnce();
    await run("desktop.showMissing");
    expect(actions.stats.onShowMissing).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledOnce();
    const notice = { moduleId: "stats", ids: ["left"] };
    const old = placementRequest(notice);
    state.workspace.placementNotice = { ...notice };
    await expect(run("panel.confirmPlacement", { placement: old.placement })).rejects.toMatchObject(
      { reason: "controlUnavailable" }
    );
    expect(actions.confirmPinnedAdd).not.toHaveBeenCalled();
    await expect(run("panel.add", { moduleId: "constructor" })).rejects.toMatchObject({
      reason: "controlUnavailable",
    });
    expect(actions.addPanel).not.toHaveBeenCalled();
  } finally {
    write.mockRestore();
  }
});
