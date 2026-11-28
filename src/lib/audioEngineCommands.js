/**
 * Pure functions for audio engine device resolution.
 * Extracted from useAudioEngine so they can be tested without React or Tauri.
 */

/** @typedef {{id: string, isSystemOutputMonitor?: boolean, isLoopback?: boolean, endpointKey?: string, defaultSampleRate?: number}} CaptureDevice */

/**
 * Given the device list from the native engine and a persisted captureDeviceId preference,
 * returns the device that should actually be used for capture.
 *
 * @template {CaptureDevice} Device
 * @param {Device[]} devices
 * @param {string} captureDeviceId
 * @returns {{ device: Device | null, isAutomatic: boolean }}
 */
export function resolveDevice(devices, captureDeviceId) {
  const isAutomatic = !captureDeviceId || captureDeviceId === "default";
  if (!isAutomatic) {
    return {
      device: devices.find((device) => device.id === captureDeviceId) ?? null,
      isAutomatic: false,
    };
  }
  const device =
    devices.find((d) => d.isSystemOutputMonitor) ||
    devices.find((d) => d.isLoopback) ||
    devices[0] ||
    null;
  return { device, isAutomatic: true };
}
