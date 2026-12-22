/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { TrayWorkbenchPanel } from "./TrayWorkbenchPanel.jsx";
import { TRAY_WORKBENCH_ACTION, TRAY_WORKBENCH_STATE } from "./trayWorkbenchProtocol.js";

vi.mock("@tauri-apps/api/event", () => ({ emitTo: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: vi.fn() }));

afterEach(async () => {
  cleanup();
  // jsdom schedules rendering with a timeout. Dropping that timeout while
  // restoring the real clock can leave subsequent animation frames pending.
  if (vi.isFakeTimers()) await vi.runOnlyPendingTimersAsync();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("remeasures the main menu after its visible rows change and keeps the picker width limit", async () => {
  const getBounds = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
    if (this.matches("main > [inert]") && this.textContent.includes("Peer Workbench")) {
      return new DOMRect(0, 0, this.textContent.includes("Locate") ? 220 : 160, 0);
    }
    return getBounds.call(this);
  });
  const { publish } = await openTray();
  await publish([peer("Automatic")]);
  expect(invoke).toHaveBeenCalledWith(
    "layout_tray_workbench_panel",
    expect.objectContaining({ width: 160, pickerWidthLimit: 336 })
  );

  fireEvent.click(screen.getByRole("button", { name: "Peer Workbench" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "layout_tray_workbench_panel",
      expect.objectContaining({ width: 220, pickerWidthLimit: 336 })
    )
  );
});

it("fits the main menu around a scrollbar after native layout clamps its height", async () => {
  const getBounds = HTMLElement.prototype.getBoundingClientRect;
  let hasScrollbar = false;
  let notifyMenuResize;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
    if (this.matches("main > [inert]")) return new DOMRect(0, 0, 220, 0);
    if (this.matches("nav")) return new DOMRect(0, 0, 220, hasScrollbar ? 160 : 402);
    if (this.matches("nav > div")) return new DOMRect(0, 0, hasScrollbar ? 208 : 218, 400);
    return getBounds.call(this);
  });
  const { publish } = await openTray({
    observeResize(target, callback) {
      if (target.matches("nav")) notifyMenuResize = callback;
    },
  });
  await publish([peer("Automatic")]);
  const menu = screen.getByRole("navigation", { name: "PLVS tray" });
  menu.style.borderLeft = "1px solid";
  menu.style.borderRight = "1px solid";
  const widths = () =>
    vi
      .mocked(invoke)
      .mock.calls.flatMap(([command, args]) =>
        command === "layout_tray_workbench_panel" && args && "width" in args ? [args.width] : []
      );
  notifyMenuResize();
  await waitFor(() => expect(widths().at(-1)).toBe(220));

  hasScrollbar = true;
  notifyMenuResize();
  await waitFor(() => expect(widths().at(-1)).toBe(230));

  hasScrollbar = false;
  notifyMenuResize();
  await waitFor(() => expect(widths().at(-1)).toBe(220));
});

it("remeasures the Source picker when a group opens or closes", async () => {
  const getBounds = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
    if (this.matches("main > [inert]") && this.textContent.includes("Automatic")) {
      return new DOMRect(0, 0, this.textContent.includes("Speakers") ? 280 : 192, 0);
    }
    return getBounds.call(this);
  });
  const { publish } = await openTray();
  await publish([source("Automatic")]);
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  const side = within(await screen.findByRole("region", { name: "Source" }));
  const group = side.getByRole("button", { name: /^Output/ });
  const expectPickerWidth = (width) =>
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([command]) => command === "layout_tray_workbench_panel")
        .at(-1)
    ).toEqual([
      "layout_tray_workbench_panel",
      expect.objectContaining({
        side: expect.objectContaining({ width, preferFullWidth: true }),
      }),
    ]);
  expectPickerWidth(192);

  fireEvent.click(group);
  await side.findByRole("button", { name: "Speakers" });
  expectPickerWidth(280);

  fireEvent.click(group);
  await waitFor(() => expectPickerWidth(192));
});

