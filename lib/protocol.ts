// Shared WebSocket message types between client and server.
//
// Control messages travel as JSON text frames.
// Audio frames travel as binary frames with a fixed-size header followed by
// little-endian Int16 PCM samples (mono, 48 kHz).
//
// Binary frame layout (all little-endian):
//   bytes  0..3   uint32  magic = 0x44524F4E ("DRON")
//   bytes  4..7   uint32  sequence number
//   bytes  8..15  float64 capture timestamp (ms since epoch, client clock)
//   bytes 16..N            Int16 PCM samples
export const AUDIO_MAGIC = 0x44524f4e;
export const AUDIO_HEADER_BYTES = 16;
export const SAMPLE_RATE = 48000;
export const FRAME_MS = 100;
export const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000; // 4800

export type Role = "admin" | "listener";

export type DeviceInfo = {
  id: string;
  label: string;
  role: Role;
  connected: boolean;
  lastSeen: number;
};

export type RecordingState = {
  active: boolean;
  sessionId: string | null;
  startedAt: number | null;
  targetStartMs: number | null;
};

export type AnalysisResult = {
  deviceId: string;
  centerHz: number;
  bandwidthHz: number;
  score: number; // 0..1 tonal score (heuristic)
  paprDb: number;
  flatness: number;
  wavPath: string;
  // Drone classifier outputs (server/classifier.ts). Present when classifier ran.
  bpfHz?: number;             // estimated blade-passage fundamental
  harmonicCount?: number;     // harmonics 1..6 found above local floor
  cepstrumPeak?: number;      // cepstrum peak/baseline ratio in BPF quefrency band
  persistenceFraction?: number; // fraction of frames with stable f0
  isDroneCandidate?: boolean; // structural drone gate (overrides heuristic gate)
};

export type DoaPosition = { x: number; y: number };

export type DoaTrackPoint = {
  tSec: number;
  x: number;
  y: number;
  confidence: number;
  pairCount: number;
};

// `mode` is set by the server based on how many devices passed the detection
// gate and have admin-supplied positions:
//   "fix"          ≥3 detected → 2-D source position (x, y)
//   "bearing"      2 detected   → azimuth-only from a single pair
//   "no-detection" ≤1 detected  → nothing meaningful to report
export type DoaResultMsg = {
  mode: "fix" | "bearing" | "no-detection";
  // Common
  confidence: number;
  pairCount: number;
  detectedDevices: string[];
  bandHz: { low: number; high: number };
  spatialNyquistHz: number;
  aliasingWarning: boolean;
  reason?: string;
  // "fix" mode
  x?: number;
  y?: number;
  residualSeconds?: number;
  track?: DoaTrackPoint[];
  // "bearing" mode
  bearingDeg?: number;
  bearingPair?: [string, string];
};

// ---- Server -> Client messages ----
export type ServerMessage =
  | { type: "welcome"; deviceId: string; role: Role; label: string; adminToken: string }
  | { type: "device-list"; devices: DeviceInfo[] }
  | { type: "recording-state"; state: RecordingState }
  | { type: "start"; sessionId: string; targetStartMs: number }
  | { type: "stop"; sessionId: string }
  | { type: "level"; deviceId: string; rms: number; peak: number; ts: number }
  | { type: "spectrum"; deviceId: string; bins: number[]; ts: number }
  | { type: "analysis"; result: AnalysisResult }
  | { type: "session-summary"; sessionId: string; results: AnalysisResult[]; folder: string }
  | { type: "doa"; result: DoaResultMsg | null }
  | { type: "error"; message: string };

// ---- Client -> Server messages ----
export type ClientMessage =
  | { type: "hello"; adminToken?: string; userAgent?: string; requestedRole?: Role }
  | { type: "rename"; deviceId: string; label: string }
  | { type: "start-request" }
  | { type: "stop-request" }
  | { type: "level"; rms: number; peak: number; ts: number }
  | { type: "set-positions"; positions: Record<string, DoaPosition> };
