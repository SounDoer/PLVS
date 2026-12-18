import { useSyncExternalStore } from "react";
const noop = () => () => {};
const zero = () => 0;
export function useHistoryColumns(view) {
  return useSyncExternalStore(view?.columns?.subscribe ?? noop, view?.columns?.revision ?? zero);
}
