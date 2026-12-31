/** @param {{label: string, percent?: number | null}} props */
export function ProgressBar({ label, percent = null }) {
  return (
    <div
      className="h-1 overflow-hidden rounded-full bg-muted"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
    >
      <div
        className={
          percent !== null
            ? "h-full rounded-full bg-primary"
            : "update-progress-indeterminate h-full w-1/3 rounded-full bg-primary motion-reduce:w-full motion-reduce:opacity-60"
        }
        style={percent !== null ? { width: `${percent}%` } : undefined}
      />
    </div>
  );
}
