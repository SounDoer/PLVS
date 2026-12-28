/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  exit: vi.fn(),
  flush: vi.fn(),
  listen: vi.fn(async (_event, _handler) => () => {}),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("@tauri-apps/plugin-process", () => ({ exit: mocks.exit }));
vi.mock("../persistence/index.js", () => ({ flushPersistence: mocks.flush }));
vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));

import {
  commitGlobalOperation,
  prepareGlobalOperation,
  quitPreparedInstances,
  issueInstanceCommand,
  useRuntimeCoordination,
} from "./coordination.js";

describe("runtime coordination", () => {
  it("processes a native wake without waiting for the WebView timer", async () => {
    vi.useFakeTimers();
    try {
      let command = null;
      const show = vi.fn().mockResolvedValue(undefined);
      mocks.invoke.mockImplementation(async (name) =>
        name === "runtime_poll_command" ? command : null
      );
      const { unmount } = renderHook(() =>
        useRuntimeCoordination({
          blockingEditors: [],
          running: false,
          stop: vi.fn(),
          start: vi.fn(),
          show,
        })
      );
      await act(async () => {});
      expect(show).not.toHaveBeenCalled();

      command = { commandId: "show-command", action: "show" };
      const wake = mocks.listen.mock.lastCall[1];
      await act(async () => wake());

      expect(show).toHaveBeenCalledOnce();
      expect(mocks.invoke).toHaveBeenCalledWith("runtime_ack_command", {
        commandId: "show-command",
        outcome: "completed",
        detail: null,
      });
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a native wake that arrives while the previous command is being handled", async () => {
    vi.useFakeTimers();
    try {
      let command = null;
      let finishShow = () => {};
      const show = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishShow = () => resolve(undefined);
            })
        )
        .mockResolvedValue(undefined);
      mocks.invoke.mockImplementation(async (name) =>
        name === "runtime_poll_command" ? command : null
      );
      const { unmount } = renderHook(() =>
        useRuntimeCoordination({
          blockingEditors: [],
          running: false,
          stop: vi.fn(),
          start: vi.fn(),
          show,
        })
      );
      await act(async () => {});
      const wake = mocks.listen.mock.lastCall[1];

      command = { commandId: "first-show", action: "show" };
      await act(async () => wake());
      command = { commandId: "second-show", action: "show" };
      await act(async () => wake());
      expect(show).toHaveBeenCalledOnce();

      await act(async () => finishShow());
      expect(show).toHaveBeenCalledTimes(2);
      expect(mocks.invoke).toHaveBeenCalledWith("runtime_ack_command", {
        commandId: "second-show",
        outcome: "completed",
        detail: null,
      });
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["locate", null],
    ["hide", null],
    ["settings", null],
    ["selectSource", "output-peer"],
    ["selectLoudnessProfile", "profile-peer"],
    ["applyPreset", "preset-peer"],
    ["clearActiveSource", null],
    ["setDeviceScreenOn", '{"displayId":"board","connectionId":21,"on":false}'],
  ])("dispatches %s to the receiving workbench's business action", async (action, payload) => {
    const handler = vi.fn().mockResolvedValue(undefined);
    const command = {
      commandId: "tray-command",
      operationId: "tray-operation",
      action,
      payload,
      expiresAtMs: Date.now() + 1000,
    };
    mocks.invoke.mockImplementation((name) =>
      Promise.resolve(name === "runtime_poll_command" ? command : null)
    );
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: false,
        stop: vi.fn(),
        start: vi.fn(),
        show: vi.fn(),
        actions: { [action]: handler },
      })
    );
    await act(async () => {});
    expect(handler).toHaveBeenCalledWith(payload);
    expect(mocks.invoke).toHaveBeenCalledWith("runtime_ack_command", {
      commandId: "tray-command",
      outcome: "completed",
      detail: null,
    });
    expect(mocks.flush).not.toHaveBeenCalled();
    unmount();
  });

  it.each(["clearActiveSource", "toggleLiveCapture", "toggleLiveSnapshot"])(
    "does not dispatch an expired %s shortcut",
    async (action) => {
      const clearActiveSource = vi.fn();
      const command = {
        commandId: "expired-clear",
        action,
        expiresAtMs: Date.now() - 1,
      };
      mocks.invoke.mockImplementation(async (name) =>
        name === "runtime_poll_command" ? command : null
      );
      renderHook(() =>
        useRuntimeCoordination({
          blockingEditors: [],
          running: false,
          stop: vi.fn(),
          start: vi.fn(),
          show: vi.fn(),
          actions: { [action]: clearActiveSource },
        })
      );
      await act(async () => {});
      expect(clearActiveSource).not.toHaveBeenCalled();
      expect(mocks.invoke).toHaveBeenCalledWith("runtime_ack_command", {
        commandId: "expired-clear",
        outcome: "failed",
        detail: expect.stringContaining("expired"),
      });
    }
  );

  it("acknowledges a preset guard refusal without mutating the scene", async () => {
    const mutate = vi.fn();
    const guard = () => {
      throw new Error("Close the open editor first.");
    };
    const applyPreset = vi.fn(() => {
      guard();
      mutate();
    });
    mocks.invoke.mockImplementation((name) =>
      Promise.resolve(
        name === "runtime_poll_command"
          ? { commandId: "blocked-preset", action: "applyPreset", payload: "preset-peer" }
          : null
      )
    );
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: ["theme"],
        running: false,
        stop: vi.fn(),
        start: vi.fn(),
        show: vi.fn(),
        actions: { applyPreset },
      })
    );
    await act(async () => {});
    expect(applyPreset).toHaveBeenCalledWith("preset-peer");
    expect(mutate).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith("runtime_ack_command", {
      commandId: "blocked-preset",
      outcome: "failed",
      detail: "Error: Close the open editor first.",
    });
    unmount();
  });

  it("refuses peer actions while installation owns the workbench", async () => {
    const settings = vi.fn();
    mocks.invoke.mockImplementation((name) =>
      Promise.resolve(
        name === "runtime_poll_command" ? { commandId: "busy-settings", action: "settings" } : null
      )
    );
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: false,
        stop: vi.fn(),
        start: vi.fn(),
        show: vi.fn(),
        actions: { settings },
        busy: true,
      })
    );
    await act(async () => {});
    expect(settings).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith(
      "runtime_ack_command",
      expect.objectContaining({ outcome: "failed" })
    );
    unmount();
  });

  it("reports a source action that already presented its own failure notice as refused", async () => {
    const selectSource = vi.fn().mockResolvedValue(false);
    mocks.invoke.mockImplementation((name) =>
      Promise.resolve(
        name === "runtime_poll_command"
          ? { commandId: "missing-source", action: "selectSource", payload: "removed-output" }
          : null
      )
    );
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: false,
        stop: vi.fn(),
        start: vi.fn(),
        show: vi.fn(),
        actions: { selectSource },
      })
    );
    await act(async () => {});
    expect(mocks.invoke).toHaveBeenCalledWith(
      "runtime_ack_command",
      expect.objectContaining({
        commandId: "missing-source",
        outcome: "failed",
      })
    );
    unmount();
  });

  it("passes a targeted source ID through the mailbox and reports a peer refusal", async () => {
    mocks.invoke.mockImplementation((name) => {
      if (name === "runtime_issue_commands")
        return Promise.resolve([{ instanceId: "peer", commandId: "source" }]);
      if (name === "runtime_wait_commands")
        return Promise.resolve([{ outcome: "failed", detail: "Device unavailable" }]);
      return Promise.resolve(null);
    });
    await expect(issueInstanceCommand("peer", "selectSource", "output-peer")).rejects.toThrow(
      "Device unavailable"
    );
    expect(mocks.invoke).toHaveBeenCalledWith(
      "runtime_issue_commands",
      expect.objectContaining({
        instanceIds: ["peer"],
        action: "selectSource",
        payload: "output-peer",
      })
    );
  });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.flush.mockResolvedValue(undefined);
  });

  afterEach(() => vi.useRealTimers());

  it("prepares a participant by stopping and flushing before acknowledgement", async () => {
    const stop = vi.fn().mockResolvedValue(undefined);
    const command = {
      commandId: "command-a",
      operationId: "operation-a",
      instanceId: "instance-a",
      action: "prepareGlobal",
    };
    mocks.invoke.mockImplementation((name) => {
      if (name === "runtime_poll_command") return Promise.resolve(command);
      return Promise.resolve();
    });
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: true,
        stop,
        start: vi.fn(),
        show: vi.fn(),
      })
    );

    await act(async () => {});

    expect(stop).toHaveBeenCalledTimes(1);
    expect(mocks.flush).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith("runtime_ack_command", {
      commandId: "command-a",
      outcome: "ready",
      detail: null,
    });
    unmount();
  });

  it("restores capture when the coordinator disappears after prepare", async () => {
    const stop = vi.fn().mockResolvedValue(undefined);
    const start = vi.fn().mockResolvedValue(undefined);
    const command = {
      commandId: "command-a",
      operationId: "operation-a",
      instanceId: "instance-a",
      action: "prepareGlobal",
    };
    let delivered = false;
    mocks.invoke.mockImplementation((name) => {
      if (name === "runtime_poll_command" && !delivered) {
        delivered = true;
        return Promise.resolve(command);
      }
      if (name === "runtime_poll_command") return Promise.resolve(null);
      return Promise.resolve();
    });
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: true,
        stop,
        start,
        show: vi.fn(),
      })
    );
    await act(async () => {});

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_250);
    });

    expect(stop).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("retains the recovery record when acknowledging a commit fails", async () => {
    const commands = [{ commandId: "prepare", operationId: "op", action: "prepareGlobal" }];
    const start = vi.fn().mockResolvedValue(undefined);
    mocks.invoke.mockImplementation(async (name, params) => {
      if (name === "runtime_poll_command") return commands.shift() ?? null;
      if (name === "runtime_commit_exit" && params.commandId === "commit")
        throw new Error("Unable to write acknowledgement");
    });
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: true,
        stop: vi.fn().mockResolvedValue(undefined),
        start,
        show: vi.fn(),
      })
    );
    await act(async () => {});
    commands.push({ commandId: "commit", operationId: "op", action: "commitGlobal" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    commands.push({ commandId: "abort", operationId: "op", action: "abortGlobal" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(mocks.exit).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledOnce();
    unmount();
  });

  it.each(["expired", "aborted"])(
    "clears a %s preparation if Live cannot resume",
    async (outcome) => {
      const commands = [{ commandId: "prepare", operationId: "op", action: "prepareGlobal" }];
      const start = vi.fn().mockRejectedValue(new Error("Source disconnected"));
      const settings = vi.fn();
      vi.spyOn(console, "warn").mockImplementationOnce(() => {});
      mocks.invoke.mockImplementation(async (name) =>
        name === "runtime_poll_command" ? (commands.shift() ?? null) : undefined
      );
      const { unmount } = renderHook(() =>
        useRuntimeCoordination({
          blockingEditors: [],
          running: true,
          stop: vi.fn().mockResolvedValue(undefined),
          start,
          show: vi.fn(),
          actions: { settings },
        })
      );
      await act(async () => {});
      if (outcome === "aborted")
        commands.push({ commandId: "abort", operationId: "op", action: "abortGlobal" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      commands.push({ commandId: "settings", operationId: "open-settings", action: "settings" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(start).toHaveBeenCalledOnce();
      expect(settings).toHaveBeenCalledOnce();
      vi.mocked(console.warn).mockRestore();
      unmount();
    }
  );

  it("refuses a peer's preparation while installing an update", async () => {
    const command = { commandId: "prepare", operationId: "op", action: "prepareGlobal" };
    const stop = vi.fn();
    mocks.invoke.mockImplementation(async (name) =>
      name === "runtime_poll_command" ? command : undefined
    );
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: true,
        busy: true,
        stop,
        start: vi.fn(),
        show: vi.fn(),
      })
    );
    await act(async () => {});
    expect(stop).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith("runtime_ack_command", {
      commandId: "prepare",
      outcome: "blocked",
      detail: "This workbench is installing an update.",
    });
    unmount();
  });

  it.each([false, true])(
    "refuses a commit with an open editor (preparation expired: %s)",
    async (expired) => {
      const commands = [
        { commandId: "prepare", operationId: "operation", action: "prepareGlobal" },
      ];
      mocks.invoke.mockImplementation(async (name) =>
        name === "runtime_poll_command" ? (commands.shift() ?? null) : undefined
      );
      const start = vi.fn().mockResolvedValue(undefined);
      const { rerender, unmount } = renderHook(
        ({ blockingEditors }) =>
          useRuntimeCoordination({
            running: true,
            blockingEditors,
            stop: vi.fn().mockResolvedValue(undefined),
            start,
            show: vi.fn(),
          }),
        { initialProps: { blockingEditors: [] } }
      );
      await act(async () => {});
      if (expired) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_250);
        });
        expect(start).toHaveBeenCalledOnce();
      }
      rerender({ blockingEditors: ["theme"] });
      commands.push({ commandId: "commit", operationId: "operation", action: "commitGlobal" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(mocks.exit).not.toHaveBeenCalled();
      expect(mocks.invoke).toHaveBeenCalledWith(
        "runtime_ack_command",
        expect.objectContaining({
          commandId: "commit",
          outcome: expired ? "failed" : "blocked",
        })
      );
      unmount();
    }
  );

  it("refuses a new prepare while recovery from an abandoned operation is pending", async () => {
    const stop = vi.fn().mockResolvedValue(undefined);
    const commands = [
      {
        commandId: "command-a",
        operationId: "operation-a",
        instanceId: "instance-a",
        action: "prepareGlobal",
      },
      {
        commandId: "command-b",
        operationId: "operation-b",
        instanceId: "instance-a",
        action: "prepareGlobal",
      },
    ];
    mocks.invoke.mockImplementation((name) => {
      if (name === "runtime_poll_command") return Promise.resolve(commands.shift() ?? null);
      return Promise.resolve();
    });
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: true,
        stop,
        start: vi.fn(),
        show: vi.fn(),
      })
    );
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(stop).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith("runtime_ack_command", {
      commandId: "command-b",
      outcome: "blocked",
      detail: "Another identity-wide operation is awaiting recovery.",
    });
    unmount();
  });

  it("shows a workbench whose open editor refuses a quit request", async () => {
    const stop = vi.fn().mockResolvedValue(undefined);
    const show = vi.fn().mockResolvedValue(undefined);
    const command = {
      commandId: "command-a",
      operationId: "quit-a",
      instanceId: "instance-a",
      action: "quitInstance",
    };
    mocks.invoke.mockImplementation((name) => {
      if (name === "runtime_poll_command") return Promise.resolve(command);
      return Promise.resolve();
    });
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: ["crash-report"],
        running: true,
        stop,
        start: vi.fn(),
        show,
      })
    );

    await act(async () => {});

    expect(show).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    expect(mocks.exit).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith("runtime_ack_command", {
      commandId: "command-a",
      outcome: "blocked",
      detail: "crash-report",
    });
    unmount();
  });

  it("refuses an identity-wide operation before issuing commands when this editor is open", async () => {
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: ["theme-editor"],
        running: false,
        stop: vi.fn(),
        start: vi.fn(),
        show: vi.fn(),
      })
    );

    await expect(prepareGlobalOperation()).rejects.toThrow("theme-editor");
    expect(mocks.invoke).not.toHaveBeenCalledWith("runtime_issue_commands", expect.anything());
    unmount();
  });

  it.each(["Live", "File"])(
    "leaves %s untouched when another Workbench is installing PLVS Firmware",
    async (mode) => {
      const stop = vi.fn(async () => {});
      const start = vi.fn(async () => {});
      const conflict = "PLVS Firmware installation is in progress.";
      mocks.invoke.mockImplementation(async (name, params) => {
        if (name === "runtime_begin_operation" || params?.action === "prepareGlobal") {
          throw new Error(conflict);
        }
        return null;
      });
      const { unmount } = renderHook(() =>
        useRuntimeCoordination({
          blockingEditors: [],
          running: mode === "Live",
          measurementBusy: true,
          stop,
          start,
          show: vi.fn(),
        })
      );

      await act(async () => {
        await expect(prepareGlobalOperation()).rejects.toThrow(conflict);
      });
      expect(stop).not.toHaveBeenCalled();
      expect(mocks.flush).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
      expect(mocks.invoke).not.toHaveBeenCalledWith("runtime_issue_commands", expect.anything());
      expect(mocks.invoke).not.toHaveBeenCalledWith("runtime_finish_operation", expect.anything());
      expect(mocks.exit).not.toHaveBeenCalled();
      unmount();
    }
  );

  it("releases admission if stopping fails, then lets the desktop updater prepare normally", async () => {
    let owner = null;
    mocks.invoke.mockImplementation(async (name, params) => {
      if (name === "runtime_poll_command") return null;
      if (name === "runtime_begin_operation") {
        expect(owner).toBeNull();
        owner = params.operationId;
        return;
      }
      expect(params.operationId).toBe(owner);
      if (name === "runtime_finish_operation") owner = null;
      if (name === "runtime_issue_commands") return [];
    });
    let failing = true;
    const stop = vi.fn(async () => {
      expect(owner).toEqual(expect.any(String));
      if (failing) throw new Error("Stop failed");
    });
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: true,
        busy: true, // The initiating desktop updater already displays its busy state.
        stop,
        start: vi.fn(),
        show: vi.fn(),
      })
    );
    await act(async () => {
      await expect(prepareGlobalOperation()).rejects.toThrow("Stop failed");
    });
    expect(owner).toBeNull();
    expect(mocks.flush).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalledWith("runtime_issue_commands", expect.anything());
    failing = false;
    await act(async () => {
      const operation = await prepareGlobalOperation();
      expect(owner).toBe(operation.id);
      await commitGlobalOperation(operation);
    });
    expect(owner).toBeNull();
    expect(stop).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("restores local capture without preparing peers when the local flush fails", async () => {
    const stop = vi.fn().mockResolvedValue(undefined);
    const start = vi.fn().mockResolvedValue(undefined);
    mocks.flush.mockRejectedValueOnce(new Error("disk full"));
    mocks.invoke.mockImplementation((name) => {
      if (name === "runtime_poll_command") return Promise.resolve(null);
      return Promise.resolve([]);
    });
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: true,
        stop,
        start,
        show: vi.fn(),
      })
    );

    await act(async () => {
      await expect(prepareGlobalOperation()).rejects.toThrow("disk full");
    });

    expect(stop).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).not.toHaveBeenCalledWith("runtime_issue_commands", expect.anything());
    const reserved = mocks.invoke.mock.calls.find(([name]) => name === "runtime_begin_operation");
    expect(reserved?.[1].operationId).toEqual(expect.any(String));
    expect(mocks.invoke).toHaveBeenCalledWith("runtime_finish_operation", reserved[1]);
    unmount();
  });

  it("restores local capture when peer preparation cannot be issued", async () => {
    const stop = vi.fn().mockResolvedValue(undefined);
    const start = vi.fn().mockResolvedValue(undefined);
    mocks.invoke.mockImplementation((name) => {
      if (name === "runtime_poll_command") return Promise.resolve(null);
      if (name === "runtime_issue_commands") return Promise.reject(new Error("coordinator lost"));
      return Promise.resolve();
    });
    const { unmount } = renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: true,
        stop,
        start,
        show: vi.fn(),
      })
    );

    await act(async () => {
      await expect(prepareGlobalOperation()).rejects.toThrow("coordinator lost");
    });

    expect(stop).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith("runtime_finish_operation", {
      operationId: expect.any(String),
    });
    unmount();
  });

  it("does not tell peers to close when the coordinator cannot flush its own state", async () => {
    mocks.flush.mockRejectedValueOnce(new Error("disk full"));
    mocks.invoke.mockResolvedValue([]);
    const operation = {
      id: "operation-a",
      issued: [{ instanceId: "instance-a" }],
      localWasRunning: false,
    };

    const onPeersClosing = vi.fn();
    await expect(commitGlobalOperation(operation, { onPeersClosing })).rejects.toThrow("disk full");
    expect(onPeersClosing).not.toHaveBeenCalled();

    expect(mocks.invoke).not.toHaveBeenCalledWith(
      "runtime_issue_commands",
      expect.objectContaining({ action: "commitGlobal" })
    );
    expect(mocks.invoke).not.toHaveBeenCalledWith("runtime_finish_operation", {
      operationId: "operation-a",
    });
  });

  it("refuses to close a prepared peer that started measuring again", async () => {
    const commands = [{ commandId: "prepare", operationId: "op", action: "prepareGlobal" }];
    const start = vi.fn();
    mocks.invoke.mockImplementation(async (name) =>
      name === "runtime_poll_command" ? (commands.shift() ?? null) : undefined
    );
    const { rerender } = renderHook(
      ({ measurementBusy }) =>
        useRuntimeCoordination({
          running: true,
          measurementBusy,
          blockingEditors: [],
          stop: vi.fn(async () => {}),
          start,
          show: vi.fn(),
        }),
      { initialProps: { measurementBusy: false } }
    );
    await act(async () => {});
    expect(mocks.invoke).toHaveBeenCalledWith(
      "runtime_ack_command",
      expect.objectContaining({
        commandId: "prepare",
        outcome: "ready",
      })
    );

    rerender({ measurementBusy: true });
    commands.push({ commandId: "commit", operationId: "op", action: "commitGlobal" });
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(mocks.exit).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith(
      "runtime_ack_command",
      expect.objectContaining({
        commandId: "commit",
        outcome: "blocked",
        detail: expect.stringContaining("Measurement resumed"),
      })
    );

    commands.push({ commandId: "abort", operationId: "op", action: "abortGlobal" });
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(start).not.toHaveBeenCalled();
  });

  it("reports that peers may have closed when delivery to a later peer fails", async () => {
    mocks.invoke.mockImplementation(async (name, params) => {
      if (name === "runtime_poll_command") return null;
      if (name === "runtime_issue_commands" && params.instanceIds[0] === "first") {
        return [{ instanceId: "first", commandId: "commit-first" }];
      }
      throw new Error("Second peer disappeared");
    });
    renderHook(() =>
      useRuntimeCoordination({
        running: false,
        blockingEditors: [],
        stop: vi.fn(),
        start: vi.fn(),
        show: vi.fn(),
      })
    );
    const onPeersClosing = vi.fn();
    const operation = { id: "op", issued: [{ instanceId: "first" }, { instanceId: "second" }] };
    await expect(commitGlobalOperation(operation, { onPeersClosing })).rejects.toThrow(
      "Second peer disappeared"
    );
    expect(onPeersClosing).toHaveBeenCalledOnce();
  });

  it("aborts Quit PLVS if the initiating workbench opens an editor before peers commit", async () => {
    mocks.invoke.mockImplementation(async (name, params) => {
      if (name === "runtime_poll_command") return null;
      if (name === "runtime_issue_commands" && params.action === "prepareGlobal") {
        return [{ instanceId: "peer", commandId: "prepare" }];
      }
      if (name === "runtime_wait_commands") return [{ outcome: "ready" }];
      return [];
    });
    const start = vi.fn(async () => {});
    const { rerender } = renderHook(
      ({ blockingEditors }) =>
        useRuntimeCoordination({
          blockingEditors,
          running: true,
          stop: async () => {},
          start,
          show: vi.fn(),
        }),
      { initialProps: { blockingEditors: [] } }
    );
    const operation = await prepareGlobalOperation();
    rerender({ blockingEditors: ["theme-editor"] });
    await expect(quitPreparedInstances(operation)).rejects.toThrow("theme-editor");
    expect(mocks.exit).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      "runtime_issue_commands",
      expect.objectContaining({ action: "commitGlobal" })
    );
    expect(mocks.invoke).toHaveBeenCalledWith(
      "runtime_issue_commands",
      expect.objectContaining({ action: "abortGlobal", instanceIds: ["peer"] })
    );
    expect(start).toHaveBeenCalledOnce();
  });

  it("keeps capture running while a remote quit decision is pending", async () => {
    const command = { commandId: "quit-probe", operationId: "quit", action: "quitInstance" };
    const start = vi.fn(async () => {}),
      stop = vi.fn(async () => {}),
      requestQuit = vi.fn(async () => true);
    mocks.invoke.mockImplementation(async (name) => {
      if (name === "runtime_poll_command") return command;
    });
    renderHook(() =>
      useRuntimeCoordination({
        blockingEditors: [],
        running: true,
        stop,
        actions: { requestQuit },
        start,
        show: vi.fn(),
      })
    );
    await act(async () => {});

    expect(mocks.exit).not.toHaveBeenCalled();
    expect(requestQuit).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith("runtime_ack_command", {
      commandId: command.commandId,
      outcome: "completed",
      detail: null,
    });
  });
});
