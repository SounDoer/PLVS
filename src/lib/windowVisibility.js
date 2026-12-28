export async function hideAppWindow({ docked, window, suspendDock }) {
  if (docked) {
    await suspendDock();
    return;
  }
  await window.hide();
  await window.setSkipTaskbar(true);
}

export async function toggleAppWindow({ docked, window, suspendDock, resumeDock }) {
  const visible = await window.isVisible();
  if (visible) await hideAppWindow({ docked, window, suspendDock });
  else await revealWindow({ docked, window, resumeDock }, visible);
}

/**
 * A tray click brings a covered window forward. Hiding it there would change nothing on screen.
 * Every other state keeps the plain toggle.
 */
export async function trayClickRaises({ docked, window, isCovered }) {
  if (docked || !(await window.isVisible())) return false;
  try {
    return await isCovered();
  } catch (error) {
    console.warn("Unable to check whether the window is covered", error);
    return false;
  }
}

async function revealWindow({ docked, window, resumeDock }, visible) {
  if (docked) {
    if (!visible) await resumeDock();
    return;
  }
  // Restore taskbar presence before showing a hidden window so a failed restore can be retried.
  await window.setSkipTaskbar(false);
  if (visible) await window.unminimize();
  else await window.show();
  await window.setFocus();
}

// Brings an already visible normal window forward and resumes a suspended Dock.
export async function showAppWindow(options) {
  await revealWindow(options, await options.window.isVisible());
}
