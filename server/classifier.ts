// Structural drone-vs-noise classifier — pure DSP, no ML / no training data.
//
// Why this exists: the existing PAPR/flatness gate rejects broadband noise but
// happily accepts ANY tonal source — fans, sirens, electric motors, music.
// A multirotor has a far more specific fingerprint:
//
//   1. A harmonic comb at the blade-passage frequency f_BPF = N_blades * f_rotor
//      (typically 100–400 Hz). Six-plus evenly-spaced peaks.
//   2. The comb persists for hundreds of milliseconds with stable spacing
//      (rotor RPM drifts slowly via the flight controller).
//   3. A broadband shoulder under the comb from turbulent airflow.
//
// We test for (1) and (2). (3) is a nice-to-have but the comb test alone is a
// strong discriminator vs. non-rotor tonal sources.
//
// Two complementary tests:
//   - Cepstrum: a harmonic comb at f produces a peak at quefrency 1/f. One
//     scalar tells you "how comb-like is this spectrum at this period."
//   - Harmonic Product Spectrum (HPS): for each candidate fundamental, multiply
//     |X[k]|·|X[2k]|·|X[3k]|·…  True harmonics reinforce; spurious peaks cancel.
//
// We require BOTH to pass on ≥40% of frames within a recording, with the
// estimated f0 stable to within ±5% of the median.
//
// Honest caveats:
//   - Other rotor-driven sources (helicopters, lawnmowers, single-rotor RC)
//     ARE genuinely similar and will pass this test. Distinguishing them from
//     a quadcopter requires either ML or a finer feature (sideband structure
//     from inter-rotor beating).
//   - A pure single-tone (e.g. test signal generator) will be rejected — no
//     harmonics — which is the desired behavior.
import { createRequire } from "node:module";
const cjsRequire = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fftJs: any = cjsRequire("fft-js");

import { SAMPLE_RATE } from "../lib/protocol";

// Search range for the fundamental BPF.
const BPF_MIN_HZ = 80;
const BPF_MAX_HZ = 500;
// Number of harmonics to look for (and check above noise floor).
const HARMONIC_COUNT_K = 6;
// Per-frame thresholds.
const MIN_HARMONICS_ABOVE_FLOOR = 3;
const HARMONIC_FLOOR_DB = 6;
// Frame size: 4096 @ 48 kHz = 85 ms; 50 % overlap.
const FFT_SIZE = 4096;
const FFT_HOP = FFT_SIZE / 2;
// Aggregated thresholds.
const MIN_PERSISTENCE_FRACTION = 0.4;
const F0_STABILITY_TOLERANCE = 0.05; // ±5 %

export type ClassificationResult = {
  bpfHz: number;
  harmonicCount: number;
  cepstrumPeak: number;
  persistenceFraction: number;
  isDroneCandidate: boolean;
};

type FrameResult = {
  f0: number;
  harmonicCount: number;
  cepstrumPeak: number;
};

export function classifyDrone(samples: Float32Array, sampleRate = SAMPLE_RATE): ClassificationResult {
  if (samples.length < FFT_SIZE * 2) {
    return empty();
  }
  // Skip 200 ms at each end to dodge start/stop transients.
  const trim = Math.min(Math.floor(sampleRate * 0.2), Math.floor(samples.length / 4));
  const inner = samples.subarray(trim, samples.length - trim);

  const window = hann(FFT_SIZE);
  const frames: FrameResult[] = [];
  const buf = new Array<number>(FFT_SIZE);

  for (let start = 0; start + FFT_SIZE <= inner.length; start += FFT_HOP) {
    for (let i = 0; i < FFT_SIZE; i++) buf[i] = inner[start + i] * window[i];
    const spectrum = fftJs.fft(buf) as [number, number][];
    const half = FFT_SIZE / 2;
    const mag = new Float32Array(half);
    for (let k = 0; k < half; k++) {
      const re = spectrum[k][0];
      const im = spectrum[k][1];
      mag[k] = Math.sqrt(re * re + im * im);
    }
    const fr = analyzeFrame(mag, sampleRate);
    if (fr) frames.push(fr);
  }

  if (frames.length === 0) return empty();

  // Median f0 across frames; persistence = fraction within ±5 % of median.
  const f0s = frames.map((f) => f.f0).sort((a, b) => a - b);
  const median = f0s[Math.floor(f0s.length / 2)];
  let consistent = 0;
  for (const f of frames) {
    if (median > 0 && Math.abs(f.f0 - median) / median <= F0_STABILITY_TOLERANCE) {
      consistent++;
    }
  }
  const persistenceFraction = consistent / frames.length;

  // Median harmonic count and cepstrum peak among frames whose f0 matches the
  // recording-level median (so "good" frames vote, transients are excluded).
  const goodFrames = frames.filter(
    (f) => median > 0 && Math.abs(f.f0 - median) / median <= F0_STABILITY_TOLERANCE,
  );
  const sortedHc = goodFrames.map((f) => f.harmonicCount).sort((a, b) => a - b);
  const sortedCep = goodFrames.map((f) => f.cepstrumPeak).sort((a, b) => a - b);
  const harmonicCount = sortedHc.length > 0 ? sortedHc[Math.floor(sortedHc.length / 2)] : 0;
  const cepstrumPeak = sortedCep.length > 0 ? sortedCep[Math.floor(sortedCep.length / 2)] : 0;

  const isDroneCandidate =
    persistenceFraction >= MIN_PERSISTENCE_FRACTION &&
    harmonicCount >= MIN_HARMONICS_ABOVE_FLOOR &&
    cepstrumPeak >= 1.5;

  return {
    bpfHz: median,
    harmonicCount,
    cepstrumPeak,
    persistenceFraction,
    isDroneCandidate,
  };
}

