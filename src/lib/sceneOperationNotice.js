import { noticeErrorDetails } from "./errorDetails.js";
import { isSceneOperationRefused } from "./sceneOperations.js";

/**
 * A refused scene operation is not a failure to report as one -- the guard did its job. Say what
 * the user has to do instead, and keep the technical detail for everything else.
 *
 * @param {(kind: string, text: string, details?: string, options?: {helpTopic?: string}) => void} raiseNotice
 * @param {unknown} error
 * @param {string} fallbackMessage
 * @param {string} guidance
 * @param {string} [helpTopic]
 */
export function reportSceneOperationError(
  raiseNotice,
  error,
  fallbackMessage,
  guidance,
  helpTopic
) {
  if (isSceneOperationRefused(error)) {
    let title = "Operation Unavailable";
    let nextStep = error.message;
    if (error.code === "editorActive") {
      title = "Editor Open";
    } else if (error.reason === "alreadyApplying") {
      title = "Preset Apply in Progress";
      nextStep = "Wait for the current preset to finish, then try again.";
    } else if (error.reason === "fileMode") {
      title = "Dock Unavailable in File Mode";
      nextStep =
        error.operation === "preset.apply"
          ? "This preset uses Dock. Switch to Live mode, then apply it again."
          : "Switch to Live mode, then open Dock.";
    }
    const details =
      "stage" in error && error.stage === "scene"
        ? "The panel layouts were preserved. Window placement or Dock mode may already have changed. " +
          nextStep
        : nextStep;
    raiseNotice("error", title, details);
    return;
  }
  const details = noticeErrorDetails(guidance, error);
  if (helpTopic) raiseNotice("error", fallbackMessage, details, { helpTopic });
  else raiseNotice("error", fallbackMessage, details);
}
