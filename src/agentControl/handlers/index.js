import { firmwareHandlers } from "./firmware.js";
import { desktopHandlers } from "./desktop.js";
import { displayHandlers } from "./display.js";
import { developmentFixtureHandlers } from "./developmentFixture.js";
import { developmentPerformanceHandlers } from "./developmentPerformance.js";
import { developmentUpdateHandlers } from "./developmentUpdate.js";
import { mcpHandlers } from "./mcp.js";
import { editorDraftHandlers } from "./editorDraft.js";
import { visualHandlers } from "./visual.js";
import { uiHandlers } from "./ui.js";
import { measurementHandlers } from "./measurement.js";
import { configHandlers } from "./config.js";
import { libraryTransferHandlers } from "./libraryTransfer.js";
import { presetHandlers } from "./preset.js";
import { loudnessProfileHandlers } from "./loudnessProfile.js";
import { themeHandlers } from "./theme.js";
import { dockHandlers } from "./dock.js";
import { deviceHandlers } from "./device.js";
import { mixHandlers } from "./mix.js";
import { transportHandlers } from "./transport.js";
import { workspaceLayoutHandlers } from "./workspaceLayout.js";
import { panelHandlers } from "./panel.js";
import { axisHandlers } from "./axis.js";
import { viewHandlers } from "./view.js";
import { settingsHandlers } from "./settings.js";
import { moduleHandlers } from "./module.js";
import { appHandlers } from "./app.js";
import { windowHandlers } from "./window.js";
import { trayHandlers } from "./tray.js";
import { workbenchHandlers } from "./workbench.js";
import { updateHandlers } from "./update.js";
import { pointerHandlers } from "./pointer.js";
import { gestureHandlers } from "./gestures.js";
/**
 * Every wire method a running app serves, mapped to its handler.
 *
 * @type {Readonly<Record<string, import("../bridge/types.js").HandlerEntry>>}
 */
export const METHOD_TABLE = Object.freeze({
  ...appHandlers,
  ...firmwareHandlers,
  ...desktopHandlers,
  ...displayHandlers,
  ...moduleHandlers,
  ...settingsHandlers,
  ...viewHandlers,
  ...axisHandlers,
  ...panelHandlers,
  ...workspaceLayoutHandlers,
  ...transportHandlers,
  ...deviceHandlers,
  ...mixHandlers,
  ...dockHandlers,
  ...themeHandlers,
  ...loudnessProfileHandlers,
  ...presetHandlers,
  ...libraryTransferHandlers,
  ...configHandlers,
  ...measurementHandlers,
  ...uiHandlers,
  ...windowHandlers,
  ...workbenchHandlers,
  ...trayHandlers,
  ...updateHandlers,
  ...pointerHandlers,
  ...gestureHandlers,
  ...visualHandlers,
  ...editorDraftHandlers,
  ...developmentFixtureHandlers,
  ...developmentPerformanceHandlers,
  ...developmentUpdateHandlers,
  ...mcpHandlers,
});
