// Admin-side store for device positions on the mesh map. Persisted to
// localStorage so re-opening the admin page restores the layout.
//
// Coordinates are in meters; (0,0) is the canvas center. The "scale" is the
// half-extent of the visible square in meters (a scale of 5 means the canvas
// shows from -5..+5 m on each axis, i.e. 10 m × 10 m total).
"use client";
import { useEffect } from "react";
import { create } from "zustand";

const STORAGE_KEY = "dronelisten.geometry.v1";

export type Pos2D = { x: number; y: number };

type Persisted = {
  scaleMeters: number;
  positions: Record<string, Pos2D>;
};

type GeoState = {
  scaleMeters: number;
  positions: Record<string, Pos2D>;
  setScale(scale: number): void;
  setPosition(deviceId: string, pos: Pos2D): void;
  setPositions(map: Record<string, Pos2D>): void;
  resetPosition(deviceId: string): void;
  /** Ensure every connected device has a position. Unplaced devices get a
   * default slot on a circle so they show up immediately. */
  ensureDefaults(deviceIds: string[]): void;
};

const defaultScale = 5;

export const useGeoStore = create<GeoState>((set, get) => ({
  scaleMeters: defaultScale,
  positions: {},
  setScale: (scaleMeters) =>
    set((s) => {
      const next = { ...s, scaleMeters };
      persist(next);
      return { scaleMeters };
    }),
  setPosition: (deviceId, pos) =>
    set((s) => {
      const positions = { ...s.positions, [deviceId]: clamp(pos, s.scaleMeters) };
      persist({ scaleMeters: s.scaleMeters, positions });
      return { positions };
    }),
  setPositions: (map) =>
    set((s) => {
      const positions: Record<string, Pos2D> = { ...s.positions };
      for (const [id, p] of Object.entries(map)) positions[id] = clamp(p, s.scaleMeters);
      persist({ scaleMeters: s.scaleMeters, positions });
      return { positions };
    }),
  resetPosition: (deviceId) =>
    set((s) => {
      const positions = { ...s.positions };
      delete positions[deviceId];
      persist({ scaleMeters: s.scaleMeters, positions });
      return { positions };
    }),
  ensureDefaults: (deviceIds) => {
    const { positions, scaleMeters } = get();
    const missing = deviceIds.filter((id) => !(id in positions));
    if (missing.length === 0) return;
    const all = deviceIds.length;
    const ringRadius = Math.max(0.5, scaleMeters * 0.6);
    const next: Record<string, Pos2D> = { ...positions };
    deviceIds.forEach((id, idx) => {
      if (id in next) return;
      const theta = (2 * Math.PI * idx) / all - Math.PI / 2;
      next[id] = { x: ringRadius * Math.cos(theta), y: ringRadius * Math.sin(theta) };
    });
    persist({ scaleMeters, positions: next });
    set({ positions: next });
    void missing;
  },
}));

function clamp(p: Pos2D, scale: number): Pos2D {
  return {
    x: Math.max(-scale, Math.min(scale, p.x)),
    y: Math.max(-scale, Math.min(scale, p.y)),
  };
}

function persist(snapshot: Persisted): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    /* storage full or denied — non-fatal */
  }
}

/** Hydrate the store from localStorage on first mount. Call from a client
 * component (e.g. AdminPage) inside a one-shot useEffect. */
export function useHydrateGeoStore(): void {
  const setScale = useGeoStore((s) => s.setScale);
  const setPositions = useGeoStore((s) => s.setPositions);
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<Persisted>;
      if (typeof parsed.scaleMeters === "number" && parsed.scaleMeters > 0) {
        setScale(parsed.scaleMeters);
      }
      if (parsed.positions && typeof parsed.positions === "object") {
        setPositions(parsed.positions);
      }
    } catch {
      /* ignore corrupt persisted state */
    }
  }, [setScale, setPositions]);
}
