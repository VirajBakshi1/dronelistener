"use client";
// Animated horizontal bar driven by RMS / peak in [0, 1].
// Color shifts cool -> warm as level rises.
type Props = {
  rms: number;
  peak?: number;
  className?: string;
};

export function LevelMeter({ rms, peak, className }: Props) {
  // RMS values for normal speech land around 0.05-0.15. Compress with sqrt
  // so the bar is responsive at low levels without saturating on speech.
  const display = Math.min(1, Math.sqrt(Math.max(0, rms)) * 1.6);
  const peakDisplay = peak !== undefined ? Math.min(1, Math.sqrt(Math.max(0, peak)) * 1.6) : null;
  const hue = 200 - display * 200; // 200 (blue) -> 0 (red)
  return (
    <div className={`relative h-3 rounded-full bg-neutral-800 overflow-hidden ${className ?? ""}`}>
      <div
        className="h-full transition-[width] duration-75 ease-out"
        style={{
          width: `${display * 100}%`,
          background: `linear-gradient(90deg, hsl(${hue + 20}, 80%, 45%), hsl(${hue}, 90%, 55%))`,
        }}
      />
      {peakDisplay !== null && (
        <div
          className="absolute top-0 bottom-0 w-0.5 bg-white/80"
          style={{ left: `${peakDisplay * 100}%` }}
        />
      )}
    </div>
  );
}
