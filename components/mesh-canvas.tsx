"use client";
// SVG canvas where the admin places each phone on a 2D map (meters).
// Pins are draggable while NOT recording; locked during a session.
// Renders an optional source dot + bearing arrow once DOA results land.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { useGeoStore } from "@/lib/geometry-store";
import type { DeviceInfo } from "@/lib/protocol";
import { suggestedDescription, suggestedPositions } from "@/lib/suggested-layout";

type Props = {
  devices: DeviceInfo[];
  locked: boolean;
};

const PIN_RADIUS = 14;

export function MeshCanvas({ devices, locked }: Props) {
  const positions = useGeoStore((s) => s.positions);
  const scale = useGeoStore((s) => s.scaleMeters);
  const setScale = useGeoStore((s) => s.setScale);
  const setPosition = useGeoStore((s) => s.setPosition);
  const setPositions = useGeoStore((s) => s.setPositions);
  const ensureDefaults = useGeoStore((s) => s.ensureDefaults);
  const doa = useStore((s) => s.doa);

  function applyIdealLayout() {
    const ids = devices.map((d) => d.id);
    const ideal = suggestedPositions(ids.length);
    if (ideal.length === 0) return;
    // The ideal spacing is on the order of 28 cm; if the canvas scale is
    // wider than 1 m, zoom in so the layout is visible.
    const maxAbs = ideal.reduce((m, p) => Math.max(m, Math.abs(p.x), Math.abs(p.y)), 0);
    const desiredScale = Math.max(0.5, Math.ceil(maxAbs * 5) / 2); // ~5× the layout extent, rounded up to 0.5 m
    if (desiredScale < scale) setScale(desiredScale);
    const map: Record<string, { x: number; y: number }> = {};
    ids.forEach((id, i) => {
      map[id] = ideal[i];
    });
    setPositions(map);
  }

  const svgRef = useRef<SVGSVGElement | null>(null);
  const [size, setSize] = useState({ w: 320, h: 320 });
  const [dragging, setDragging] = useState<string | null>(null);

  // Make sure every connected device has a default placement on the ring.
  useEffect(() => {
    ensureDefaults(devices.map((d) => d.id));
  }, [devices, ensureDefaults]);

  // Track the rendered canvas size for accurate hit-testing.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const px = useMemo(() => {
    // World (meters) <-> pixels. World extents are ±scale on both axes.
    const W = size.w;
    const H = size.h;
    const side = Math.min(W, H);
    const ox = W / 2;
    const oy = H / 2;
    const pxPerM = side / (2 * scale);
    return {
      W,
      H,
      side,
      pxPerM,
      toPx(p: { x: number; y: number }) {
        return { x: ox + p.x * pxPerM, y: oy - p.y * pxPerM };
      },
      toM(p: { x: number; y: number }) {
        return { x: (p.x - ox) / pxPerM, y: -(p.y - oy) / pxPerM };
      },
    };
  }, [size, scale]);

  function onPointerDown(e: React.PointerEvent<SVGCircleElement>, id: string) {
    if (locked) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    setDragging(id);
  }
  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (!dragging) return;
    const svg = svgRef.current;
    if (!svg) return;
    const r = svg.getBoundingClientRect();
    const m = px.toM({ x: e.clientX - r.left, y: e.clientY - r.top });
    setPosition(dragging, m);
  }
  function onPointerUp() {
    setDragging(null);
  }

  // Compass bearing (0° = north / +y, clockwise). Two cases produce a
  // bearing: a "fix" gives x/y → atan2; a "bearing" mode gives bearingDeg
  // directly. "no-detection" gives nothing.
  const fix = doa && doa.mode === "fix" && doa.x != null && doa.y != null
    ? { x: doa.x, y: doa.y }
    : null;
  const bearingDeg =
    fix
      ? ((Math.atan2(fix.x, fix.y) * 180) / Math.PI + 360) % 360
      : doa && doa.mode === "bearing" && doa.bearingDeg != null
        ? doa.bearingDeg
        : null;
  const distance = fix ? Math.hypot(fix.x, fix.y) : null;

  return (
    <div className="rounded-2xl border border-neutral-800 bg-neutral-900/60 p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="text-sm font-semibold">Mesh layout</div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={locked || devices.length < 2}
            onClick={applyIdealLayout}
            className="text-xs rounded-lg border border-neutral-700 hover:border-emerald-500/60 disabled:opacity-40 disabled:hover:border-neutral-700 px-2.5 py-1"
            title="Snap all devices to the recommended polygon layout for drone work"
          >
            Snap to ideal layout
          </button>
          <label className="flex items-center gap-2 text-xs text-neutral-400">
            <span>scale: {scale} m</span>
            <input
              type="range"
              min={1}
              max={30}
              step={1}
              value={scale}
              disabled={locked}
              onChange={(e) => setScale(Number(e.target.value))}
              className="w-32 accent-emerald-500"
            />
          </label>
        </div>
      </div>
      {devices.length >= 2 && !locked && (
        <div className="mt-1 text-[11px] text-neutral-500">
          Recommended: {suggestedDescription(devices.length)}
        </div>
      )}

      <div className="mt-3 aspect-square w-full">
        <svg
          ref={svgRef}
          className={`h-full w-full select-none ${locked ? "" : "cursor-grab"}`}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerUp}
          viewBox={`0 0 ${size.w} ${size.h}`}
          preserveAspectRatio="none"
        >
          {/* grid */}
          <defs>
            <pattern
              id="meshGrid"
              width={px.pxPerM}
              height={px.pxPerM}
              patternUnits="userSpaceOnUse"
              x={px.W / 2}
              y={px.H / 2}
            >
              <path
                d={`M ${px.pxPerM} 0 L 0 0 0 ${px.pxPerM}`}
                fill="none"
                stroke="rgb(38,38,38)"
                strokeWidth="1"
              />
            </pattern>
          </defs>
          <rect x="0" y="0" width={px.W} height={px.H} fill="rgb(10,10,10)" />
          <rect x="0" y="0" width={px.W} height={px.H} fill="url(#meshGrid)" />

          {/* axes */}
          <line
            x1={px.W / 2}
            y1={0}
            x2={px.W / 2}
            y2={px.H}
            stroke="rgb(64,64,64)"
            strokeDasharray="2 4"
          />
          <line
            x1={0}
            y1={px.H / 2}
            x2={px.W}
            y2={px.H / 2}
            stroke="rgb(64,64,64)"
            strokeDasharray="2 4"
          />
          <text x={px.W / 2 + 6} y={14} className="fill-neutral-500" fontSize="10">
            N
          </text>

          {/* device pins */}
          {devices.map((d) => {
            const p = positions[d.id];
            if (!p) return null;
            const xy = px.toPx(p);
            return (
              <g key={d.id}>
                <circle
                  cx={xy.x}
                  cy={xy.y}
                  r={PIN_RADIUS}
                  fill={dragging === d.id ? "rgb(16,185,129)" : "rgb(38,38,38)"}
                  stroke="rgb(229,229,229)"
                  strokeWidth="2"
                  onPointerDown={(e) => onPointerDown(e, d.id)}
                  className={locked ? "cursor-not-allowed" : "cursor-grab active:cursor-grabbing"}
                />
                <text
                  x={xy.x}
                  y={xy.y + 4}
                  fontSize="11"
                  textAnchor="middle"
                  className="fill-neutral-100 pointer-events-none"
                >
                  {d.label.replace(/^.*?-/, "").slice(0, 4)}
                </text>
                <text
                  x={xy.x}
                  y={xy.y + PIN_RADIUS + 12}
                  fontSize="10"
                  textAnchor="middle"
                  className="fill-neutral-400 pointer-events-none"
                >
                  {d.label}
                </text>
              </g>
            );
          })}

          {/* DOA result overlay */}
          {fix && (
            <DoaOverlay
              source={fix}
              track={doa?.mode === "fix" ? doa.track : undefined}
              confidence={doa!.confidence}
              toPx={px.toPx}
            />
          )}
          {!fix && bearingDeg != null && (
            <BearingOverlay bearingDeg={bearingDeg} confidence={doa!.confidence} viewW={px.W} viewH={px.H} />
          )}
        </svg>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-neutral-400">
        <div>
          {locked ? "Locked while recording" : "Drag pins to match phone positions"}
        </div>
        <div className="text-right">
          {!doa || doa.mode === "no-detection"
            ? doa?.reason ?? "no DOA result yet"
            : doa.mode === "fix"
              ? `bearing ${bearingDeg!.toFixed(0)}°  ·  ${distance!.toFixed(1)} m  ·  conf ${doa.confidence.toFixed(2)}`
              : `bearing ${bearingDeg!.toFixed(0)}° (2-mic, range unknown)  ·  conf ${doa.confidence.toFixed(2)}`}
        </div>
      </div>
    </div>
  );
}

