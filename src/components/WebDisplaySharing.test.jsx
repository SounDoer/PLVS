/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import qr from "qrcode";
import { hoverForTip, tabForTip } from "@/testing/dwell.js";
import { WebDisplaySharing } from "./WebDisplaySharing.jsx";
import { observeWebDisplay, webDisplaySharing } from "../ipc/webDisplayProbe.js";
import { writeClipboardText } from "../ipc/clipboard.js";

vi.mock("../ipc/webDisplayProbe.js", () => ({
  observeWebDisplay: vi.fn(),
  webDisplaySharing: vi.fn(),
}));
vi.mock("../ipc/clipboard.js", () => ({ writeClipboardText: vi.fn() }));
vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn(async (link) => "data:image/png;base64," + btoa(link)) },
}));

const url = "http://192.168.1.44:8392/#" + "1".repeat(32);
const sharing = { running: true, url };
const stopped = { running: false, url: null };
const toggle = () => screen.getByRole("switch", { name: "web display" });
const showCode = () => fireEvent.click(screen.getByRole("button", { name: "web display qr code" }));
const copy = () => screen.getByRole("button", { name: "copy web display link" });

function setup(initial = stopped) {
  const dispose = vi.fn();
  let notify;
  vi.mocked(observeWebDisplay).mockImplementation((update) => {
    notify = update;
    update(initial);
    return dispose;
  });
  const root = render(<WebDisplaySharing />);
  return { root, dispose, update: (status) => act(() => notify(status)) };
}
afterEach(() => vi.clearAllMocks());

it("discloses access and encryption in tips and starts only on an explicit toggle", async () => {
  const { root, dispose } = setup();
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(screen.queryByText(/unencrypted/i)).toBeNull();
  const help = screen.getByRole("button", { name: /^Web Display help/ });
  hoverForTip(help);
  expect(screen.getByRole("tooltip").textContent).toContain("all tabs and visible history");
  fireEvent.pointerLeave(help);
  tabForTip(toggle());
  expect(screen.getByRole("tooltip").textContent).toMatch(/unencrypted.*trusted network/i);
  expect(webDisplaySharing).not.toHaveBeenCalled();
  vi.mocked(webDisplaySharing).mockResolvedValueOnce(sharing).mockResolvedValueOnce(stopped);
  fireEvent.click(toggle());
  await screen.findByRole("switch", { checked: true });
  expect(webDisplaySharing).toHaveBeenCalledWith("start");
  expect(screen.queryByText(url)).toBeNull();
  expect(qr.toDataURL).not.toHaveBeenCalled();
  fireEvent.click(copy());
  await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith(url));
  showCode();
  const code = await screen.findByAltText("Web Display QR code");
  expect(code.getAttribute("src")).toContain(btoa(url));
  expect(root.container.contains(code)).toBe(false);
  fireEvent.click(toggle());
  await screen.findByRole("switch", { checked: false });
  expect(webDisplaySharing).toHaveBeenLastCalledWith("stop");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "copy web display link" })).toBeNull();
  root.unmount();
  expect(dispose).toHaveBeenCalledOnce();
});

it("dismisses only the popover and drops an obsolete invitation immediately", async () => {
  const { update } = setup(sharing);
  showCode();
  await screen.findByRole("img");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  showCode();
  await screen.findByRole("img");
  showCode();
  expect(screen.queryByRole("dialog")).toBeNull();
  showCode();
  await screen.findByRole("img");
  const replacement = url.replace(/1{32}$/, "2".repeat(32));
  update({ running: true, url: replacement });
  expect(screen.queryByRole("dialog")).toBeNull();
  showCode();
  expect((await screen.findByRole("img")).getAttribute("src")).toContain(btoa(replacement));
  update(stopped);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(webDisplaySharing).not.toHaveBeenCalled();
});

it("leaves the setting off on failure and hides it in unavailable builds", async () => {
  const { update } = setup();
  vi.mocked(webDisplaySharing).mockRejectedValueOnce("No private network.");
  fireEvent.click(toggle());
  expect((await screen.findByRole("alert")).textContent).toBe("No private network.");
  expect(screen.getByRole("switch", { checked: false })).toBe(toggle());
  update({ ...stopped, available: false });
  expect(screen.queryByText("Web Display")).toBeNull();
});

it("keeps copying available if QR generation fails", async () => {
  setup(sharing);
  vi.mocked(qr.toDataURL).mockRejectedValueOnce(new Error());
  showCode();
  expect((await screen.findByRole("alert")).textContent).toMatch(/copy the link/i);
  fireEvent.click(copy());
  await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith(url));
  expect(webDisplaySharing).not.toHaveBeenCalled();
});
