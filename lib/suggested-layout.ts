// Recommended mic layout for N devices.
//
// For TDOA-based drone localization the dominant constraint is the spatial
// Nyquist criterion: above c/(2·d) any pair aliases. Drones produce strong
// content from ~150 Hz (BPF) up to several kHz (motor harmonics), so we want
// enough Nyquist headroom to cover at least the BPF + first harmonic without
// aliasing — Ghouli (2026) targets ~1.1 kHz (15 cm spacing); we relax that
// slightly to 600 Hz (~28 cm spacing) so the geometry isn't impossibly tight
// for handheld phones.
//
// Geometry for N ≥ 3: regular polygon (equilateral triangle, square, regular
// pentagon, hexagon …). Devices on a line have a degenerate hyperbola — two
// possible source positions mirror about the line — so collinear is avoided.
//
// All positions are in meters, with the array center at the origin and the
// "first" device placed at +y (north).

const SPEED_OF_SOUND = 343.0;
const TARGET_NYQUIST_HZ = 600;
// Side length of the polygon = max nearest-neighbor pair distance, which is
// what the spatial Nyquist criterion is measured against.
export const TARGET_PAIR_SPACING_M = SPEED_OF_SOUND / (2 * TARGET_NYQUIST_HZ);

export type Position = { x: number; y: number };

export function suggestedRadius(n: number): number {
  if (n < 2) return 0;
  if (n === 2) return TARGET_PAIR_SPACING_M / 2;
  // For a regular N-gon, side = 2 R sin(π/N).
  return TARGET_PAIR_SPACING_M / (2 * Math.sin(Math.PI / n));
}

export function suggestedPositions(n: number): Position[] {
  if (n < 1) return [];
  if (n === 1) return [{ x: 0, y: 0 }];
  if (n === 2) {
    const r = suggestedRadius(2);
    // Two devices on the +y axis (north-south baseline). Front/back ambiguous.
    return [{ x: 0, y: r }, { x: 0, y: -r }];
  }
  const r = suggestedRadius(n);
  const out: Position[] = [];
  for (let i = 0; i < n; i++) {
    // First device at +y (north), then evenly spaced clockwise.
    const theta = Math.PI / 2 - (2 * Math.PI * i) / n;
    out.push({
      x: round3(r * Math.cos(theta)),
      y: round3(r * Math.sin(theta)),
    });
  }
  return out;
}

export function suggestedDescription(n: number): string {
  if (n < 2) return "Add at least 2 devices to localize.";
  if (n === 2) {
    const d = (suggestedRadius(2) * 2 * 100).toFixed(0);
    return `Two devices · ${d} cm apart, on a north-south line. Bearing only (front/back ambiguous).`;
  }
  const side = (TARGET_PAIR_SPACING_M * 100).toFixed(0);
  const shape =
    n === 3 ? "equilateral triangle" :
    n === 4 ? "square" :
    n === 5 ? "regular pentagon" :
    n === 6 ? "regular hexagon" :
    `regular ${n}-gon`;
  return `${shape} · ${side} cm sides · spatial Nyquist ${TARGET_NYQUIST_HZ} Hz (covers BPF + 1st harmonic).`;
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