it("reserves scrollbar space in the measurement only when the settled picker scrolls", async () => {
  const getBounds = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
    const parent = this.parentElement;
    if (!parent?.matches("#tray-workbench-picker,[inert]")) {
      return getBounds.call(this);
    }
    const applicationsOpen = Array.from(this.querySelectorAll('button[aria-expanded="true"]')).some(
      (button) => button.textContent.startsWith("Applications")
    );
    return new DOMRect(0, 0, 320, applicationsOpen ? 380 : 130);
  });
  const { publish } = await openTray();
  await publish([source("Automatic")]);
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  const side = await screen.findByRole("region", { name: "Source" });
  const options = within(side);
  const measure = document.querySelector("main > [inert]:last-child");
  expect(getComputedStyle(side).overflowY).toBe("hidden");
  expect(getComputedStyle(measure).scrollbarGutter).toBe("auto");

  fireEvent.click(options.getByRole("button", { name: /^Output/ }));
  await options.findByRole("button", { name: "Speakers" });
  expect(getComputedStyle(side).overflowY).toBe("hidden");
  fireEvent.click(options.getByRole("button", { name: /^Applications/ }));
  await options.findByRole("button", { name: "Browser" });
  expect(getComputedStyle(side).overflowY).toBe("auto");
  expect(getComputedStyle(measure).scrollbarGutter).toBe("stable");

  fireEvent.click(options.getByRole("button", { name: /^Applications/ }));
  await waitFor(() => expect(getComputedStyle(side).overflowY).toBe("hidden"));
  expect(getComputedStyle(measure).scrollbarGutter).toBe("auto");
});

const mainBounds = { left: 0, top: 0, width: 320, height: 400 };
const pickerBounds = { left: 326, top: 160, width: 320, height: 140 };

it("invalidates the reported layout before rendering a different picker", async () => {
  const { publish } = await openTray();
  await publish([source("Automatic")]);
  const reports = () => vi.mocked(emitTo).mock.calls.map(([, , payload]) => payload);
  await waitFor(() => expect(reports().at(-1)).toMatchObject({ kind: "rendered" }));
  const initial = /** @type {{ layoutRevision: number }} */ (reports().at(-1));

  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  expect(reports().at(-1)).toMatchObject({
    kind: "layout-pending",
    presentation: 1,
    layoutRevision: initial.layoutRevision + 1,
  });
  await waitFor(() =>
    expect(reports().at(-1)).toMatchObject({
      kind: "rendered",
      presentation: 1,
      layoutRevision: initial.layoutRevision + 1,
      navigation: { pickerKey: "workbench:peer:source" },
    })
  );
});

it("reports a new render when a theme changes without resizing the tray", async () => {
  const { publish } = await openTray();
  const items = [source("Automatic")];
  const theme = { id: "example", revision: 1, colorScheme: "dark", css: {} };
  const reports = () => vi.mocked(emitTo).mock.calls.map(([, , payload]) => payload);
  await publish(items, 1, theme);
  await waitFor(() => expect(reports().at(-1)).toMatchObject({ kind: "rendered" }));
  const { layoutRevision } = /** @type {{ layoutRevision: number }} */ (reports().at(-1));

  await publish(items, 1, { ...theme, revision: 2 });
  await waitFor(() =>
    expect(reports().at(-1)).toMatchObject({ kind: "rendered", layoutRevision: layoutRevision + 1 })
  );
});

it("reports the visible main menu when a picker cannot fit", async () => {
  const { publish } = await openTray();
  await publish([source("Automatic")]);
  const report = () => vi.mocked(emitTo).mock.calls.at(-1)?.[2];
  await waitFor(() => expect(report()).toMatchObject({ kind: "rendered" }));
  const { layoutRevision } = /** @type {{ layoutRevision: number }} */ (report());
  vi.mocked(invoke).mockResolvedValueOnce({ main: mainBounds, side: null });
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  await waitFor(() =>
    expect(report()).toMatchObject({
      kind: "rendered",
      layoutRevision: layoutRevision + 1,
      navigation: {},
      rect: { width: mainBounds.width, height: mainBounds.height },
    })
  );
  const navigation = /** @type {{ navigation: { pickerKey?: string } }} */ (report())?.navigation;
  expect(navigation?.pickerKey).toBeUndefined();
  expect(screen.queryByRole("region", { name: "Source" })).toBeNull();
});

function source(checked) {
  const choice = (text) => ({
    kind: "check",
    key: text,
    text,
    checked: text === checked,
    dismiss: false,
  });
  return {
    key: "workbench:peer:source",
    kind: "submenu",
    pageTitle: "Source",
    text: `Source: ${checked}`,
    items: [
      choice("Automatic"),
      { kind: "group", key: "output", text: "Output", items: [choice("Speakers")] },
      { kind: "group", key: "apps", text: "Applications", items: [choice("Browser")] },
    ],
  };
}

