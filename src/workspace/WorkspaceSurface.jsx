import { useEffect } from "react";
import { SHELL_PAGE } from "@/lib/shellLayout";
import { SpectrumStateProvider } from "../components/panels/SpectrumState.jsx";
import { EmptyWorkspace } from "./PanelFrame.jsx";
import { SplitView } from "./SplitView.jsx";

export function WorkspaceSurface({ historyState, children, ...props }) {
  const history = historyState.selectedOffset >= 0 && historyState.sourceMode !== "file";
  return (
    <div {...props} className={SHELL_PAGE} data-history={history ? "" : undefined}>
      {children}
    </div>
  );
}

export function FileHistoryNotice({ pending, children = null, ...props }) {
  return (
    <main
      {...props}

      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-[var(--ui-space-1)] px-4 text-center text-[length:var(--ui-font-m)] text-muted-foreground"
    >
      <p role="status">
        {pending
          ? "Preparing browsing history…"
          : "Browsing history was released to free memory. Whole-file results are still available."}
      </p>
      {children}
    </main>
  );
}

export function WorkspaceLayout({
  state,
  Leaf,
  Divider,
  onRestore = null,
  overlay = null,
  ...props
}) {
  useEffect(() => {
    if (!onRestore) return;
    function restore(event) {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat) return;
      if (
        event.target.closest?.(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]'
        )
      )
        return;
      event.preventDefault();
      onRestore();
    }
    // Consume after child controls and before the window-level workspace shortcut.
    document.addEventListener("keydown", restore);
    return () => document.removeEventListener("keydown", restore);
  }, [onRestore]);

  return (
    <SpectrumStateProvider>
      <main {...props} className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {state.tree ? (
          <SplitView
            state={state}
            Leaf={Leaf}
            Divider={Divider}
            node={state.tree}
            path={[]}
            style={{
              flex: "1 1 0",
              minWidth: 0,
              minHeight: 0,
              visibility: overlay ? "hidden" : undefined,
            }}
          />
        ) : (
          <EmptyWorkspace />
        )}
        {overlay}
      </main>
    </SpectrumStateProvider>
  );
}
