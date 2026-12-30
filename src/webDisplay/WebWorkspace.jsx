import { useEffect, useState } from "react";
import { Maximize, Minimize } from "lucide-react";
import { ShellHeader, ShellFooter } from "../components/ShellBars.jsx";
import { DisplayFileSummary } from "../components/FileSummaryRow.jsx";
import { IconButton } from "../components/IconButton.jsx";
import { DisplayWorkspace } from "../workspace/DisplayWorkspace.jsx";

function BrowserFullscreen() {
  const [active, setActive] = useState(() => !!document.fullscreenElement);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const changed = () => setActive(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  if (!document.fullscreenEnabled) return null;
  const Icon = active ? Minimize : Maximize;
  return (
    <>
      {failed && (
        <span role="status" className="text-[length:var(--ui-font-s)]">
          Fullscreen unavailable
        </span>
      )}
      <IconButton
        tip={active ? "Exit Fullscreen" : "Enter Fullscreen"}
        aria-label={active ? "exit fullscreen" : "enter fullscreen"}
        icon={<Icon aria-hidden />}
        onClick={async () => {
          setFailed(false);
          try {
            if (document.fullscreenElement) await document.exitFullscreen();
            else await document.documentElement.requestFullscreen();
          } catch {
            setFailed(true);
          }
        }}
      />
    </>
  );
}

function useVisibleBars(hidden) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!hidden) return;
    let timer;
    function hide() {
      if (document.activeElement?.matches("header :focus-visible, footer :focus-visible")) {
        timer = setTimeout(hide, 3000);
        return;
      }
      setShown(false);
    }
    function reveal() {
      clearTimeout(timer);
      setShown(true);
      timer = setTimeout(hide, 3000);
    }
    function pointer(event) {
      if (event.target.closest("header, footer")) {
        reveal();
        return;
      }
      if (event.type === "pointermove" && event.pointerType === "touch") return;
      if (event.clientY < 12 || event.clientY > window.innerHeight - 12) reveal();
    }
    function keyboard(event) {
      if (event.key === "Tab") reveal();
    }
    document.addEventListener("pointermove", pointer);
    document.addEventListener("pointerdown", pointer);
    document.addEventListener("keydown", keyboard);
    return () => {
      clearTimeout(timer);
      setShown(false);
      document.removeEventListener("pointermove", pointer);
      document.removeEventListener("pointerdown", pointer);
      document.removeEventListener("keydown", keyboard);
    };
  }, [hidden]);
  return !hidden || shown;
}

export function WebWorkspace({ view, memory }) {
  const { webLabels: labels, webTransport: state, historyData } = view;
  const autoHide = labels?.autoHideControls === true;
  const visible = useVisibleBars(autoHide);
  return (
    <DisplayWorkspace
      {...view}
      viewerMemory={memory}
      autoHideControls={autoHide}
      header={
        visible &&
        state && (
          <ShellHeader
            autoHideControls={autoHide}
            transport={{ sourceMode: historyData.sourceMode, sourceLocked: true, state }}
          >
            <BrowserFullscreen />
          </ShellHeader>
        )
      }
      footer={
        visible &&
        labels && <ShellFooter compactLabels autoHideControls={autoHide} footer={labels.footer} />
      }
      summary={labels?.summary && <DisplayFileSummary summary={labels.summary} />}
      historyHelp={<p>Choose Restore History on the sharing computer to see the panels again.</p>}
    />
  );
}
