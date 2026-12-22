/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { UpdateDialog } from "./UpdateDialog.jsx";

// React.lazy caches the resolved Markdown component. Exercise its first render
// in a separate module environment regardless of the other dialog tests' order.
it("renders the version and actions while loading Markdown, then shows formatted notes", async () => {
  render(
    <UpdateDialog
      open
      currentVersion="0.9.4"
      installStatus="idle"
      onConfirm={vi.fn()}
      onCancel={vi.fn()}
      onRestart={vi.fn()}
      openExternalUrl={vi.fn()}
      targetVersion="1.2.3"
      releaseNotes={"### Fixed\n- Safer updates\n\n<span data-unsafe>unsafe</span>"}
    />
  );

  expect(screen.getByRole("dialog", { name: "What’s New in v1.2.3" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Loading release notes…");
  expect(screen.getByRole("button", { name: "Update and Restart" })).toBeTruthy();
  expect(await screen.findByRole("heading", { name: "Fixed" })).toBeTruthy();
  expect(screen.getByText("Safer updates")).toBeTruthy();
  expect(screen.getByRole("dialog").querySelector("[data-unsafe]")).toBeNull();
});