function DoaOverlay({
  source,
  track,
  confidence,
  toPx,
}: {
  source: { x: number; y: number };
  track?: { tSec: number; x: number; y: number; confidence: number }[];
  confidence: number;
  toPx: (p: { x: number; y: number }) => { x: number; y: number };
}) {
  const center = toPx({ x: 0, y: 0 });
  const target = toPx(source);
  const conf = Math.max(0, Math.min(1, confidence));
  const color = conf > 0.6 ? "#10b981" : conf > 0.3 ? "#f59e0b" : "#f87171";
  return (
    <g>
      {/* Track polyline (faint) */}
      {track && track.length > 1 && (
        <polyline
          fill="none"
          stroke={color}
          strokeOpacity={0.45}
          strokeWidth={1.5}
          strokeDasharray="3 3"
          points={track.map((t) => {
            const p = toPx({ x: t.x, y: t.y });
            return `${p.x},${p.y}`;
          }).join(" ")}
        />
      )}
      {/* Track points */}
      {track && track.map((t, idx) => {
        const p = toPx({ x: t.x, y: t.y });
        const c = Math.max(0, Math.min(1, t.confidence));
        return (
          <circle
            key={idx}
            cx={p.x}
            cy={p.y}
            r={3}
            fill={color}
            fillOpacity={0.2 + 0.5 * c}
          />
        );
      })}
      <line
        x1={center.x}
        y1={center.y}
        x2={target.x}
        y2={target.y}
        stroke={color}
        strokeWidth={2}
        markerEnd="url(#doaArrow)"
      />
      <defs>
        <marker
          id="doaArrow"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="8"
          markerHeight="8"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill={color} />
        </marker>
      </defs>
      <circle cx={target.x} cy={target.y} r={8} fill={color} fillOpacity={0.4} stroke={color} strokeWidth={2} />
    </g>
  );
}

function BearingOverlay({
  bearingDeg,
  confidence,
  viewW,
  viewH,
}: {
  bearingDeg: number;
  confidence: number;
  viewW: number;
  viewH: number;
}) {
  const conf = Math.max(0, Math.min(1, confidence));
  const color = conf > 0.6 ? "#10b981" : conf > 0.3 ? "#f59e0b" : "#f87171";
  // Draw a long arrow from center along the bearing — range is unknown so we
  // extend to the canvas edge.
  const cx = viewW / 2;
  const cy = viewH / 2;
  const rad = (bearingDeg * Math.PI) / 180;
  const len = Math.hypot(viewW, viewH);
  const x2 = cx + Math.sin(rad) * len;
  const y2 = cy - Math.cos(rad) * len;
  return (
    <g>
      <defs>
        <marker
          id="doaArrow"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="8"
          markerHeight="8"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill={color} />
        </marker>
      </defs>
      <line
        x1={cx}
        y1={cy}
        x2={x2}
        y2={y2}
        stroke={color}
        strokeWidth={2}
        strokeDasharray="6 4"
        markerEnd="url(#doaArrow)"
      />
    </g>
  );
}
