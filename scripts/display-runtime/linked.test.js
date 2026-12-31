import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { monitorLinked } from "./linked.mjs";

it("bounds shutdown when only one probe responds to EOF after the deadline", async () => {
  vi.useFakeTimers();
  function child() {
    const process = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      exitCode: null,
      signalCode: null,
      kill: vi.fn(),
    });
    process.kill.mockImplementation((signal) => {
      process.signalCode = signal;
      process.emit("close", null);
    });
    return process;
  }
  const meter = child(),
    host = child();
  try {
    const failed = expect(monitorLinked(meter, host, 300)).rejects.toThrow("Linked deadline");
    await vi.advanceTimersByTimeAsync(66000);
    expect(host.stdin.writableEnded).toBe(true);
    expect(meter.stdin.writableEnded).toBe(true);
    expect(host.kill).not.toHaveBeenCalled();
    meter.exitCode = 0;
    meter.emit("close", 0);
    await vi.advanceTimersByTimeAsync(1000);
    await failed;
    expect(meter.kill).not.toHaveBeenCalled();
    expect(host.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
