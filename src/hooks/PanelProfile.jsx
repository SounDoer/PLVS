import { createContext, useContext } from "react";

// Renderers receive only the resolved document, including null for Profile Off.
export const PanelProfile = createContext(undefined);
export function usePanelProfile() {
  const profile = useContext(PanelProfile);
  if (profile === undefined) throw new Error("Missing panel profile provider");
  return profile;
}
