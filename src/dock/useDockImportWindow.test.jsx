/** @vitest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { testDockWindow } from "../testing/dockWindow.js";
import { useDockImportWindow } from "./useDockImportWindow.js";

const { mock, options } = testDockWindow("import", useDockImportWindow);

it("resizes the native import host when Interface Size changes without changing the review", async () => {
  const { rerender } = renderHook((props) => useDockImportWindow(props), {
    initialProps: { ...options, payload: { key: "review:a", interfaceSize: "small" } },
  });
  await waitFor(() =>
    expect(mock.invoke).toHaveBeenCalledWith(
      "set_dock_import_window",
      expect.objectContaining({ contentWidth: 384 })
    )
  );
  rerender({ ...options, payload: { key: "review:a", interfaceSize: "extra-large" } });
  await waitFor(() =>
    expect(mock.invoke).toHaveBeenLastCalledWith(
      "set_dock_import_window",
      expect.objectContaining({ contentWidth: 576 })
    )
  );
});
