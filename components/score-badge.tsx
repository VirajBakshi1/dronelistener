type Props = { score: number; centerHz?: number; bandwidthHz?: number; className?: string };

export function ScoreBadge({ score, centerHz, bandwidthHz, className }: Props) {
  const tier = score < 0.3 ? "low" : score < 0.6 ? "mid" : "high";
  const colors = {
    low: "bg-red-500/15 text-red-300 border-red-500/30",
    mid: "bg-amber-500/15 text-amber-200 border-amber-500/30",
    high: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  } as const;
  return (
    <div className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-mono ${colors[tier]} ${className ?? ""}`}>
      <span className="font-semibold">score {score.toFixed(2)}</span>
      {centerHz !== undefined && bandwidthHz !== undefined && (
        <span className="opacity-80">
          · {Math.round(centerHz)} Hz ± {Math.round(bandwidthHz / 2)} Hz
        </span>
      )}
    </div>
  );
}
