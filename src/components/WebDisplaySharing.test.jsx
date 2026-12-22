/** @vitest-environment jsdom */
import { act, fireEvent, render, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WebDisplaySharing } from "./WebDisplaySharing.jsx";
import { observeWebDisplay, webDisplaySharing } from "../ipc/webDisplayProbe.js";
import { writeClipboardText } from "../ipc/clipboard.js";

vi.mock("../ipc/webDisplayProbe.js", () => ({
  observeWebDisplay: vi.fn(),
  webDisplaySharing: vi.fn(),
}));
vi.mock("../ipc/clipboard.js", () => ({ writeClipboardText: vi.fn() }));
vi.mock("qrcode", () => ({
  default: { toDataURL: async (link) => "data:image/png;base64," + btoa(link) },
}));

it("only starts explicitly, warns before sharing and removes both the link and QR on stop", async () => {
  const url = "http://192.168.1.44:8392/#" + "1".repeat(32);
  const dispose = vi.fn();
  let notify;
  vi.mocked(observeWebDisplay).mockImplementation((update) => {
    notify = update;
    update({ running: false, url: null });
    return dispose;
  });
  vi.mocked(webDisplaySharing)
    .mockResolvedValueOnce({ running: true, url })
    .mockResolvedValueOnce({ running: false, url: null });
  const root = render(<WebDisplaySharing />);
  const view = within(root.container);
  expect(view.getByText(/Sharing is unencrypted/)).toBeTruthy();
  expect(webDisplaySharing).not.toHaveBeenCalled();
  fireEvent.click(view.getByText("Share Display"));
  const code = await view.findByAltText("Web Display QR code");
  expect(code.getAttribute("src")).toContain(btoa(url));
  expect(webDisplaySharing).toHaveBeenCalledWith("start");
  fireEvent.click(view.getByLabelText("copy web display link"));
  expect(writeClipboardText).toHaveBeenCalledWith(url);
  fireEvent.click(view.getByText("Stop Sharing"));
  await view.findByText("Share Display");
  expect(webDisplaySharing).toHaveBeenLastCalledWith("stop");
  expect(view.queryByText(url)).toBeNull();
  expect(view.queryByAltText("Web Display QR code")).toBeNull();
  act(() => notify({ running: true, url }));
  expect(view.getByText(url)).toBeTruthy();
  root.unmount();
  expect(dispose).toHaveBeenCalled();
});
