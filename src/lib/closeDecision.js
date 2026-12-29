// The owner and the Dock dialog validate the same decision. Forward only its inputs.
export function closeDecision({ choice, remember, name }, { multiple, onSaveAndQuit }) {
  if (name !== undefined) {
    if (!multiple || typeof name !== "string" || !name.trim() || !onSaveAndQuit) return null;
    return { name: name.trim() };
  }
  if (
    !["quit", "tray"].includes(choice) ||
    !["yes", "no"].includes(remember) ||
    (multiple && choice === "quit" && remember === "yes")
  )
    return null;
  return { choice, remember };
}
