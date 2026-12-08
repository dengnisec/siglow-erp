import { useCallback, useState } from "react";

export type OperationProgressState = {
  label: string;
  current?: number;
  total?: number;
};

export function OperationProgressBar({
  progress,
}: {
  progress: OperationProgressState | null;
}) {
  if (!progress) return null;
  const { label, current, total } = progress;
  const determinate =
    typeof current === "number" && typeof total === "number" && total > 0;
  const pct = determinate
    ? Math.min(100, Math.round((current / total) * 100))
    : null;
  const detail = determinate
    ? `${current} / ${total}`
    : typeof current === "number"
      ? String(current)
      : null;
  return (
    <div className="op-progress" role="status" aria-live="polite" aria-busy="true">
      <div className="op-progress__label">
        {label}
        {detail ? ` · ${detail}` : ""}
        {pct != null ? ` · ${pct}%` : ""}
      </div>
      <div className="op-progress__track">
        <div
          className={
            pct == null
              ? "op-progress__bar op-progress__bar--indeterminate"
              : "op-progress__bar"
          }
          style={pct != null ? { width: `${Math.max(pct, 2)}%` } : undefined}
        />
      </div>
    </div>
  );
}

export function useOperationProgress() {
  const [progress, setProgress] = useState<OperationProgressState | null>(null);
  const runWithProgress = useCallback(
    async <T,>(label: string, fn: () => Promise<T>): Promise<T> => {
      setProgress({ label });
      try {
        return await fn();
      } finally {
        setProgress(null);
      }
    },
    [],
  );
  return { progress, setProgress, runWithProgress };
}