function empty(): ClassificationResult {
  return { bpfHz: 0, harmonicCount: 0, cepstrumPeak: 0, persistenceFraction: 0, isDroneCandidate: false };
}

function analyzeFrame(mag: Float32Array, sampleRate: number): FrameResult | null {
  const binHz = sampleRate / FFT_SIZE;
  const minBin = Math.max(2, Math.floor(BPF_MIN_HZ / binHz));
  const maxBin = Math.min(mag.length - 1, Math.ceil(BPF_MAX_HZ / binHz));
  if (maxBin <= minBin) return null;

  // 1) Harmonic Product Spectrum: pick f0 by maximizing the product of
  //    spectrum at k, 2k, 3k, ... 5k.
  const k0 = harmonicProductSpectrum(mag, minBin, maxBin);
  const f0 = k0 * binHz;
  if (f0 < BPF_MIN_HZ || f0 > BPF_MAX_HZ) return null;

  // 2) Count harmonics rising at least HARMONIC_FLOOR_DB above local noise.
  const harmonicCount = countHarmonicsAboveFloor(mag, k0, binHz);

  // 3) Cepstrum peak in the quefrency range corresponding to BPF_MIN..BPF_MAX.
  const cepstrumPeak = cepstrumPeakInRange(mag, sampleRate);

  return { f0, harmonicCount, cepstrumPeak };
}

function harmonicProductSpectrum(mag: Float32Array, minBin: number, maxBin: number): number {
  let bestK = minBin;
  let bestVal = -Infinity;
  for (let k = minBin; k <= maxBin; k++) {
    let prod = 1;
    let valid = 0;
    for (let h = 1; h <= 5; h++) {
      const kh = k * h;
      if (kh >= mag.length) break;
      prod *= mag[kh] + 1e-12;
      valid++;
    }
    // Penalize fundamentals we couldn't fully verify (only 1-2 harmonics fit
    // in the spectrum) by raising to 1/valid power.
    if (valid < 3) continue;
    const score = Math.pow(prod, 1 / valid);
    if (score > bestVal) {
      bestVal = score;
      bestK = k;
    }
  }
  return bestK;
}

function countHarmonicsAboveFloor(mag: Float32Array, k0: number, binHz: number): number {
  // Local noise floor = median magnitude in a ±50 Hz neighborhood, EXCLUDING
  // the harmonic bins themselves.
  let count = 0;
  for (let h = 1; h <= HARMONIC_COUNT_K; h++) {
    const kh = k0 * h;
    if (kh >= mag.length - 2) break;
    const peak = Math.max(mag[kh - 1], mag[kh], mag[kh + 1]);
    const floor = localFloor(mag, kh, Math.max(2, Math.floor(50 / binHz)), Math.max(1, Math.floor(k0 / 4)));
    if (floor < 1e-12) continue;
    const db = 20 * Math.log10(peak / floor);
    if (db >= HARMONIC_FLOOR_DB) count++;
  }
  return count;
}

function localFloor(mag: Float32Array, centerBin: number, half: number, exclude: number): number {
  // Median of mag in [centerBin-half, centerBin+half], skipping ±exclude bins.
  const collected: number[] = [];
  const lo = Math.max(0, centerBin - half);
  const hi = Math.min(mag.length - 1, centerBin + half);
  for (let i = lo; i <= hi; i++) {
    if (Math.abs(i - centerBin) < exclude) continue;
    collected.push(mag[i]);
  }
  if (collected.length === 0) return 0;
  collected.sort((a, b) => a - b);
  return collected[Math.floor(collected.length / 2)];
}

function cepstrumPeakInRange(mag: Float32Array, sampleRate: number): number {
  // Real cepstrum: IFFT(log(|X|^2)). For input mag of length M = FFT_SIZE/2,
  // build a real-valued log-power vector of length FFT_SIZE (mirror), then
  // FFT-and-take-real to get the cepstrum.
  const N = FFT_SIZE;
  const logPow = new Array<number>(N);
  for (let k = 0; k < mag.length; k++) {
    const v = Math.log(mag[k] * mag[k] + 1e-12);
    logPow[k] = v;
    // Hermitian symmetry for real signal: bin N-k = bin k.
    if (k > 0 && k < mag.length) logPow[N - k] = v;
  }
  // Force the Nyquist bin (k = mag.length) to a defined value.
  logPow[mag.length] = logPow[mag.length - 1];
  const cep = fftJs.fft(logPow) as [number, number][];

  // Quefrency bin for fundamental f: q = 1/f, bin = q * sampleRate.
  const minBin = Math.floor(sampleRate / BPF_MAX_HZ);
  const maxBin = Math.min(N / 2, Math.ceil(sampleRate / BPF_MIN_HZ));
  if (maxBin <= minBin) return 0;
  let peak = -Infinity;
  let baselineSum = 0;
  let baselineCnt = 0;
  for (let q = minBin; q <= maxBin; q++) {
    const v = cep[q][0]; // real part
    if (v > peak) peak = v;
    baselineSum += Math.abs(v);
    baselineCnt++;
  }
  const baseline = baselineSum / baselineCnt + 1e-12;
  return peak / baseline;
}

function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
  return w;
}
