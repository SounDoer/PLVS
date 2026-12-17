import { describe, expect, it, vi } from "vitest";
import { createRemoteDisplayBackend } from "./remoteDisplayBackend.js";
import { createDomainStore } from "./createDomainStore.js";

function fakeConnection() {
  const listeners = new Set();
  return {
    subscribeChanges(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    send(key, value) {
      for (const listener of listeners) listener(key, value);
    },
  };
}

describe("createRemoteDisplayBackend", () => {
  it("serves the snapshot's persisted domains and nothing else", () => {
    const backend = createRemoteDisplayBackend(
      { "plvs:workspace": { panels: ["loudness"] }, instanceId: "a", "plvs:themes": "bad" },
      null
    );
    expect(backend.get("plvs:workspace")).toEqual({ panels: ["loudness"] });
    expect(backend.get("plvs:themes")).toBeNull();
    expect(backend.get("instanceId")).toBeNull();
  });

  it("hands out copies, so a reader cannot edit the mirror", () => {
    const backend = createRemoteDisplayBackend({ "plvs:settings": { nested: { a: 1 } } }, null);
    backend.get("plvs:settings").nested.a = 2;
    expect(backend.get("plvs:settings")).toEqual({ nested: { a: 1 } });
  });

  it("drops writes and removals", () => {
    const backend = createRemoteDisplayBackend({ "plvs:settings": { a: 1 } }, null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    backend.set("plvs:settings");
    backend.remove("plvs:settings");
    warn.mockRestore();
    expect(backend.get("plvs:settings")).toEqual({ a: 1 });
  });

  it("follows PLVS's changes and tells that key's subscribers", () => {
    const connection = fakeConnection();
    const backend = createRemoteDisplayBackend({ "plvs:workspace": { a: 1 } }, connection);
    const onWorkspace = vi.fn();
    const onThemes = vi.fn();
    backend.subscribe("plvs:workspace", onWorkspace);
    backend.subscribe("plvs:themes", onThemes);

    connection.send("plvs:workspace", { a: 2 });
    expect(backend.get("plvs:workspace")).toEqual({ a: 2 });
    expect(onWorkspace).toHaveBeenCalledWith({ origin: "remote" });
    expect(onThemes).not.toHaveBeenCalled();

    connection.send("plvs:workspace", null);
    expect(backend.get("plvs:workspace")).toBeNull();
  });

  it("ignores keys it does not mirror", () => {
    const connection = fakeConnection();
    const backend = createRemoteDisplayBackend({}, connection);
    connection.send("captureDeviceId", { id: "x" });
    expect(backend.get("captureDeviceId")).toBeNull();
  });

  it("lets a domain store read the mirror and see PLVS's change", () => {
    const connection = fakeConnection();
    const backend = createRemoteDisplayBackend(
      { "plvs:workspace": { version: 1, a: 1 } },
      connection
    );
    const store = createDomainStore({ name: "plvs:workspace", backend });
    const onChange = vi.fn();
    store.subscribe(onChange);
    connection.send("plvs:workspace", { version: 1, a: 2 });
    expect(onChange).toHaveBeenCalledOnce();
    expect(store.read()).toEqual({ version: 1, a: 2 });
  });
});
