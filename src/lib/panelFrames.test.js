import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPanelFrames } from "./panelFrames.js";

let callbacks;
beforeEach(() => {
  callbacks = new Map();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback) => {
    callbacks.set(id, callback);
    return id++;
  });
  vi.stubGlobal("cancelAnimationFrame", (key) => callbacks.delete(key));
});
afterEach(() => vi.unstubAllGlobals());

function tick() {
  const [key, callback] = callbacks.entries().next().value;
  callbacks.delete(key);
  callback();
}

it("deduplicates draws and gives all panels one timestamp", () => {
  const frames = createPanelFrames();
  const a = vi.fn();
  const b = vi.fn();
  frames.request(a);
  frames.request(a);
  frames.request(b);
  expect(callbacks.size).toBe(1);
  tick();
  expect(a).toHaveBeenCalledTimes(1);
  expect(b).toHaveBeenCalledWith(a.mock.calls[0][0]);
  expect(callbacks.size).toBe(0);
});

it("cancels a later draw in the active batch and defers new requests", () => {
  const frames = createPanelFrames();
  const b = vi.fn();
  frames.request(() => {
    frames.cancel(b);
    frames.request(b);
  });
  frames.request(b);
  tick();
  expect(b).not.toHaveBeenCalled();
  tick();
  expect(b).toHaveBeenCalledTimes(1);
});

it("removes an empty frame even with handle zero without disturbing another Workbench", () => {
  const first = createPanelFrames();
  const second = createPanelFrames();
  const draw = vi.fn();
  first.request(draw);
  second.request(draw);
  expect(callbacks.size).toBe(2);
  first.cancel(draw);
  expect([...callbacks.keys()]).toEqual([1]);
  tick();
  expect(draw).toHaveBeenCalledTimes(1);
});

it("reports a broken panel without starving its neighbors", () => {
  const frames = createPanelFrames();
  const report = vi.fn();
  vi.stubGlobal("reportError", report);
  const error = new Error("panel error");
  const draw = vi.fn();
  frames.request(() => {
    throw error;
  });
  frames.request(draw);
  tick();
  expect(draw).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith(error);
});
