import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";

export const MEDIA_EXTENSIONS = [
  "wav",
  "aiff",
  "aif",
  "flac",
  "mp3",
  "m4a",
  "aac",
  "ogg",
  "opus",
  "mp4",
  "m4v",
  "mov",
  "mkv",
  "webm",
  "avi",
  "ts",
  "m2ts",
  "wmv",
];
const PROFILE_EXTENSIONS = ["plvsconfig"];
const SHARED_ITEM_EXTENSIONS = ["plvsloudness", "plvspreset", "plvstheme"];
const REPORT_FILTERS = {
  json: { name: "PLVS Report", extensions: ["json"] },
  markdown: { name: "PLVS Report (Markdown)", extensions: ["md"] },
  csv: { name: "File Statistics (CSV)", extensions: ["csv"] },
};

/** @returns {Promise<string | string[] | null>} Selected paths, or null if the user cancelled. */
export async function pickMediaFile() {
  const selected = await open({
    multiple: true,
    directory: false,
    filters: [{ name: "Media", extensions: MEDIA_EXTENSIONS }],
  });
  return typeof selected === "string" || Array.isArray(selected) ? selected : null;
}

/** @returns {Promise<string | null>} Absolute path, or null if the user cancelled. */
export async function pickConfigurationProfileFile() {
  const selected = await settingsDialog(false, {
    multiple: false,
    directory: false,
    filters: [{ name: "PLVS Configuration", extensions: PROFILE_EXTENSIONS }],
  });
  return typeof selected === "string" ? selected : null;
}

/** @returns {Promise<string | null>} Absolute path, or null if the user cancelled. */
export async function saveConfigurationProfileFile(defaultPath = "plvs-configuration.plvsconfig") {
  const selected = await settingsDialog(true, {
    defaultPath,
    filters: [{ name: "PLVS Configuration", extensions: PROFILE_EXTENSIONS }],
  });
  return typeof selected === "string" ? selected : null;
}

/** @returns {Promise<string | null>} Absolute path, or null if the user cancelled. */
export async function saveFileAnalysisReportFile(
  defaultPath = "plvs-report.json",
  format = "json"
) {
  const selected = await save({
    defaultPath,
    filters: [REPORT_FILTERS[format]],
  });
  return typeof selected === "string" ? selected : null;
}

/**
 * @returns {Promise<string | null>} Absolute path, or null if the user cancelled.
 */
export async function pickPackFile(descriptor) {
  const selected = await settingsDialog(false, {
    multiple: false,
    directory: false,
    filters: [{ name: descriptor.filterName, extensions: [descriptor.extension] }],
  });
  return typeof selected === "string" ? selected : null;
}

/** @returns {Promise<string | null>} Absolute path, or null if the user cancelled. */
export async function pickSharedPackFile() {
  const selected = await settingsDialog(false, {
    multiple: false,
    directory: false,
    filters: [{ name: "PLVS Shared Item", extensions: SHARED_ITEM_EXTENSIONS }],
  });
  return typeof selected === "string" ? selected : null;
}

/** @returns {Promise<string | null>} Selected firmware package. */
export async function pickDisplayFirmwareFile() {
  return pickPackFile({
    filterName: "PLVS Display Firmware",
    extension: "plvsfirmware",
  });
}

/** @returns {Promise<string | null>} Absolute path, or null if the user cancelled. */
/**
 * @returns {Promise<string | null>} Absolute path, or null if the user cancelled.
 * @param {string} defaultPath
 */
export async function savePackFile(descriptor, defaultPath) {
  const selected = await settingsDialog(true, {
    defaultPath,
    filters: [{ name: descriptor.filterName, extensions: [descriptor.extension] }],
  });
  return typeof selected === "string" ? selected : null;
}

/**
 * Route the native parent without moving file reading, writing, or persistence into an accessory.
 * @param {boolean} save
 * @param {{ filters: any[], defaultPath?: string | null, [key: string]: any }} options
 */
async function settingsDialog(save, { filters, defaultPath = null }) {
  return invoke("settings_file_dialog", {
    save,
    filterName: filters[0].name,
    extensions: filters[0].extensions,
    defaultPath,
  });
}
