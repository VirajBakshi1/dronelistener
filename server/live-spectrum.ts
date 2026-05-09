// Live spectrum frames for the admin dashboard's per-device mini-spectrogram.
//
// Each incoming binary audio frame is appended to a per-device ring buffer.
// Roughly every 100 ms we run a 256-bin FFT on the latest 2048 samples, take
// log magnitude, normalize to 0..1 against a fixed −60 dB floor, and ship a
// {type:"spectrum"} message to the admin only. We intentionally don't
// broadcast spectra to listeners.
import { createRequire } from "node:module";
const cjsRequire = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fftJs: any = cjsRequire("fft-js");

import { SAMPLE_RATE } from "../lib/protocol";

const FFT_SIZE = 2048; // 42.7 ms @ 48 kHz; bin = 23.4 Hz
const OUT_BINS = 128; // mini-spectrogram resolution
const MIN_INTERVAL_MS = 90; // ~10 Hz cap per device
const FLOOR_DB = -60;

type Buf = {
  samples: Float32Array;
  writeIdx: number;
  filled: number;
  lastEmitMs: number;
};

const bufs = new Map<string, Buf>();

const window = (() => {
  const w = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  return w;
})();

/** Append PCM samples for a device. Returns a normalized 0..1 spectrum if it
 * is time to emit, else null. Emits at most ~10 Hz per device.
 */
export function pushPcmAndMaybeEmit(deviceId: string, pcm: Buffer): { bins: number[]; ts: number } | null {
  let b = bufs.get(deviceId);
  if (!b) {
    b = { samples: new Float32Array(FFT_SIZE), writeIdx: 0, filled: 0, lastEmitMs: 0 };
    bufs.set(deviceId, b);
  }
  // Decode Int16LE → Float32 [-1, 1] into the ring.
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const sampleCount = Math.floor(pcm.byteLength / 2);
  for (let i = 0; i < sampleCount; i++) {
    const s = view.getInt16(i * 2, true) / 0x8000;
    b.samples[b.writeIdx] = s;
    b.writeIdx = (b.writeIdx + 1) % FFT_SIZE;
    if (b.filled < FFT_SIZE) b.filled++;
  }

  const now = Date.now();
  if (b.filled < FFT_SIZE) return null;
  if (now - b.lastEmitMs < MIN_INTERVAL_MS) return null;
  b.lastEmitMs = now;

  // Linearize the ring into the FFT input, applying the Hann window.
  const buf = new Array<number>(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    const idx = (b.writeIdx + i) % FFT_SIZE;
    buf[i] = b.samples[idx] * window[i];
  }
  const spectrum = fftJs.fft(buf) as [number, number][];
  const half = FFT_SIZE / 2;
  // Reduce the half-spectrum to OUT_BINS by averaging power within bin groups.
  const out = new Array<number>(OUT_BINS);
  const groupSize = half / OUT_BINS;
  for (let k = 0; k < OUT_BINS; k++) {
    const start = Math.floor(k * groupSize);
    const end = Math.floor((k + 1) * groupSize);
    let sum = 0;
    for (let j = start; j < end; j++) {
      const re = spectrum[j][0];
      const im = spectrum[j][1];
      sum += re * re + im * im;
    }
    const mean = sum / Math.max(1, end - start);
    const db = mean > 0 ? 10 * Math.log10(mean) : FLOOR_DB;
    // Map db (FLOOR_DB..0) → 0..1, with light gain so quiet rooms still show.
    out[k] = Math.max(0, Math.min(1, (db - FLOOR_DB) / -FLOOR_DB));
  }
  return { bins: out, ts: now };
}

export function clearLiveSpectrum(deviceId: string): void {
  bufs.delete(deviceId);
}

export function clearAllLiveSpectrum(): void {
  bufs.clear();
}

void SAMPLE_RATE; // Sample rate is fixed; bins are uniform in fraction of Nyquist.
