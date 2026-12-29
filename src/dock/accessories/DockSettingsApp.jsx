import { useDockScroll } from "./useDockScroll.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { FloatingPanelHostProvider } from "../../hooks/FloatingPanelHostContext.jsx";
import { useAuthoringLayout } from "./useAuthoringLayout.js";
import { LAYER_PRIORITY } from "../../components/ui/layers.js";
import { useSuppressNativeContextMenu } from "../../hooks/useSuppressNativeContextMenu.js";
import { SettingsContent } from "../../components/SettingsContent.jsx";
import { SettingsWindowFrame } from "../../components/settings/SettingsFrames.jsx";
import { LazyThemeEditor } from "../../components/LazyThemeEditor.jsx";
import { LoudnessProfileEditor } from "../../components/LoudnessProfileEditor.jsx";
import { SourceMixEditor } from "../../components/SourceMixEditor.jsx";
import { FeedbackContent } from "../../components/FeedbackDialog.jsx";
import { LibraryExportDialog } from "../../components/LibraryExportDialog.jsx";
import { CloseConfirmDialog } from "../../components/CloseConfirmDialog.jsx";
import { LibraryConflictContent } from "../../components/LibraryConflictDialog.jsx";
import { UiSurfaceRegistryProvider } from "../../uiNavigation/UiNavigationContext.jsx";
import { EditorDraftRegistryProvider } from "../../agentControl/EditorDraftContext.jsx";
import {
  emitDockAccessoryAction,
  emitDockAccessoryReady,
  listenDockAccessoryState,
  listenDockAccessoryAction,
} from "../../ipc/dockAccessoryEvents.js";
import { acceptAccessorySnapshot } from "../accessoryProtocol.js";
import { applyResolvedThemeToDocument, isThemePublication } from "../../theme/themeRuntime.js";
import {
  UI_PREFERENCES,
  applyLayoutToDocument,
  resolveInterfacePreferences,
} from "../../uiPreferences.js";
import { settingsActionArguments, optimisticSettingsValue } from "../settingsTransport.js";
import { useAccessoryKeyboardShortcuts } from "./useAccessoryKeyboardShortcuts.js";
import { useAccessoryTargetReport } from "./useAccessoryTargetReport.js";
import { MCP_SETUP_COPY_TARGET } from "../../agentControl/settingsSurfaceCatalog.js";

const SETTINGS_ACK_TIMEOUT_MS = 10_000;
const SETTINGS_ACTION_TIMEOUT_MS = 30_000;
const SETTINGS_FILE_DIALOG_TIMEOUT_MS = 10 * 60_000;
const SETTINGS_SESSION_GRACE_MS = 3_500;
const FILE_DIALOG_ACTIONS = new Set([
  "onExport",
  "onExportConfiguration",
  "onExportTheme",
  "onImportConfiguration",
  "onSharedPackImport",
]);

