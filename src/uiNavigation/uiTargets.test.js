/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { isUiTargetId, listUiTargets, locateUiTarget } from "./uiTargets.js";

function rect(element, left, top, width = 20, height = 20) {
  element.getBoundingClientRect = () => new DOMRect(left, top, width, height);
  return element;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("UI targets", () => {
  it("accounts for scaled clipping edges and borders during a menu transition", () => {
    document.body.innerHTML = `<div style="overflow:hidden"><button data-ui-target="menu:item"></button></div>`;
    const menu = rect(document.querySelector("div"), 40, 20, 100, 60);
    Object.defineProperties(menu, {
      offsetWidth: { value: 200 },
      offsetHeight: { value: 120 },
      clientLeft: { value: 4 },
      clientTop: { value: 2 },
      clientWidth: { value: 192 },
      clientHeight: { value: 116 },
    });
    rect(document.querySelector("button"), 30, 10, 160, 100);
    expect(locateUiTarget("menu:item").rect).toEqual({ x: 42, y: 21, width: 96, height: 58 });
  });
  it("clips negative offsets even when the parent has no scroll range", () => {
    document.body.innerHTML = `<div style="overflow:hidden"><button data-ui-target="dock:transport"></button></div>`;
    const parent = rect(document.querySelector("div"), 100, 80, 120, 60);
    Object.defineProperties(parent, {
      clientWidth: { value: 120 },
      scrollWidth: { value: 120 },
      clientHeight: { value: 60 },
      scrollHeight: { value: 60 },
    });
    const button = rect(document.querySelector("button"), 60, 50, 50, 40);
    expect(locateUiTarget("dock:transport").rect).toEqual({ x: 100, y: 80, width: 10, height: 10 });
    rect(button, 50, 50, 50, 40);
    expect(locateUiTarget("dock:transport").visible).toBe(false);
  });
  it("accepts only semantic ids", () => {
    expect(isUiTargetId("toolbar:presets")).toBe(true);
    expect(isUiTargetId("panel:spectrum-2:settings")).toBe(true);
    expect(isUiTargetId("button.primary")).toBe(false);
    expect(isUiTargetId("[data-ui-target]")).toBe(false);
    expect(isUiTargetId("toolbar")).toBe(false);
    expect(isUiTargetId("source:{0.0.0.00000000}.{9b1c}")).toBe(true);
    expect(isUiTargetId('toolbar:"x"')).toBe(false);
  });

  it("lists declared targets and panel parts that are on screen", () => {
    document.body.innerHTML = `
      <button data-ui-target="toolbar:presets"></button>
      <button data-ui-target="toolbar:hidden"></button>
      <div data-ui-panel="spectrum"><button data-ui-part="settings"></button><div data-ui-part="body"></div></div>`;
    rect(document.querySelector('[data-ui-target="toolbar:presets"]'), 700, 10);
    rect(document.querySelector('[data-ui-target="toolbar:hidden"]'), 0, 0, 0, 0);
    rect(document.querySelector("[data-ui-panel]"), 10, 50, 400, 300);
    rect(document.querySelector('[data-ui-part="settings"]'), 380, 52);
    rect(document.querySelector('[data-ui-part="body"]'), 10, 80, 400, 270);

    expect(listUiTargets()).toEqual([
      { id: "toolbar:presets", kind: "toolbar", state: { disabled: false } },
      { id: "panel:spectrum", kind: "panel" },
      { id: "panel:spectrum:settings", kind: "panel", state: { disabled: false } },
      { id: "panel:spectrum:body", kind: "panel" },
    ]);
  });

  it("reads native and ARIA state from the visible element", () => {
    document.body.innerHTML = `
      <button data-ui-target="toolbar:dialogue-detection" aria-pressed="true"></button>
      <button data-ui-target="menu:trigger" aria-expanded="false" disabled></button>
      <input data-ui-target="setting:checkbox" type="checkbox" checked>
    `;
    for (const element of document.querySelectorAll("[data-ui-target]")) rect(element, 10, 10);
    expect(locateUiTarget("toolbar:dialogue-detection")).toMatchObject({
      state: { pressed: true, disabled: false },
    });
    expect(locateUiTarget("menu:trigger")).toMatchObject({
      state: { expanded: false, disabled: true },
    });
    expect(locateUiTarget("setting:checkbox")).toMatchObject({
      state: { checked: true, disabled: false },
    });
  });

  it("reports the values and labels of an open named Select's options", () => {
    document.body.innerHTML = `
      <button data-ui-target="setting:appearance.interfaceSize" aria-expanded="true" aria-controls="sizes"></button>
      <div role="listbox" id="sizes">
        <div role="option" data-select-value="default" data-state="checked">Default</div>
        <div role="option" data-select-value="large" data-disabled>Large</div>
      </div>`;
    rect(document.querySelector("button"), 10, 10);
    expect(listUiTargets()[0].options).toEqual([
      { value: "default", label: "Default", selected: true, disabled: false },
      { value: "large", label: "Large", selected: false, disabled: true },
    ]);
    document.querySelector("button").setAttribute("aria-expanded", "false");
    expect(listUiTargets()[0].options).toBeUndefined();
  });

  it("locates a target in viewport pixels and tells hidden from unknown", () => {
    document.body.innerHTML = `<button data-ui-target="toolbar:views"></button><button data-ui-target="toolbar:clear"></button>`;
    rect(document.querySelector('[data-ui-target="toolbar:views"]'), 650.256, 8, 28, 28);
    rect(document.querySelector('[data-ui-target="toolbar:clear"]'), 0, 0, 0, 0);

    expect(locateUiTarget("toolbar:views")).toMatchObject({
      found: true,
      visible: true,
      rect: { x: 650.26, y: 8, width: 28, height: 28 },
    });
    expect(locateUiTarget("toolbar:clear")).toMatchObject({ found: true, visible: false });
    expect(locateUiTarget("toolbar:missing")).toMatchObject({ found: false, visible: false });
  });
});
