import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUuid } from "./randomUuid.js";

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("randomUuid", () => {
  it("uses crypto.randomUUID when the context provides it", () => {
    const randomUUID = vi.fn(() => "11111111-2222-4333-8444-555555555555");
    vi.stubGlobal("crypto", { randomUUID, getRandomValues: vi.fn() });
    expect(randomUuid()).toBe("11111111-2222-4333-8444-555555555555");
    expect(randomUUID).toHaveBeenCalledOnce();
  });

  it("builds a version 4 UUID from getRandomValues in an insecure context", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes) => bytes.fill(0xff),
    });
    const id = randomUuid();
    expect(id).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    expect(id).toMatch(V4);
  });

  it("sets the version and variant bits whatever the random bytes are", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes) => bytes.fill(0x00),
    });
    expect(randomUuid()).toBe("00000000-0000-4000-8000-000000000000");
  });

  it("returns distinct values from the fallback", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (bytes) => real.getRandomValues(bytes) });
    const ids = new Set(Array.from({ length: 1000 }, () => randomUuid()));
    expect(ids.size).toBe(1000);
    for (const id of ids) expect(id).toMatch(V4);
  });

  it("refuses to invent an identifier without a cryptographic source", () => {
    vi.stubGlobal("crypto", undefined);
    expect(() => randomUuid()).toThrow("No cryptographic random source");
  });
});
