"use client";
// Scrolling spectrogram. Draws one column per spectrum frame received from
// the server. Each bin's magnitude is mapped to a color via a viridis-ish ramp.
//
// The store holds at most ~5s of frames (50 @ 10 Hz), so we just redraw the
// whole canvas on each render — cheap for these dimensions.
import { useEffect, useRef } from "react";
import { useStore } from "@/lib/store";

type Props = {
  deviceId: string;
  width?: number;
  height?: number;
  className?: string;
};

// A stable sentinel so the selector returns referentially equal values
// when no spectrum data exists yet. Without this, useSyncExternalStore
// flags the snapshot as unstable and refuses to render.
const EMPTY_FRAMES: Readonly<{ bins: number[]; ts: number }[]> = Object.freeze([]);

export function Spectrogram({ deviceId, width = 320, height = 80, className }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frames = useStore((s) => s.spectrums[deviceId] ?? EMPTY_FRAMES);
  const recording = useStore((s) => s.recording.active);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (frames.length === 0) {
      ctx.fillStyle = "#525252";
      ctx.font = "12px system-ui";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        recording ? "Listening…" : "Spectrogram appears during recording",
        canvas.width / 2,
        canvas.height / 2,
      );
      return;
    }

    const colWidth = canvas.width / frames.length;
    for (let f = 0; f < frames.length; f++) {
      const bins = frames[f].bins;
      const binCount = bins.length;
      const rowHeight = canvas.height / binCount;
      const x = f * colWidth;
      // Bins arrive low-frequency first; draw with low at the bottom.
      for (let b = 0; b < binCount; b++) {
        const v = bins[b]; // expected 0..1
        ctx.fillStyle = magnitudeColor(v);
        const y = canvas.height - (b + 1) * rowHeight;
        ctx.fillRect(x, y, Math.ceil(colWidth) + 1, Math.ceil(rowHeight) + 1);
      }
    }
  }, [frames, recording]);

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      className={`w-full rounded-md bg-neutral-950 ${className ?? ""}`}
    />
  );
}

function magnitudeColor(v: number): string {
  const x = Math.max(0, Math.min(1, v));
  // Approx viridis: dark purple -> teal -> yellow.
  const r = Math.round(68 + x * (253 - 68));
  const g = Math.round(1 + x * (231 - 1));
  const b = Math.round(84 + (1 - x) * (84 - 36));
  return `rgb(${r},${g},${b})`;
}
