/** @vitest-environment jsdom */
// Dedicated file, not the main AppSettingsOverlays.test.jsx: that file mocks SettingsPanel at
// module scope for its own tests, which would only prove props reach a fake div here. This file
// renders the real SettingsPanel end to end -- settingsStore -> useSettings -> AppSettingsOverlays
// -> SettingsPanel's actual "Dialogue Detector" select -- so a typo'd prop name anywhere on that
// path fails this test.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppSettingsOverlays } from "./AppSettingsOverlays.jsx";
import { useSettings } from "../hooks/useSettings.js";
import { settingsStore } from "../persistence/index.js";

function Harness() {
  const settings = useSettings();
  const updateControls = {
    updateInfo: null,
    refreshUpdateCheck: vi.fn(),
    openDetails: vi.fn(),
  };
  return (
    <>
      {/* useSettings() starts closed; this test-only trigger opens it, standing in for whatever
          toolbar button App.jsx normally wires to setSettingsOpen. */}
      <button type="button" onClick={() => settings.setSettingsOpen(true)}>
        Open settings (test)
      </button>
      <AppSettingsOverlays
        settings={settings}
        updateControls={updateControls}
        appVersion="0.0.0"
        crashReportSetting={{ enabled: true, busy: false, error: "", setEnabled: vi.fn() }}
        crashReporting={{ pendingReport: null, dismissPending: vi.fn() }}
        loudnessProfile={undefined}
        presets={undefined}
      />
    </>
  );
}

function renderHarness() {
  const view = render(<Harness />);
  // The panel only renders its rows while open.
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Open settings (test)" }));
  });
  return view;
}

describe("AppSettingsOverlays: Dialogue Detection round trip through the real panel", () => {
  beforeEach(() => {
    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  });

  afterEach(() => {
    settingsStore.reset();
    localStorage.clear();
  });

  it("defaults Live on and keeps the detector selectable when Live is off", async () => {
    settingsStore.patch({ fileDialogueDetection: true });
    renderHarness();
    const toggle = await screen.findByLabelText("live dialogue detection");
    expect(toggle).toMatchObject({ checked: true });
    fireEvent.click(toggle);
    expect(settingsStore.read()).toMatchObject({
      liveDialogueDetection: false,
      fileDialogueDetection: true,
    });
    expect(toggle).toMatchObject({ checked: false });
    fireEvent.click(screen.getByLabelText("dialogue detector"));
    fireEvent.click(screen.getByText("Silero VAD"));
    expect(settingsStore.read()).toMatchObject({
      liveDialogueDetection: false,
      dialogueVadEngine: "silero",
    });
  });

  it("reads a stored engine into the select and persists a new choice back to settingsStore", async () => {
    settingsStore.patch({ dialogueVadEngine: "firered" });
    renderHarness();

    await waitFor(() => {
      expect(screen.getByLabelText("dialogue detector")).toBeTruthy();
    });
    expect(screen.getByLabelText("dialogue detector").textContent).toBe("FireRedVAD");

    fireEvent.click(screen.getByLabelText("dialogue detector"));
    fireEvent.click(screen.getByText("Silero VAD"));

    await waitFor(() => {
      expect(settingsStore.read().dialogueVadEngine).toBe("silero");
    });
    expect(screen.getByLabelText("dialogue detector").textContent).toBe("Silero VAD");
  });
});
