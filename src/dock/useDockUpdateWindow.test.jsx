/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { testDockWindow } from "../testing/dockWindow.js";
import { useDockUpdateWindow } from "./useDockUpdateWindow.js";

const { mock, options } = testDockWindow("update", useDockUpdateWindow);

it("resizes the native host when the same setup or details changes Interface Size", async () => {
  const { rerender } = renderHook((props) => useDockUpdateWindow(props), {
    initialProps: { ...options, payload: { key: "setup", kind: "setup", interfaceSize: "small" } },
  });
  await waitFor(() =>
    expect(mock.invoke).toHaveBeenCalledWith(
      "set_dock_update_window",
      expect.objectContaining({ contentWidth: 312 })
    )
  );
  rerender({ ...options, payload: { key: "setup", kind: "setup", interfaceSize: "extra-large" } });
  await waitFor(() =>
    expect(mock.invoke).toHaveBeenLastCalledWith(
      "set_dock_update_window",
      expect.objectContaining({ contentWidth: 432 })
    )
  );
  rerender({
    ...options,
    payload: { key: "details:a", kind: "details", interfaceSize: "extra-large" },
  });
  await waitFor(() =>
    expect(mock.invoke).toHaveBeenLastCalledWith(
      "set_dock_update_window",
      expect.objectContaining({ contentWidth: 720 })
    )
  );
  rerender({ ...options, payload: { key: "details:a", kind: "details", interfaceSize: "small" } });
  await waitFor(() =>
    expect(mock.invoke).toHaveBeenLastCalledWith(
      "set_dock_update_window",
      expect.objectContaining({ contentWidth: 520 })
    )
  );
});

it("requires a shown native window for this review key", async () => {
  mock.invoke.mockImplementation(async (name, params) =>
    name === "set_dock_update_window" && params.visible ? { width: 300, height: 200 } : null
  );
  const props = { ...options, active: true, payload: { key: "firmware:1", reviewId: "first" } };
  const { result, rerender } = renderHook((p) => useDockUpdateWindow(p), { initialProps: props });
  const ready = (reviewId) =>
    act(() =>
      mock.action.mock.calls[0][0]({
        surface: "dock-update",
        type: "update-ready",
        payload: { key: "firmware:1", reviewId },
      })
    );
  expect(result.current.presented).toBe(false);
  ready("first");
  await waitFor(() => expect(result.current.presented).toBe(true));
  rerender({ ...props, active: false });
  expect(result.current.presented).toBe(false);
  await act(async () => rerender({ ...props, payload: { key: "firmware:1", reviewId: "second" } }));
  ready("first");
  expect(result.current.presented).toBe(false);
  ready("second");
  await waitFor(() => expect(result.current.presented).toBe(true));
  rerender({ ...props, payload: { key: "firmware:2", reviewId: "third" } });
  expect(result.current.presented).toBe(false);
});
