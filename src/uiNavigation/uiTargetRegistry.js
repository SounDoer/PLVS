import { createContext, useContext, useEffect, useLayoutEffect, useRef } from "react";
export const UiSurfaceRegistryContext = createContext(null);
export function useUiNavigationTarget(kind, targetOrController, maybeController = undefined) {
  const registry = useContext(UiSurfaceRegistryContext);
  const key = maybeController === undefined ? kind : `${kind}:${targetOrController}`;
  const controller = maybeController ?? targetOrController;
  const controllerRef = useRef(controller);
  useLayoutEffect(() => {
    controllerRef.current = controller;
  }, [controller]);
  useEffect(() => {
    if (!registry || !key) return undefined;
    return registry.registerUiTarget(key, controllerRef);
  }, [key, registry]);
}
