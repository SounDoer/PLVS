import { expect, it, vi } from "vitest";
import { attachLiveChannel } from "./liveChannel.js";

// Use the installed Tauri Channel, including its ordered inbox. A fake
// onmessage handler alone cannot reproduce a lost transport index.
it("releases a retired inbox even if a missing index blocks Tauri's end marker", async () => {
  const callbacks = new Map();
  let id = 0;
  const runtime = {
    transformCallback(fn) {
      callbacks.set(++id, fn);
      return id;
    },
    unregisterCallback(key) {
      callbacks.delete(key);
    },
    async invoke(command, args) {
      if (command === "attach_live_reader") return { readerId: args.onFrame.id };
      if (command === "detach_live_reader")
        callbacks.get(args.readerId)?.({ index: 120, end: true });
    },
  };
  vi.stubGlobal("window", { __TAURI_INTERNALS__: runtime });
  try {
    const receive = vi.fn();
    const old = await attachLiveChannel(null, receive, 71);
    const current = await attachLiveChannel(null, receive, 71);
    const send = (reader, index) =>
      callbacks.get(reader.state.readerId)?.({ index, message: { seq: index + 1 } });
    send(old, 0);
    for (let i = 2; i < 120; i++) send(old, i);
    expect(receive).toHaveBeenCalledOnce();
    await old.detach();
    expect([...callbacks.keys()]).toEqual([current.state.readerId]);
    send(old, 1);
    send(current, 0);
    expect(receive).toHaveBeenCalledTimes(2);
    await current.detach();
    expect(callbacks.size).toBe(0);
    vi.spyOn(runtime, "invoke").mockRejectedValueOnce(new Error("attach failed"));
    await expect(attachLiveChannel(null, receive, 71)).rejects.toThrow("attach failed");
    expect(callbacks.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});
