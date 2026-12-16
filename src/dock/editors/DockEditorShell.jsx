import { PanelSettingsHeader } from "../../components/PanelSettingsHeader.jsx";
import { POPOVER_HEADER_CLASS, POPOVER_TITLE_CLASS } from "../../components/ui/surfaceStyles.js";

/** @param {{ title?: string, header?: import("react").ReactNode, headerAction?: import("react").ReactNode, onBack?: (...args: any[]) => any, onReset?: (...args: any[]) => any, resetIsDefault?: boolean, children: import("react").ReactNode }} props */
export function DockEditorShell({
  title,
  header,
  headerAction,
  onBack,
  onReset,
  resetIsDefault = false,
  children,
}) {
  const hasNavigation = Boolean(onBack || onReset);

  return (
    <section
      data-dock-editor-shell
      className="flex max-h-screen min-h-0 min-w-full flex-col text-foreground"
    >
      {header ??
        (hasNavigation ? (
          <PanelSettingsHeader
            title={title}
            onBack={onBack}
            onReset={onReset}
            isDefault={resetIsDefault}
          />
        ) : (
          <header className={POPOVER_HEADER_CLASS}>
            <h1 className={`min-w-0 flex-1 truncate px-1 ${POPOVER_TITLE_CLASS}`}>{title}</h1>
            {headerAction}
          </header>
        ))}
      <div
        data-dock-editor-scroll
        data-ui-target="scroll:dock-editor"
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div data-dock-editor-content>{children}</div>
      </div>
    </section>
  );
}
