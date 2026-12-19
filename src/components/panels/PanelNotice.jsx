export function PanelNotice({ children }) {
  if (!children) return null;
  return (
    <div
      role="status"
      className="pointer-events-none absolute inset-0 z-10 grid place-items-center px-1 text-center text-[length:var(--ui-fs-metric-meta)] text-muted-foreground"
    >
      {children}
    </div>
  );
}
