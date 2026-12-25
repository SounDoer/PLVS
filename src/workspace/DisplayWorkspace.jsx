import { createContext, memo, useContext, useEffect, useState, useMemo } from "react";
import { PanelFrame, EmptyWorkspace } from "./PanelFrame.jsx";
import { PanelHeader, PanelExpandAction } from "./PanelHeader.jsx";
import { PanelProfile } from "../hooks/PanelProfile.jsx";
import { SpectrumStateProvider } from "../components/panels/SpectrumState.jsx";
import { PanelDataProviders } from "./PanelDataProviders.jsx";
import { SplitView } from "./SplitView.jsx";
import { PanelBody, usePanelFit } from "./PanelBody.jsx";
import { PanelHistoryScope } from "./PanelHistoryScope.jsx";
import { resolvePanelDefinition } from "./registry.jsx";
import { resolvePanelAxes } from "./axisViewports.js";
import { getPanelControls } from "./panelControlInstances.js";

const ViewingContext = createContext(null);
function Gap({ direction }) {
  return (
    <div
      aria-hidden
      className={
        direction === "h" ? "shrink-0 w-[var(--ui-space-1)]" : "shrink-0 h-[var(--ui-space-1)]"
      }
    />
  );
}
function DisplayLeaf({ node, state, style }) {
  const { enlarged, setEnlarged } = useContext(ViewingContext);
  const [selection, select] = useState(null);
  const { tabs, activeTab } = node;
  const selected =
    selection &&
    tabs.includes(selection.id) &&
    state.panelsById[selection.id]?.moduleId === selection.moduleId;
  if (selection && !selected) select(null);
  const panelId = tabs.includes(enlarged) ? enlarged : selected ? selection.id : activeTab;
  const expanded = panelId === enlarged;
  const moduleId = state.panelsById[panelId].moduleId;
  const controls = useMemo(() => getPanelControls(state, panelId), [state, panelId]);
  const axes = useMemo(() => resolvePanelAxes(state, panelId), [state, panelId]);
  const fit = usePanelFit(moduleId, controls);
  const definition = resolvePanelDefinition(state, panelId);
  const instance = {
    readOnly: true,
    panelId,
    panelControls: controls,
    axisViewports: axes,
    axesCollapsed: fit.axesCollapsed,
    panelVisible: !enlarged || expanded,
  };
  const slot =
    node.crossRatio == null
      ? style
      : { ...style, alignSelf: "flex-start", [node.cross]: String(node.crossRatio * 100) + "%" };
  return (
    <PanelFrame
      revealOnDemand
      data-leaf
      data-ui-panel={panelId}
      style={expanded ? { position: "absolute", inset: 0, zIndex: 1 } : slot}
      inert={Boolean(enlarged && !expanded)}
      className={enlarged && !expanded ? "invisible" : ""}
      header={
        <PanelHeader
          state={state}
          tabs={tabs}
          activeId={panelId}
          onSelect={(id) => {
            const next = { id, moduleId: state.panelsById[id].moduleId };
            select(next);
            if (expanded) setEnlarged(next);
          }}
        >
          <PanelExpandAction
            expanded={expanded}
            label={expanded ? "restore layout" : "enlarge panel"}
            tip={expanded ? "Restore Layout" : "Enlarge Panel"}
            onClick={() => setEnlarged(expanded ? null : { id: panelId, moduleId })}
          />
        </PanelHeader>
      }
    >
      <PanelHistoryScope moduleId={moduleId} axisViewportData={instance} controls={controls}>
        <PanelBody
          fit={fit}
          activeModuleId={moduleId}
          panelInstanceData={instance}
          ActiveComponent={definition?.Component}
        />
      </PanelHistoryScope>
    </PanelFrame>
  );
}
const Layout = memo(
  /** @param {{state: any}} props */ function Layout({ state }) {
    const [choice, setEnlarged] = useState(null);
    const enlarged =
      choice && state.panelsById[choice.id]?.moduleId === choice.moduleId ? choice.id : null;
    if (choice && !enlarged) setEnlarged(null);
    useEffect(() => {
      if (!enlarged) return;
      function restore(event) {
        if (event.key !== "Escape" || event.defaultPrevented || event.repeat) return;
        event.preventDefault();
        setEnlarged(null);
      }
      document.addEventListener("keydown", restore);
      return () => document.removeEventListener("keydown", restore);
    }, [enlarged]);
    return (
      <main className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <ViewingContext value={{ enlarged, setEnlarged }}>
          {state.tree ? (
            <SplitView
              state={state}
              node={state.tree}
              path={[]}
              style={{ flex: "1 1 0", minWidth: 0, minHeight: 0 }}
              Leaf={DisplayLeaf}
              Divider={Gap}
            />
          ) : (
            <EmptyWorkspace />
          )}
        </ViewingContext>
      </main>
    );
  }
);

// Local viewing only. Never supply commands or workspace writers to a panel.
export function DisplayWorkspace({
  state,
  profile = null,
  frameData,
  historyData,
  metricsData,
  panelChromeData,
}) {
  const history = {
    ...historyData,
    readOnly: true,
    historyChartInteractive: false,
    selectSnapshot: undefined,
    setSelectedOffset: undefined,
    captureCurrentSnapshot: undefined,
    setHistoryWindowSec: undefined,
    setHistoryOffsetSec: undefined,
  };
  const frame = { ...frameData, onResetSamplePeakMax: null, onResetTpMax: null };
  return (
    <PanelProfile value={profile}>
      <PanelDataProviders
        frameData={frame}
        historyData={history}
        metricsData={metricsData}
        panelChromeData={panelChromeData}
      >
        <SpectrumStateProvider>
          <Layout state={state} />
        </SpectrumStateProvider>
      </PanelDataProviders>
    </PanelProfile>
  );
}