function peer(checked) {
  return {
    key: "workbench:peer",
    kind: "submenu",
    text: "Peer Workbench",
    items: [
      { key: "locate", text: "Locate" },
      source(checked),
      {
        key: "workbench:peer:preset",
        kind: "submenu",
        pageTitle: "Preset",
        text: "Preset: None",
        items: [{ key: "mixing", text: "Mixing", kind: "check", dismiss: false }],
      },
    ],
  };
}

/** @param {{ observeResize?: (target: Element, callback: () => void) => void }} [options] */
async function openTray({ observeResize } = {}) {
  vi.clearAllMocks();
  vi.mocked(emitTo).mockResolvedValue(undefined);
  vi.mocked(invoke).mockImplementation(async (command, args) =>
    command === "layout_tray_workbench_panel"
      ? { main: mainBounds, side: args && "side" in args && args.side ? pickerBounds : null }
      : undefined
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(target) {
        observeResize?.(target, this.callback);
      }
      disconnect() {}
    }
  );
  vi.mocked(listen).mockResolvedValue(() => {});
  const hide = vi.fn();
  vi.mocked(getCurrentWindow).mockReturnValue(
    /** @type {ReturnType<typeof getCurrentWindow>} */ (/** @type {unknown} */ ({ hide }))
  );
  render(<TrayWorkbenchPanel />);
  const receive = vi.mocked(listen).mock.calls.find(([event]) => event === TRAY_WORKBENCH_STATE)[1];
  return {
    hide,
    publish: (items, presentation = 1, theme = null) =>
      act(async () =>
        receive({
          event: TRAY_WORKBENCH_STATE,
          id: 0,
          payload: { items, interfaceSize: "default", presentation, theme },
        })
      ),
  };
}

it("keeps Locate visible alongside Source and expands its groups independently", async () => {
  const { hide, publish } = await openTray();
  await publish([peer("Automatic")]);
  fireEvent.click(screen.getByRole("button", { name: "Peer Workbench" }));
  const trigger = screen.getByRole("button", { name: "Source" });
  fireEvent.click(trigger);

  const side = await screen.findByRole("region", { name: "Source" });
  const options = within(side);
  const locate = screen.getByRole("button", { name: "Locate" });
  fireEvent.click(locate);
  expect(emitTo).toHaveBeenCalledWith("main", TRAY_WORKBENCH_ACTION, {
    kind: "activate",
    key: "locate",
  });
  expect(options.getByRole("button", { name: /^Output/, expanded: false })).toBeTruthy();
  expect(options.queryByRole("button", { name: "Speakers" })).toBeNull();
  fireEvent.click(options.getByRole("button", { name: /^Output/ }));
  expect(options.getByRole("button", { name: /^Applications/, expanded: false })).toBeTruthy();
  fireEvent.click(await options.findByRole("button", { name: "Speakers" }));
  expect(emitTo).toHaveBeenCalledWith("main", TRAY_WORKBENCH_ACTION, {
    kind: "activate",
    key: "Speakers",
  });

  await publish([peer("Speakers")]);
  expect(options.getByRole("button", { name: "Speakers", pressed: true })).toBeTruthy();
  fireEvent.click(options.getByRole("button", { name: /^Output/ }));
  expect(
    await options.findByRole("button", { name: /Output.*Speakers/, expanded: false })
  ).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(hide).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Source" })).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("button", { name: "Locate" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Peer Workbench" }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(hide).toHaveBeenCalledOnce();
});

