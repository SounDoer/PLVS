/** @vitest-environment jsdom */
import { tabForTip } from "@/testing/dwell.js";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { FeedbackDialog } from "./FeedbackDialog.jsx";
import { BlockingEditorsProvider, useBlockingEditors } from "../hooks/BlockingEditorsContext.jsx";

const { openExternalUrl, readFeedbackDiagnostics } = vi.hoisted(() => ({
  openExternalUrl: vi.fn(),
  readFeedbackDiagnostics: vi.fn(),
}));

vi.mock("@/lib/feedback.js", () => ({
  submitFeedback: vi.fn(),
}));
vi.mock("../ipc/commands.js", () => ({ readFeedbackDiagnostics }));
vi.mock("../ipc/openExternal.js", () => ({
  openExternalUrl,
  PRIVACY_POLICY_URL: "https://plvs.soundoer.com/privacy/",
}));

import { submitFeedback } from "@/lib/feedback.js";

afterEach(() => {
  vi.clearAllMocks();
});

describe("FeedbackDialog", () => {
  it("registers as a blocking editor and reports only whether a draft exists", () => {
    const observations = [];
    function Observer() {
      observations.push(useBlockingEditors().activeBlockingEditors);
      return null;
    }
    const onDirtyChange = vi.fn();
    render(
      <BlockingEditorsProvider>
        <FeedbackDialog onClose={vi.fn()} onDirtyChange={onDirtyChange} />
        <Observer />
      </BlockingEditorsProvider>
    );

    expect(observations.at(-1)).toEqual(["feedback"]);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "unsent draft" },
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  });

  it("cancels without reading diagnostics or submitting", () => {
    const onClose = vi.fn();
    render(<FeedbackDialog onClose={onClose} />);
    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "unsent draft" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(readFeedbackDiagnostics).not.toHaveBeenCalled();
    expect(submitFeedback).not.toHaveBeenCalled();
  });
  it("opens the Privacy Policy from the submission surface", () => {
    render(<FeedbackDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Privacy Policy" }));
    expect(openExternalUrl).toHaveBeenCalledWith("https://plvs.soundoer.com/privacy/");
  });

  it("disables submit until content is entered", () => {
    render(<FeedbackDialog onClose={vi.fn()} />);
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("attach diagnostics")).checked
    ).toBe(false);
    const help = screen.getByRole("button", { name: /Attach Diagnostics help/i });
    expect(screen.queryByRole("tooltip")).toBeNull();
    tabForTip(help);
    expect(screen.getByRole("tooltip").textContent).toMatch(
      /recent Dock operations, and up to 500 log lines/i
    );
    expect(screen.getByRole("tooltip").textContent).toContain("Hardware Display");
    fireEvent.click(help);
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("attach diagnostics")).checked
    ).toBe(false);
    expect(
      /** @type {HTMLButtonElement} */ (screen.getByRole("button", { name: "Send" })).disabled
    ).toBe(true);
    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "Great app!" },
    });
    expect(
      /** @type {HTMLButtonElement} */ (screen.getByRole("button", { name: "Send" })).disabled
    ).toBe(false);
  });

  it("blocks submit and shows an inline error for a malformed email", () => {
    render(<FeedbackDialog onClose={vi.fn()} />);
    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "Great app!" },
    });
    fireEvent.input(screen.getByLabelText("Your email (optional)"), {
      target: { value: "nope" },
    });
    fireEvent.blur(screen.getByLabelText("Your email (optional)"));
    expect(screen.getByText("Enter a valid email or leave it blank.")).toBeTruthy();
    expect(
      /** @type {HTMLButtonElement} */ (screen.getByRole("button", { name: "Send" })).disabled
    ).toBe(true);
  });

  it("submits content and email, shows success, and closes after a delay", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(submitFeedback).mockResolvedValue(true);
    const onClose = vi.fn();
    render(<FeedbackDialog onClose={onClose} />);

    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "Great app!" },
    });
    fireEvent.input(screen.getByLabelText("Your email (optional)"), {
      target: { value: "a@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(submitFeedback).toHaveBeenCalledWith({
        content: "Great app!",
        email: "a@example.com",
      })
    );
    expect(readFeedbackDiagnostics).not.toHaveBeenCalled();
    expect(await screen.findByText("Thanks! Feedback sent.")).toBeTruthy();

    vi.advanceTimersByTime(2000);
    expect(onClose).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("reads and attaches diagnostics only after the user opts in", async () => {
    const diagnostics = {
      schemaVersion: 1,
      app: { version: "0.15.4", os: "windows", arch: "x86_64" },
      logs: ["last line"],
    };
    /** @type {(value: any) => void} */
    let resolveDiagnostics;
    readFeedbackDiagnostics.mockReturnValue(
      new Promise((resolve) => {
        resolveDiagnostics = resolve;
      })
    );
    vi.mocked(submitFeedback).mockResolvedValue(false);
    render(<FeedbackDialog onClose={vi.fn()} />);
    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "Great app!" },
    });
    fireEvent.click(screen.getByLabelText("attach diagnostics"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(
      /** @type {HTMLButtonElement} */ (screen.getByRole("button", { name: "Preparing..." }))
        .disabled
    ).toBe(true);
    resolveDiagnostics(diagnostics);
    await waitFor(() =>
      expect(submitFeedback).toHaveBeenCalledWith({
        content: "Great app!",
        email: undefined,
        diagnostics,
      })
    );
  });

  it("does not send a falsely checked request when diagnostics fail and allows retry", async () => {
    readFeedbackDiagnostics
      .mockRejectedValueOnce(new Error("diagnostics unavailable"))
      .mockResolvedValueOnce({
        schemaVersion: 1,
        app: { version: "0.15.4", os: "windows", arch: "x86_64" },
        logs: [],
      });
    vi.mocked(submitFeedback).mockResolvedValue(false);
    render(<FeedbackDialog onClose={vi.fn()} />);
    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "Great app!" },
    });
    fireEvent.click(screen.getByLabelText("attach diagnostics"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText("Could not prepare diagnostics. Nothing was sent.")
    ).toBeTruthy();
    expect(submitFeedback).not.toHaveBeenCalled();
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("attach diagnostics")).checked
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(readFeedbackDiagnostics).toHaveBeenCalledTimes(2));
    expect(submitFeedback).toHaveBeenCalledTimes(1);
  });

  it("shows a failure message and preserves input when the request fails", async () => {
    vi.mocked(submitFeedback).mockResolvedValue(false);
    render(<FeedbackDialog onClose={vi.fn()} />);

    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "Great app!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText("Feedback delivery could not be confirmed. You can try again.")
    ).toBeTruthy();
    expect(/** @type {HTMLInputElement} */ (screen.getByLabelText("Feedback content")).value).toBe(
      "Great app!"
    );
  });

  it("previews locally and sends exactly the reviewed partial snapshot", async () => {
    const diagnostics = {
      schemaVersion: 2,
      native: { status: "timeout" },
      logs: { status: "empty", lines: [] },
    };
    readFeedbackDiagnostics.mockResolvedValueOnce(diagnostics);
    vi.mocked(submitFeedback).mockResolvedValue(false);
    render(<FeedbackDialog onClose={vi.fn()} />);
    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "Dock vanished" },
    });
    fireEvent.click(screen.getByLabelText("attach diagnostics"));
    fireEvent.click(screen.getByRole("button", { name: "View Diagnostics" }));
    expect((await screen.findByLabelText("diagnostics preview")).textContent).toContain(
      '"timeout"'
    );
    expect(submitFeedback).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(submitFeedback).toHaveBeenCalledWith({
        content: "Dock vanished",
        email: undefined,
        diagnostics,
      })
    );
    expect(readFeedbackDiagnostics).toHaveBeenCalledTimes(1);
  });

  it("only sends the refreshed hardware snapshot reviewed in the existing attachment", async () => {
    const disconnected = {
      schemaVersion: 2,
      hardwareDisplay: {
        connection: { state: "disconnected" },
        device: { model: "guition-jc1060p470c-i-w-y-lcd2", firmware: "0.1.0" },
        compatibility: { capabilities: { firmwareProtocol: null } },
      },
    };
    const refreshed = {
      schemaVersion: 2,
      hardwareDisplay: {
        connection: { state: "connected", reconnectCount: 1 },
        update: {
          lastOutcome: "failed",
          failureStage: "verify",
          failureCode: "verificationFailed",
        },
        stability: { uptimeMs: null, memory: null },
      },
    };
    /** @type {(value: typeof refreshed) => void} */
    let finishRefresh;
    readFeedbackDiagnostics.mockResolvedValueOnce(disconnected).mockReturnValueOnce(
      new Promise((resolve) => {
        finishRefresh = resolve;
      })
    );
    vi.mocked(submitFeedback).mockResolvedValue(false);
    render(<FeedbackDialog onClose={vi.fn()} />);
    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "Update failed" },
    });
    fireEvent.click(screen.getByLabelText("attach diagnostics"));
    fireEvent.click(screen.getByRole("button", { name: "View Diagnostics" }));
    const preview = await screen.findByLabelText("diagnostics preview");
    expect(JSON.parse(preview.textContent)).toEqual(disconnected);
    fireEvent.click(screen.getByRole("button", { name: "Refresh Diagnostics" }));
    const pending = screen.getByRole("button", { name: "Preparing..." });
    expect(pending.hasAttribute("disabled")).toBe(true);
    fireEvent.click(pending);
    expect(submitFeedback).not.toHaveBeenCalled();
    finishRefresh(refreshed);
    await waitFor(() =>
      expect(JSON.parse(screen.getByLabelText("diagnostics preview").textContent)).toEqual(
        refreshed
      )
    );
    expect(submitFeedback).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(submitFeedback).toHaveBeenCalledWith({
        content: "Update failed",
        email: undefined,
        diagnostics: refreshed,
      })
    );
    expect(readFeedbackDiagnostics).toHaveBeenCalledTimes(2);
  });

  it("does not attach a previously previewed snapshot after opting out", async () => {
    readFeedbackDiagnostics.mockResolvedValueOnce({ schemaVersion: 2 });
    vi.mocked(submitFeedback).mockResolvedValue(false);
    render(<FeedbackDialog onClose={vi.fn()} />);
    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "Dock vanished" },
    });
    fireEvent.click(screen.getByLabelText("attach diagnostics"));
    fireEvent.click(screen.getByRole("button", { name: "View Diagnostics" }));
    await screen.findByLabelText("diagnostics preview");
    fireEvent.click(screen.getByLabelText("attach diagnostics"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(submitFeedback).toHaveBeenCalledWith({ content: "Dock vanished", email: undefined })
    );
  });

  it("does not send after the feedback editor unmounts during collection", async () => {
    /** @type {(value: any) => void} */
    let resolve;
    readFeedbackDiagnostics.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      })
    );
    const view = render(<FeedbackDialog onClose={vi.fn()} />);
    fireEvent.input(screen.getByLabelText("Feedback content"), {
      target: { value: "Dock vanished" },
    });
    fireEvent.click(screen.getByLabelText("attach diagnostics"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    view.unmount();
    resolve({ schemaVersion: 2 });
    await Promise.resolve();
    await Promise.resolve();
    expect(submitFeedback).not.toHaveBeenCalled();
  });
});
