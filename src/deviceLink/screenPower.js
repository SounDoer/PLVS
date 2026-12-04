import { setDeviceScreenOn } from "../ipc/deviceLink.js";
import { issueInstanceCommand } from "../runtime/coordination.js";

/**
 * Send a backlight request through the Workbench that owns the device link.
 * @param {Parameters<typeof setDeviceScreenOn>[0]} request
 * @param {string | null} instanceId Null for the local Workbench.
 */
export function requestScreenPower(request, instanceId) {
  return instanceId === null
    ? setDeviceScreenOn(request)
    : issueInstanceCommand(instanceId, "setDeviceScreenOn", JSON.stringify(request));
}