/** Presentation only: no settings stores, capture engines, shortcuts, or native file operations. */
export function DockSettingsApp({ surface = "dock-settings" }) {
  useDockScroll(surface);
  useSuppressNativeContextMenu();
  const [payload, setPayload] = useState(null);
  const [error, setError] = useState("");
  const revision = useRef(-1);
  const sequence = useRef(0);
  const outstanding = useRef(new Map());
  const latest = useRef(null);
  latest.current = payload;
  const rejectOperation = useCallback((id, message) => {
    const operation = outstanding.current.get(id);
    if (!operation) return;
    clearTimeout(operation.timeout);
    outstanding.current.delete(id);
    operation.reject(new Error(message));
    if (latest.current?.session === operation.session) setError(message);
    // Drop optimistic values and let an idle host retire even without another owner snapshot.
    setPayload((current) => current && { ...current });
  }, []);
  const expireOperation = useCallback(
    (id) => rejectOperation(id, "Settings action timed out. Reopen Settings to refresh its state."),
    [rejectOperation]
  );
  useEffect(() => {
    let disposed = false;
    const operations = outstanding.current;
    let unlisten;
    void listenDockAccessoryState((snapshot) => {
      const accepted = acceptAccessorySnapshot(revision.current, snapshot, surface);
      if (!accepted) return;
      revision.current = accepted.revision;
      const value = accepted.payload;
      if (value.session && value.session !== latest.current?.session) setError("");
      if (isThemePublication(value.theme)) applyResolvedThemeToDocument(value.theme);
      applyLayoutToDocument(
        resolveInterfacePreferences(UI_PREFERENCES, value.interfaceSize ?? "default")
      );
      if (value.reply) {
        const id = value.reply.sequence;
        const operation = operations.get(id);
        if (operation && operation.session === value.reply.session) {
          if (value.reply.pending) {
            if (!operation.acknowledged && !operation.settling) {
              operation.acknowledged = true;
              clearTimeout(operation.timeout);
              operation.timeout = setTimeout(
                () => expireOperation(id),
                FILE_DIALOG_ACTIONS.has(operation.name)
                  ? SETTINGS_FILE_DIALOG_TIMEOUT_MS
                  : SETTINGS_ACTION_TIMEOUT_MS
              );
            }
          } else {
            clearTimeout(operation.timeout);
            operations.delete(id);
            if (value.reply.error) {
              operation.reject(new Error(value.reply.error));
              if (operation.session === value.session) setError(value.reply.error);
            } else operation.resolve(value.reply.value);
          }
        }
      }

      for (const [id, operation] of operations) {
        if (operation.session === value.session || operation.settling) continue;
        clearTimeout(operation.timeout);
        // A successful Save/Cancel can replace the view before its reply is published.
        // Keep its promise until the explicit reply rather than claiming success on a view change.
        operation.settling = true;
        operation.timeout = setTimeout(
          () => rejectOperation(id, "Settings session changed."),
          SETTINGS_SESSION_GRACE_MS
        );
      }
      setPayload(value);
    })
      .then((dispose) => {
        if (disposed) dispose();
        else {
          unlisten = dispose;
          void emitDockAccessoryReady(surface);
        }
      })
      .catch((error) => setError(String(error)));
    return () => {
      disposed = true;
      unlisten?.();
      for (const operation of operations.values()) {
        clearTimeout(operation.timeout);
        operation.reject(new Error("Settings window closed."));
      }
      operations.clear();
    };
  }, [surface, expireOperation, rejectOperation]);
  const send = useCallback(
    (type, values = {}) =>
      emitDockAccessoryAction({
        surface: surface,
        type,
        payload: { ...values, session: values.session ?? latest.current?.session },
      }),
    [surface]
  );
  const call = useCallback(
    (session, name, args) => {
      const id = ++sequence.current;
      setError("");
      const promise = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => expireOperation(id), SETTINGS_ACK_TIMEOUT_MS);
        outstanding.current.set(id, {
          session,
          sequence: id,
          name,
          args,
          resolve,
          reject,
          timeout,
        });
      });
      // React input controls must retain their latest typed value until the owner acknowledges it.
      setPayload((value) => ({ ...value }));
      void send("settings-action", { session, sequence: id, name, args }).catch((error) =>
        rejectOperation(id, error instanceof Error ? error.message : String(error))
      );
      // Event handlers often intentionally ignore return values. Report the error in the host as well.
      void promise.catch(() => {});
      return promise;
    },
    [send, expireOperation, rejectOperation]
  );
  useEffect(() => {
    if (payload && !payload.session && outstanding.current.size === 0) void send("settings-idle");
  }, [payload, send]);
  let model = payload?.snapshot?.values;
  if (model) {
    for (const operation of outstanding.current.values()) {
      if (operation.session === payload.session)
        model = optimisticSettingsValue(payload.view, model, operation.name, operation.args);
    }
    model = { ...model };
    for (const name of payload.snapshot.actions)
      model[name] = (...args) => call(payload.session, name, settingsActionArguments(name, args));
  }
  return (
    <main
      className={`h-screen overflow-hidden text-foreground ${surface === "dock-authoring" ? "grid place-items-center bg-transparent p-2" : "bg-card"}`}
      data-visual-capture-surface="dockSettings"
      data-visual-capture-ready={payload?.session ? "true" : "false"}
    >
      {error ? (
        <div
          role="alert"
          className={`${LAYER_PRIORITY} absolute inset-x-0 bottom-0 border border-destructive bg-card p-2 text-[length:var(--ui-font-m)]`}
        >
          {error}
        </div>
      ) : null}
      {payload?.session && model ? (
        <SettingsSession
          key={payload.session}
          surface={surface}
          payload={payload}
          model={model}
          send={send}
          onError={setError}
        />
      ) : null}
    </main>
  );
}

