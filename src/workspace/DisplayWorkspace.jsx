import { splitGapClass } from "./SplitView.jsx";
import { createContext, memo, useContext, useState, useLayoutEffect } from "react";
import { PanelHeader, PanelExpandAction } from "./PanelHeader.jsx";
import { PanelProfile } from "../hooks/PanelProfile.jsx";
import { WorkspaceLayout, WorkspaceSurface, FileHistoryNotice } from "./WorkspaceSurface.jsx";
import { SHELL_INNER, SHELL_INNER_FOCUS } from "@/lib/shellLayout";
import { PanelDataProviders } from "./PanelDataProviders.jsx";
import { PanelView, usePanelView } from "./PanelBody.jsx";

const ViewingContext = createContext(null);
function Gap({ direction }) {
  return <div aria-hidden className={splitGapClass(direction)} />;
}
function DisplayLeaf({ node, state, style }) {
  const { enlarged, setEnlarged, memory } = useContext(ViewingContext);
  const { tabs, activeTab } = node;
  const [selection, select] = useState(() => {
    if (!memory) return null;
    // A host reorder can change the first tab while the guest is offline.
    for (const id of tabs) {
      if (memory.tabs.has(id)) return memory.tabs.get(id);
    }
    return null;
  });
  const selected =
    selection &&
    tabs.includes(selection.id) &&
    state.panelsById[selection.id]?.moduleId === selection.moduleId;
  if (selection && !selected) select(null);
  useLayoutEffect(() => {
    if (!memory) return;
    for (const id of tabs) memory.tabs.delete(id);
    if (selected) memory.tabs.set(selection.id, selection);
  }, [memory, tabs, selection, selected]);
  const panelId = tabs.includes(enlarged) ? enlarged : selected ? selection.id : activeTab;
  const expanded = panelId === enlarged;
  const view = usePanelView(state, panelId, expanded ? null : enlarged);
  const slot =
    node.crossRatio == null
      ? style
      : { ...style, alignSelf: "flex-start", [node.cross]: String(node.crossRatio * 100) + "%" };
  return (
    <PanelView
      view={view}
      revealOnDemand
      data-leaf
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
            tipSide="bottom"
            onClick={() => setEnlarged(expanded ? null : { id: panelId, moduleId: view.moduleId })}
          />
        </PanelHeader>
      }
    />
  );
}
const Layout = memo(
  /** @param {{state: any, Divider?: any, memory?: any}} props */ function Layout({
    state,
    Divider = Gap,
    memory,
  }) {
    const [choice, setEnlarged] = useState(() => memory?.enlarged ?? null);
    const enlarged =
      choice && state.panelsById[choice.id]?.moduleId === choice.moduleId ? choice.id : null;
    if (choice && !enlarged) setEnlarged(null);
    useLayoutEffect(() => {
      if (!memory) return;
      memory.enlarged = choice;
      for (const id of memory.tabs.keys()) {
        if (!state.panelsById[id]) memory.tabs.delete(id);
      }
    }, [choice, memory, state]);
    return (
      <ViewingContext value={{ enlarged, setEnlarged, memory }}>
        <WorkspaceLayout
          state={state}
          Leaf={DisplayLeaf}
          Divider={Divider}
          onRestore={enlarged ? () => setEnlarged(null) : null}
        />
      </ViewingContext>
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
  Divider = undefined,
  header = null,
  summary = null,
  autoHideControls = false,
  footer = null,
  viewerMemory = null,
  historyHelp = null,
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
        <WorkspaceSurface historyState={history}>
          <div className={autoHideControls ? SHELL_INNER_FOCUS : SHELL_INNER}>
            {header}
            {historyData.sourceMode === "file" && summary ? (
              <div className="shrink-0">{summary}</div>
            ) : null}
            {history.sourceMode === "file" && history.fileHistoryStatus ? (
              <FileHistoryNotice pending={history.fileHistoryStatus === "preparing"}>
                {history.fileHistoryStatus === "released" && historyHelp}
              </FileHistoryNotice>
            ) : (
              <Layout state={state} Divider={Divider} memory={viewerMemory} />
            )}
            {footer}
          </div>
        </WorkspaceSurface>
      </PanelDataProviders>
    </PanelProfile>
  );
}