it("switches the side menu directly and resets it when the tray reopens", async () => {
  const { publish } = await openTray();
  const presets = peer("Automatic").items.at(-1);
  await publish([source("Automatic"), presets]);
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  expect(await screen.findByRole("region", { name: "Source" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Preset" }));
  expect(await screen.findByRole("region", { name: "Preset" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Source" })).toBeNull();

  await publish([source("Automatic"), presets], 2);
  expect(screen.queryByRole("region", { name: "Preset" })).toBeNull();
  expect(screen.getByRole("button", { name: "Source", expanded: false })).toBeTruthy();
});

it("opens only pickers on mouse dwell and keeps the current picker open during diagonal entry", async () => {
  vi.useFakeTimers();
  const { publish } = await openTray();
  await publish([peer("Automatic")]);
  const workbench = screen.getByRole("button", { name: "Peer Workbench" });
  const mouse = { pointerType: "mouse" };
  const advance = (ms) => act(async () => vi.advanceTimersByTimeAsync(ms));

  fireEvent.pointerOver(workbench, mouse);
  await advance(400);
  expect(workbench.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(workbench);
  const source = screen.getByRole("button", { name: "Source" });
  const preset = screen.getByRole("button", { name: "Preset" });

  fireEvent.pointerOver(source, mouse);
  await advance(100);
  expect(source.getAttribute("aria-expanded")).toBe("false");
  fireEvent.pointerOut(source, mouse);
  await advance(400);
  expect(source.getAttribute("aria-expanded")).toBe("false");
  fireEvent.pointerOver(source, mouse);
  await advance(300);
  const side = screen.getByRole("region", { name: "Source" });
  expect(side.contains(document.activeElement)).toBe(false);
  fireEvent.click(source, { detail: 1 });
  expect(source.getAttribute("aria-expanded")).toBe("true");

  fireEvent.pointerOut(source, { ...mouse, relatedTarget: preset });
  await advance(100);
  fireEvent.pointerOut(preset, mouse);
  await advance(100);
  fireEvent.pointerOver(side, mouse);
  await advance(400);
  expect(screen.getByRole("region", { name: "Source" })).toBe(side);
  expect(preset.getAttribute("aria-expanded")).toBe("false");

  fireEvent.pointerOut(side, mouse);
  await advance(200);
  expect(source.getAttribute("aria-expanded")).toBe("true");
  await advance(200);
  expect(source.getAttribute("aria-expanded")).toBe("false");
  expect(workbench.getAttribute("aria-expanded")).toBe("true");
  fireEvent.pointerOver(preset, mouse);
  await advance(300);
  expect(screen.getByRole("region", { name: "Preset" })).toBeTruthy();
});

it("cancels a pending picker on Escape or a new Tray presentation", async () => {
  vi.useFakeTimers();
  const { hide, publish } = await openTray();
  const items = [source("Automatic")];
  await publish(items);
  const trigger = screen.getByRole("button", { name: "Source" });
  const mouse = { pointerType: "mouse" };

  fireEvent.pointerOver(trigger, mouse);
  fireEvent.keyDown(window, { key: "Escape" });
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(hide).toHaveBeenCalledOnce();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");

  fireEvent.pointerOver(trigger, mouse);
  await publish(items, 2);
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(trigger, { detail: 1 });
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
});

it("keeps a resized Source picker open until the pointer actually moves away", async () => {
  vi.useFakeTimers();
  const { publish } = await openTray();
  await publish([source("Automatic")]);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Source" })));
  const picker = screen.getByRole("region", { name: "Source" });
  const outside = screen.getByRole("navigation", { name: "PLVS tray" });
  const advance = () => act(async () => vi.advanceTimersByTimeAsync(400));
  const clickPoint = { screenX: 124, screenY: 971 };
  fireEvent.click(within(picker).getByRole("button", { name: /^Applications/ }), {
    ...clickPoint,
    detail: 1,
  });
  fireEvent.pointerOut(picker, {
    pointerType: "mouse",
    screenX: 124.5,
    screenY: 971.2,
    relatedTarget: outside,
  });
  await advance();
  expect(screen.getByRole("region", { name: "Source" })).toBe(picker);
  expect(within(picker).getByRole("button", { name: "Browser" })).toBeTruthy();

  fireEvent.pointerMove(outside, { pointerType: "mouse", screenX: 135, screenY: 971 });
  await advance();
  expect(screen.queryByRole("region", { name: "Source" })).toBeNull();
});

it("keeps the visible picker and group unchanged until their replacement layout arrives", async () => {
  const { publish } = await openTray();
  await publish(peer("Automatic").items);
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  const side = await screen.findByRole("region", { name: "Source" });

  function holdNextLayout() {
    let resolveLayout;
    const layout = new Promise((resolve) => {
      resolveLayout = resolve;
    });
    vi.mocked(invoke).mockReturnValueOnce(layout);
    return () => act(async () => resolveLayout({ main: mainBounds, side: pickerBounds }));
  }

  const finishGroupLayout = holdNextLayout();
  fireEvent.click(within(side).getByRole("button", { name: /^Output/ }));
  expect(within(side).getByRole("button", { name: /^Output/, expanded: false })).toBeTruthy();
  expect(within(side).queryByRole("button", { name: "Speakers" })).toBeNull();
  fireEvent.click(within(side).getByRole("button", { name: /^Output/ }));
  await finishGroupLayout();
  expect(within(side).getByRole("button", { name: "Speakers" })).toBeTruthy();

  const finishPickerLayout = holdNextLayout();
  fireEvent.click(screen.getByRole("button", { name: "Preset" }));
  expect(screen.getByRole("region", { name: "Source" })).toBe(side);
  expect(screen.queryByRole("region", { name: "Preset" })).toBeNull();
  fireEvent.click(within(side).getByRole("button", { name: "Speakers" }));
  expect(emitTo).not.toHaveBeenCalledWith("main", TRAY_WORKBENCH_ACTION, {
    kind: "activate",
    key: "Speakers",
  });
  await finishPickerLayout();
  expect(screen.getByRole("region", { name: "Preset" })).toBe(side);
  expect(screen.queryByRole("region", { name: "Source" })).toBeNull();
});

it("can retry a Source group after its native layout fails", async () => {
  const { publish } = await openTray();
  await publish([source("Automatic")]);
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  const side = within(await screen.findByRole("region", { name: "Source" }));
  const group = side.getByRole("button", { name: /^Output/ });
  vi.mocked(invoke).mockRejectedValueOnce(new Error("Layout failed"));

  fireEvent.click(group);
  expect((await screen.findByRole("status")).textContent).toContain("Layout failed");
  expect(group.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(group);
  expect(await side.findByRole("button", { name: "Speakers" })).toBeTruthy();
});

it("renders the shared Source labels and current Preset dot in selection-only rows", async () => {
  const { publish } = await openTray();
  const sourceMenu = source("Speakers");
  Object.assign(sourceMenu.items[1].items[0], {
    text: "Speakers (Interface)",
    display: { primary: "Speakers", secondary: "Interface" },
  });
  const presetMenu = peer("Automatic").items.at(-1);
  Object.assign(presetMenu.items[0], {
    checked: true,
    text: "Mixing (modified)",
    display: { primary: "Mixing", modified: true },
  });
  await publish([sourceMenu, presetMenu]);
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  const sources = within(await screen.findByRole("region", { name: "Source" }));
  const group = sources.getByRole("button", { name: /Output.*Speakers, selected/ });
  expect(within(group).queryByText("Interface")).toBeNull();
  expect(group.querySelector(".bg-primary")).toBeTruthy();
  fireEvent.click(group);
  const device = await sources.findByRole("button", {
    name: "Speakers (Interface)",
    pressed: true,
  });
  expect(within(device).getByText("Speakers")).toBeTruthy();
  expect(within(device).getByText("Interface")).toBeTruthy();
  expect(device.querySelector(".bg-primary")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Preset" }));
  const presets = within(await screen.findByRole("region", { name: "Preset" }));
  const preset = presets.getByRole("button", { name: "Mixing (modified)", pressed: true });
  expect(preset.textContent).toBe("Mixing *");
  expect(preset.querySelector(".bg-primary")).toBeTruthy();
  expect(presets.getAllByRole("button")).toEqual([preset]);
});

it("renders Loudness Profile choices with the active dot and only selection actions", async () => {
  const { publish } = await openTray();
  const off = { key: "off", kind: "check", text: "Off", checked: true, dismiss: false };
  const reference = { ...off, key: "reference", text: "Reference", checked: false };
  await publish([
    source("Automatic"),
    { key: "profiles", kind: "submenu", pageTitle: "Loudness Profile", items: [off, reference] },
    peer("Automatic").items.at(-1),
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Loudness Profile" }));
  const side = within(await screen.findByRole("region", { name: "Loudness Profile" }));
  const offRow = side.getByRole("button", { name: "Off", pressed: true });
  const profileRow = side.getByRole("button", { name: "Reference", pressed: false });
  expect(offRow.querySelector(".bg-primary")).toBeTruthy();
  expect(side.getAllByRole("button")).toEqual([offRow, profileRow]);
  fireEvent.click(profileRow);
  expect(emitTo).toHaveBeenCalledWith("main", TRAY_WORKBENCH_ACTION, {
    kind: "activate",
    key: "reference",
  });
  expect(screen.getByRole("region", { name: "Loudness Profile" })).toBeTruthy();
});
