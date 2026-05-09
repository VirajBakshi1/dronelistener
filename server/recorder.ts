// Per-session WAV writer. Each device gets its own file in the session folder.
// The actual analysis (adaptive frequency tuning) runs after closeSession.
//
// Time-aligned writes: each frame carries a `captureTs` (client wall-clock ms)
// taken at the moment the worklet finished filling its 100 ms buffer. The
// session has a `targetStartMs` from session.startRecording(). For the first
// frame of each device we compute the offset from session start and prepend
// that many silent samples (or trim, if the device started slightly early).
// Later frames just append. This relies on client clocks being NTP-synced —
// modern phones generally are within ~10 ms.
import { promises as fs } from "node:fs";
import path from "node:path";
import { FRAME_MS, SAMPLE_RATE } from "../lib/protocol";
import { session } from "./session";

type DeviceWriter = {
  deviceId: string;
  label: string;
  filePath: string;
  // Hold all PCM in memory for the session, write the WAV at close. Sessions
  // are usually short (seconds to a few minutes) so this is acceptable; for
  // long captures we'd switch to streaming WAV writes.
  samples: number[];
  lastSeq: number;
  totalFrames: number;
  // Sync metadata
  firstFrameAligned: boolean;
  leadingPadSamples: number; // for diagnostics; >=0 means we padded
  trimmedHeadSamples: number; // >=0 means we dropped that many from the first frame
};

type FinalizedFile = {
  deviceId: string;
  label: string;
  filePath: string;
  leadingPadSamples: number;
  trimmedHeadSamples: number;
};

type Recorder = {
  openSession(folder: string): void;
  appendFrame(deviceId: string, seq: number, captureTs: number, pcm: Buffer): void;
  closeSession(folder: string, sessionId: string): Promise<void>;
  onSessionFinalized(cb: (folder: string, sessionId: string, files: FinalizedFile[]) => void): void;
};

let writers = new Map<string, DeviceWriter>();
let activeFolder: string | null = null;
let finalizeCb: ((folder: string, sessionId: string, files: FinalizedFile[]) => void) | null = null;

const FRAME_SAMPLES_LOCAL = (SAMPLE_RATE * FRAME_MS) / 1000;

export const recorder: Recorder = {
  openSession(folder) {
    activeFolder = folder;
    writers = new Map();
  },

  appendFrame(deviceId, seq, captureTs, pcm) {
    if (!activeFolder) return;
    let w = writers.get(deviceId);
    if (!w) {
      const dev = session.devices.get(deviceId);
      const safeLabel = (dev?.label ?? deviceId).replace(/[^a-z0-9_-]+/gi, "_");
      w = {
        deviceId,
        label: dev?.label ?? deviceId,
        filePath: path.join(activeFolder, `device_${safeLabel}.wav`),
        samples: [],
        lastSeq: -1,
        totalFrames: 0,
        firstFrameAligned: false,
        leadingPadSamples: 0,
        trimmedHeadSamples: 0,
      };
      writers.set(deviceId, w);
    }

    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const sampleCount = Math.floor(pcm.byteLength / 2);

    if (!w.firstFrameAligned) {
      w.firstFrameAligned = true;
      const targetMs = session.recording.targetStartMs;
      if (targetMs != null) {
        // captureTs is the wall-clock when this frame *finished* filling.
        // Frame's first sample was captured at captureTs - FRAME_MS.
        const frameStartMs = captureTs - FRAME_MS;
        const offsetMs = frameStartMs - targetMs;
        const offsetSamples = Math.round((offsetMs * SAMPLE_RATE) / 1000);
        if (offsetSamples > 0) {
          // Device started capturing AFTER session start → pad silence.
          w.leadingPadSamples = offsetSamples;
          for (let i = 0; i < offsetSamples; i++) w.samples.push(0);
        } else if (offsetSamples < 0) {
          // Device started capturing BEFORE session start (e.g. clock skew or
          // it grabbed a buffer just before the broadcast arrived). Trim the
          // leading samples of THIS frame.
          const drop = Math.min(-offsetSamples, sampleCount);
          w.trimmedHeadSamples = drop;
          for (let i = drop; i < sampleCount; i++) {
            w.samples.push(view.getInt16(i * 2, true));
          }
          w.lastSeq = seq;
          w.totalFrames += 1;
          return;
        }
      }
    }

    // Detect dropped/late frames by sequence number and pad with silence so
    // sample index continues to map cleanly to wall-clock time.
    if (w.lastSeq >= 0 && seq > w.lastSeq + 1) {
      const missing = seq - w.lastSeq - 1;
      for (let i = 0; i < missing * FRAME_SAMPLES_LOCAL; i++) w.samples.push(0);
    }

    for (let i = 0; i < sampleCount; i++) {
      w.samples.push(view.getInt16(i * 2, true));
    }
    w.lastSeq = seq;
    w.totalFrames += 1;
  },

  async closeSession(folder, sessionId) {
    if (folder !== activeFolder) return;
    const finalized: FinalizedFile[] = [];
    await fs.mkdir(folder, { recursive: true });

    // wavefile is CommonJS; load it lazily so server.ts doesn't pay the cost
    // until a session actually ends.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { WaveFile } = require("wavefile");

    for (const w of writers.values()) {
      if (w.samples.length === 0) continue;
      const wav = new WaveFile();
      wav.fromScratch(1, SAMPLE_RATE, "16", w.samples);
      await fs.writeFile(w.filePath, wav.toBuffer());
      finalized.push({
        deviceId: w.deviceId,
        label: w.label,
        filePath: w.filePath,
        leadingPadSamples: w.leadingPadSamples,
        trimmedHeadSamples: w.trimmedHeadSamples,
      });
      console.log(
        `Wrote ${w.filePath} (${w.samples.length} samples, ` +
        `${(w.samples.length / SAMPLE_RATE).toFixed(2)}s, ` +
        `pad=${w.leadingPadSamples} trim=${w.trimmedHeadSamples})`,
      );
    }

    writers = new Map();
    activeFolder = null;
    finalizeCb?.(folder, sessionId, finalized);
  },

  onSessionFinalized(cb) {
    finalizeCb = cb;
  },
};
