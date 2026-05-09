"use client";
// Plain-language summary of the latest DOA estimate for the admin.
// Handles three shapes: a 2-D fix, a bearing-only estimate (2 devices), or a
// no-detection report explaining why we have nothing to show.
import { useStore } from "@/lib/store";

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

function compassFor(deg: number): string {
  return COMPASS[Math.round(deg / 22.5) % 16];
}

function tone(conf: number): { tier: "high" | "mid" | "low"; cls: string } {
  const tier = conf > 0.6 ? "high" : conf > 0.3 ? "mid" : "low";
  const cls =
    tier === "high"
      ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
      : tier === "mid"
        ? "border-amber-500/40 bg-amber-950/30 text-amber-200"
        : "border-red-500/40 bg-red-950/30 text-red-200";
  return { tier, cls };
}

export function DoaReadout() {
  const doa = useStore((s) => s.doa);
  if (!doa) return null;

  if (doa.mode === "no-detection") {
    return (
      <div className="rounded-2xl border border-neutral-700/60 bg-neutral-900/40 p-4 text-neutral-300">
        <div className="text-xs uppercase tracking-widest opacity-70">Direction of arrival</div>
        <div className="mt-1 text-lg font-semibold">No drone detected</div>
        {doa.reason && <div className="mt-1 text-sm opacity-80">{doa.reason}.</div>}
        <div className="mt-2 text-xs opacity-60 font-mono">
          band {Math.round(doa.bandHz.low)}–{Math.round(doa.bandHz.high)} Hz · detected{" "}
          {doa.detectedDevices.length} device{doa.detectedDevices.length === 1 ? "" : "s"}
        </div>
      </div>
    );
  }

  const conf = doa.confidence;
  const { tier, cls } = tone(conf);

  if (doa.mode === "bearing") {
    const deg = doa.bearingDeg ?? 0;
    return (
      <div className={`rounded-2xl border p-4 ${cls}`}>
        <div className="text-xs uppercase tracking-widest opacity-70">Direction of arrival (bearing only)</div>
        <div className="mt-1 text-2xl font-semibold tabular-nums">
          {compassFor(deg)} · {deg.toFixed(0)}°
        </div>
        <div className="mt-1 text-sm opacity-80">
          Two-device pair · confidence {conf.toFixed(2)} ({tier})
        </div>
        <div className="mt-2 text-xs opacity-60 font-mono">
          Front/back ambiguous — add a third positioned device for a full 2-D fix.
        </div>
        {doa.aliasingWarning && (
          <div className="mt-2 text-xs text-amber-200">
            Spatial aliasing above {Math.round(doa.spatialNyquistHz)} Hz — bearings may ghost.
          </div>
        )}
      </div>
    );
  }

  // mode === "fix"
  const x = doa.x ?? 0;
  const y = doa.y ?? 0;
  const bearingDeg = ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
  const distance = Math.hypot(x, y);
  const residual = doa.residualSeconds ?? 0;

  return (
    <div className={`rounded-2xl border p-4 ${cls}`}>
      <div className="text-xs uppercase tracking-widest opacity-70">Direction of arrival</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">
        {compassFor(bearingDeg)} · {bearingDeg.toFixed(0)}°
      </div>
      <div className="mt-1 text-sm opacity-80">
        {distance.toFixed(1)} m from the layout center · confidence {conf.toFixed(2)} ({tier})
      </div>
      <div className="mt-2 text-xs opacity-60 font-mono">
        {doa.pairCount} pair{doa.pairCount === 1 ? "" : "s"} · TDOA residual {(residual * 1e3).toFixed(2)} ms
        {doa.track && ` · ${doa.track.length}-frame track`}
      </div>
      {doa.aliasingWarning && (
        <div className="mt-2 text-xs text-amber-200">
          Spatial aliasing above {Math.round(doa.spatialNyquistHz)} Hz — wider mic spacing would help.
        </div>
      )}
      {tier === "low" && (
        <div className="mt-2 text-xs opacity-80">
          Low confidence usually means the recording was too short, the source was quiet,
          or indoor reflections smeared the cross-correlation peaks. Try a longer capture
          with the source clearly audible to all phones.
        </div>
      )}
    </div>
  );
}
