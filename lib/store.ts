// Client-side session state. Each page (admin / listener) hydrates this from
// WebSocket events and exposes a few setters for UI code.
import { create } from "zustand";
import type {
  AnalysisResult,
  DeviceInfo,
  DoaResultMsg,
  RecordingState,
  Role,
} from "./protocol";

type LevelSnapshot = { rms: number; peak: number; ts: number };
type SpectrumSnapshot = { bins: number[]; ts: number };
export type DoaResult = DoaResultMsg;

type State = {
  myDeviceId: string | null;
  myLabel: string | null;
  myRole: Role | null;
  connectionStatus: "connecting" | "open" | "closed";
  devices: DeviceInfo[];
  recording: RecordingState;
  // Admin view: latest level + a short rolling spectrum buffer per device.
  levels: Record<string, LevelSnapshot>;
  spectrums: Record<string, SpectrumSnapshot[]>;
  analyses: Record<string, AnalysisResult>;
  sessionFolder: string | null;
  doa: DoaResult | null;

  setSelf(id: string, label: string, role: Role): void;
  setLabel(label: string): void;
  setStatus(s: "connecting" | "open" | "closed"): void;
  setDevices(d: DeviceInfo[]): void;
  setRecording(r: RecordingState): void;
  setLevel(deviceId: string, lvl: LevelSnapshot): void;
  pushSpectrum(deviceId: string, snap: SpectrumSnapshot): void;
  setAnalysis(result: AnalysisResult): void;
  setSessionSummary(folder: string, results: AnalysisResult[]): void;
  setDoa(d: DoaResult | null): void;
  reset(): void;
};

const SPECTRUM_BUFFER = 50; // ~5s at 10 Hz

export const useStore = create<State>((set) => ({
  myDeviceId: null,
  myLabel: null,
  myRole: null,
  connectionStatus: "connecting",
  devices: [],
  recording: { active: false, sessionId: null, startedAt: null, targetStartMs: null },
  levels: {},
  spectrums: {},
  analyses: {},
  sessionFolder: null,
  doa: null,

  setSelf: (id, label, role) => set({ myDeviceId: id, myLabel: label, myRole: role }),
  setLabel: (label) => set({ myLabel: label }),
  setStatus: (s) => set({ connectionStatus: s }),
  setDevices: (d) => set((state) => {
    // Keep our own label in sync with the server (e.g. when admin renames us).
    let myLabel = state.myLabel;
    if (state.myDeviceId) {
      const me = d.find((x) => x.id === state.myDeviceId);
      if (me) myLabel = me.label;
    }
    return { devices: d, myLabel };
  }),
  setRecording: (r) => set({ recording: r }),
  setLevel: (deviceId, lvl) =>
    set((state) => ({ levels: { ...state.levels, [deviceId]: lvl } })),
  pushSpectrum: (deviceId, snap) =>
    set((state) => {
      const prev = state.spectrums[deviceId] ?? [];
      const next = prev.length >= SPECTRUM_BUFFER ? prev.slice(1) : prev.slice();
      next.push(snap);
      return { spectrums: { ...state.spectrums, [deviceId]: next } };
    }),
  setAnalysis: (result) =>
    set((state) => ({ analyses: { ...state.analyses, [result.deviceId]: result } })),
  setSessionSummary: (folder, results) =>
    set((state) => {
      const merged = { ...state.analyses };
      for (const r of results) merged[r.deviceId] = r;
      return { analyses: merged, sessionFolder: folder };
    }),
  setDoa: (d) => set({ doa: d }),
  reset: () =>
    set({
      myDeviceId: null,
      myLabel: null,
      myRole: null,
      devices: [],
      recording: { active: false, sessionId: null, startedAt: null, targetStartMs: null },
      levels: {},
      spectrums: {},
      analyses: {},
      sessionFolder: null,
      doa: null,
    }),
}));