function SettingsSession({ surface, payload, model, send: sendToMain, onError }) {
  const send = useCallback(
    (type, values = {}) => sendToMain(type, { ...values, session: payload.session }),
    [payload.session, sendToMain]
  );
  const surfaces = useRef(new Map());
  const targets = useRef(new Map());
  const decisions = useRef(new Map());
  const scheduled = useRef(false);
  const closeGeneration = useRef(0);
  const report = useCallback(() => {
    if (scheduled.current) return;
    scheduled.current = true;
    closeGeneration.current++;
    queueMicrotask(() => {
      scheduled.current = false;
      void send("settings-registry", {
        registry: {
          surfaces: [...surfaces.current].map(([id, value]) => ({
            id,
            descriptor: value.descriptor,
          })),
          targets: [...targets.current.keys()],
          closeGeneration: closeGeneration.current,
          decisions: [...decisions.current].map(([id, value]) => ({
            id,
            editorKind: value.editorKind,
            editorSurfaceId: value.editorSurfaceId,
          })),
        },
      });
    });
  }, [send]);
  const registry = useMemo(
    () => ({
      registerUiSurface: (id, descriptor, actions) => {
        surfaces.current.set(id, { descriptor, actions });
        report();
        return () => {
          surfaces.current.delete(id);
          report();
        };
      },
      updateUiSurface: (id, descriptor) => {
        const old = surfaces.current.get(id);
        if (old) {
          surfaces.current.set(id, { ...old, descriptor });
          report();
        }
      },
      registerUiTarget: (key, controller) => {
        targets.current.set(key, controller);
        report();
        return () => {
          targets.current.delete(key);
          report();
        };
      },
      reportUiStatus: () => {},
    }),
    [report]
  );
  const draftRegistry = useMemo(
    () => ({
      registerDraftDecision: (id, editorKind, editorSurfaceId, actionRef) => {
        decisions.current.set(id, { editorKind, editorSurfaceId, actionRef });
        report();
        return () => {
          decisions.current.delete(id);
          report();
        };
      },
    }),
    [report]
  );
  const action = useCallback((type, values = {}) => send(type, values), [send]);
  useAccessoryTargetReport(action);
  useAuthoringLayout(surface === "dock-authoring", payload.interfaceSize, action, payload.view);
  useAccessoryKeyboardShortcuts(payload.keyboard, action, surface);
  useLayoutEffect(() => {
    report();
    void send("settings-ready");
  }, [report, send]);
  const dismiss = useRef(null);
  useLayoutEffect(() => {
    dismiss.current = () => {
      if (payload.view === "theme" || payload.view === "profile") return model.onDismiss?.();
      if (payload.view === "mix") return model.cancel?.();
      if (payload.view === "libraryConflict") return;
      if (payload.view === "closeConfirmation") {
        if (!model.busy) return model.onCancel?.();
        return;
      }
      if (payload.view === "feedback" || payload.view === "libraryExport") return model.onClose?.();
      return model.setSettingsOpen?.(false);
    };
  });
  useEffect(() => {
    let disposed = false;
    let stop;
    // Native close enters the same ordered action stream as typing and the visible Cancel button.
    void listenDockAccessoryAction((event) => {
      if (event?.surface === surface && event.type === "settings-dismiss") void dismiss.current?.();
    }).then((dispose) => {
      if (disposed) dispose();
      else stop = dispose;
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [surface]);
  const handled = useRef(0);
  useEffect(() => {
    const request = payload.navigation;
    if (!request || request.id <= handled.current) return;
    handled.current = request.id;
    const execute = async () => {
      if (request.kind === "target") {
        const controller = targets.current.get(request.key)?.current;
        if (request.method === "run" && request.key !== MCP_SETUP_COPY_TARGET)
          throw new Error("The requested Settings action is unavailable.");
        if (!controller?.[request.method])
          throw new Error("The requested Settings control is unavailable.");
        await controller[request.method](request.target);
      } else if (request.kind === "surface") {
        if (request.method === "closeChoice") {
          const { session, generation, decision } = request.target;
          const dialog = surfaces.current.get(request.key);
          if (
            surface !== "dock-authoring" ||
            payload.view !== "closeConfirmation" ||
            payload.session !== session ||
            closeGeneration.current !== generation ||
            dialog?.descriptor.kind !== "closeConfirmation" ||
            dialog.descriptor.busy
          )
            throw new Error("The close confirmation changed.");
          const deliver = targets.current.get("closeChoice")?.current.prepare(decision);
          if (!deliver) throw new Error("The close action is unavailable.");
          closeGeneration.current++;
          return deliver();
        }
        const actions = surfaces.current.get(request.key)?.actions.current;
        if (request.method === "decide") {
          const choice = actions?.choices?.find((item) => item.id === request.target.choice);
          const callback = request.target.dryRun ? choice?.preview : choice?.run;
          if (!callback || choice.disabled)
            throw new Error("The requested Settings choice is unavailable.");
          return callback();
        }
        const callback = actions?.[request.method];
        if (!callback) throw new Error("The requested Settings surface is unavailable.");
        await callback();
      } else if (request.kind === "decision") {
        const decision = decisions.current.get(request.key);
        if (!decision) throw new Error("The requested draft decision is unavailable.");
        await decision.actionRef.current();
      }
    };
    void execute().then(
      (result) => send("settings-ui-result", { id: request.id, result }),
      (error) =>
        send("settings-ui-result", {
          id: request.id,
          error: {
            message: error.message,
            reason: error.reason ?? "uiNotSettled",
            details: error.details,
          },
        })
    );
  }, [payload.navigation, payload.session, payload.view, surface, send]);
  useEffect(() => {
    const onPaste = (event) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable
      )
        return;
      const text = event.clipboardData?.getData("text/plain");
      if (text) {
        event.preventDefault();
        void send("import-paste", { text });
      }
    };
    window.addEventListener("paste", onPaste);
    const onKey = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Nested Radix dialogs and dropdowns own Escape first.
      if (
        document.querySelector(
          '[role="alertdialog"], [data-slot="select-content"], [data-slot="popover-content"]'
        )
      )
        return;
      void dismiss.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
    };
  }, [model, payload.view, send]);
  const getModalBackdropElement = useCallback(
    () => document.querySelector("[data-settings-editor]"),
    []
  );
  // The session key resets local expansion and focus only when the owning flow changes.
  return (
    <UiSurfaceRegistryProvider registry={registry}>
      <EditorDraftRegistryProvider registry={draftRegistry}>
        <FloatingPanelHostProvider
          getModalBackdropElement={surface === "dock-authoring" ? getModalBackdropElement : null}
          startDragging={
            surface === "dock-authoring"
              ? () =>
                  getCurrentWindow()
                    .startDragging()
                    .catch((error) => onError(String(error)))
              : null
          }
        >
          {payload.view === "settings" ? (
            <SettingsContent {...model} Frame={SettingsWindowFrame} />
          ) : null}
          {payload.view === "theme" ? <LazyThemeEditor {...model} onMove={() => {}} /> : null}
          {payload.view === "profile" ? (
            <LoudnessProfileEditor {...model} onMove={() => {}} />
          ) : null}
          {payload.view === "mix" ? (
            <SourceMixEditor
              docked
              owner={{ ...model, save: ({ throwOnError }) => model.saveMix(throwOnError) }}
              applications={model.applications}
              inputs={model.inputs}
              outputs={model.outputs}
              defaultOutputReference={model.defaultOutputReference}
              mixPreviewActive={model.mixPreviewActive}
              draftGeneration={model.draftGeneration}
            />
          ) : null}
          {payload.view === "feedback" ? (
            <FeedbackContent
              controller={model}
              onClose={model.onClose}
              onPrivacy={model.onPrivacy}
            />
          ) : null}
          {payload.view === "libraryExport" ? <LibraryExportDialog {...model} /> : null}
          {payload.view === "libraryConflict" ? <LibraryConflictContent {...model} docked /> : null}
          {payload.view === "closeConfirmation" ? <CloseConfirmDialog {...model} docked /> : null}
        </FloatingPanelHostProvider>
      </EditorDraftRegistryProvider>
    </UiSurfaceRegistryProvider>
  );
}
