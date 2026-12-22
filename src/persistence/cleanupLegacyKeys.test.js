/** @vitest-environment jsdom */
// src/persistence/cleanupLegacyKeys.test.js
import { afterEach, describe, expect, it } from "vitest";
import { cleanupLegacyKeys, LEGACY_LOCALSTORAGE_KEYS } from "./cleanupLegacyKeys.js";

describe("cleanupLegacyKeys", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("removes every legacy localStorage key", () => {
    for (const key of LEGACY_LOCALSTORAGE_KEYS) localStorage.setItem(key, "x");
    cleanupLegacyKeys();
    for (const key of LEGACY_LOCALSTORAGE_KEYS) {
      expect(localStorage.getItem(key)).toBeNull();
    }
  });

  it("leaves the new domain keys untouched", () => {
    localStorage.setItem("plvs:settings", "{}");
    localStorage.setItem("plvs:workspace", "{}");
    cleanupLegacyKeys();
    expect(localStorage.getItem("plvs:settings")).toBe("{}");
    expect(localStorage.getItem("plvs:workspace")).toBe("{}");
  });

  it("is idempotent (safe to call when keys are already gone)", () => {
    expect(() => {
      cleanupLegacyKeys();
      cleanupLegacyKeys();
    }).not.toThrow();
  });

  it("covers exactly the five known legacy keys", () => {
    expect(LEGACY_LOCALSTORAGE_KEYS).toEqual([
      "plvs.ui",
      "plvs:workspace:v3",
      "plvs:windowPinned",
      "plvs:closeAction",
      "plvs.captureDeviceId",
    ]);
  });
  it("removes only legacy keys, preserving plvs:settings/plvs:workspace", () => {
    for (const k of LEGACY_LOCALSTORAGE_KEYS) localStorage.setItem(k, "x");
    localStorage.setItem("plvs:settings", JSON.stringify({ referenceLufs: -23 }));
    localStorage.setItem("plvs:workspace", JSON.stringify({ activePresetId: "lls" }));
    cleanupLegacyKeys();
    expect(JSON.parse(localStorage.getItem("plvs:settings"))).toEqual({ referenceLufs: -23 });
    expect(JSON.parse(localStorage.getItem("plvs:workspace"))).toEqual({ activePresetId: "lls" });
    for (const k of LEGACY_LOCALSTORAGE_KEYS) expect(localStorage.getItem(k)).toBeNull();
  });
});
