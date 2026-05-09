// Adaptive frequency tuning ("find the drone's motor").
//
// HEURISTIC, NOT A VERIFIED CLASSIFIER.
// We bandpass-filter at successive midpoints of the search range and pick the
// half whose passband shows the most tonal (peaky, low-flatness) energy. A
// real drone-vs-noise classifier would need supervised training data; this is
// a reasonable signal-processing tell that works well enough for the demo.
//
// Algorithm (per spec):
//   1. range = [100, 8000] Hz
//   2. midpoint M = (low+high)/2; bandwidth = (high-low)/2
//      (i.e. passband = [M - BW/2, M + BW/2])
//   3. Apply IIR Butterworth bandpass at (M, BW), compute PAPR + spectral
//      flatness on the filtered signal's spectrum within the passband.
//   4. Score = papr_norm * (1 - flatness).
//   5. Recurse into the half with the stronger score.
//   6. Stop when (high-low) < 100 Hz or depth >= 6.
//
// Track the best-scoring band visited at any depth and return it.

import { promises as fs } from "node:fs";
// fili and fft-js are CommonJS — load via createRequire so this file can
// remain TypeScript-friendly without ts-ignore noise.
import { createRequire } from "node:module";
const cjsRequire = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Fili: any = cjsRequire("fili");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fftJs: any = cjsRequire("fft-js");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { WaveFile }: any = cjsRequire("wavefile");

import { SAMPLE_RATE } from "../lib/protocol";
import { classifyDrone, type ClassificationResult } from "./classifier";

const SEARCH_LOW_HZ = 100;
const SEARCH_HIGH_HZ = 8000;
const MIN_BAND_HZ = 100;
const MAX_DEPTH = 6;
const FFT_SIZE = 4096; // ~85 ms @ 48 kHz; bin = 11.7 Hz
const FFT_HOP = FFT_SIZE / 2; // 50% overlap (Welch)
const FILTER_SETTLE_SAMPLES = Math.floor(SAMPLE_RATE * 0.1); // 100 ms

export type AnalysisOut = {
  centerHz: number;
  bandwidthHz: number;
  score: number;
  paprDb: number;
  flatness: number;
} & ClassificationResult;

/** Run the adaptive search + structural drone classifier on a WAV file. */
export async function analyzeWav(filePath: string): Promise<AnalysisOut | null> {
  const buf = await fs.readFile(filePath);
  const wav = new WaveFile();
  wav.fromBuffer(buf);

  // Force Float32 [-1, 1] mono regardless of how the WAV was encoded.
  wav.toBitDepth("32f");
  const samplesAny = wav.getSamples(false, Float32Array);
  let samples: Float32Array;
  if (Array.isArray(samplesAny)) {
    // Multi-channel: collapse to mono by averaging.
    const ch0 = samplesAny[0] as Float32Array;
    samples = new Float32Array(ch0.length);
    for (let i = 0; i < ch0.length; i++) {
      let sum = 0;
      for (const c of samplesAny) sum += c[i];
      samples[i] = sum / samplesAny.length;
    }
  } else {
    samples = samplesAny as Float32Array;
  }

  const fmt = wav.fmt as { sampleRate?: number };
  const fs0 = fmt.sampleRate ?? SAMPLE_RATE;
  if (samples.length < FFT_SIZE * 2) return null;
  return analyzeSamples(samples, fs0);
}

/** Run the adaptive search on raw mono Float32 samples. */
export function analyzeSamples(samples: Float32Array, sampleRate: number): AnalysisOut {
  const heuristic = analyzeHeuristic(samples, sampleRate);
  const classifier = classifyDrone(samples, sampleRate);
  return { ...heuristic, ...classifier };
}

type HeuristicOut = {
  centerHz: number;
  bandwidthHz: number;
  score: number;
  paprDb: number;
  flatness: number;
};

function analyzeHeuristic(samples: Float32Array, sampleRate: number): HeuristicOut {
  // Trim 200 ms off each end so START/STOP transients don't dominate.
  const trim = Math.min(Math.floor(sampleRate * 0.2), Math.floor(samples.length / 4));
  const inner = samples.subarray(trim, samples.length - trim);

  let best: HeuristicOut = { centerHz: 0, bandwidthHz: 0, score: -1, paprDb: 0, flatness: 1 };

  function visit(low: number, high: number, depth: number): void {
    const center = (low + high) / 2;
    const bw = (high - low) / 2;
    const score = scoreBand(inner, sampleRate, center, bw);
    if (score.score > best.score) {
      best = { centerHz: center, bandwidthHz: bw, ...score };
    }
    if (depth >= MAX_DEPTH || high - low < MIN_BAND_HZ) return;

    // Score each half's midpoint to decide which way to recurse.
    const midL = (low + center) / 2;
    const bwL = (center - low) / 2;
    const sL = scoreBand(inner, sampleRate, midL, bwL);
    const midR = (center + high) / 2;
    const bwR = (high - center) / 2;
    const sR = scoreBand(inner, sampleRate, midR, bwR);

    if (sL.score >= sR.score) visit(low, center, depth + 1);
    else visit(center, high, depth + 1);
  }

  visit(SEARCH_LOW_HZ, SEARCH_HIGH_HZ, 0);

  // Clamp score for display.
  best.score = Math.max(0, Math.min(1, best.score));
  return best;
}

type BandScore = { score: number; paprDb: number; flatness: number };

function scoreBand(samples: Float32Array, sampleRate: number, centerHz: number, bandwidthHz: number): BandScore {
  // Guard against degenerate parameters fili would reject.
  if (bandwidthHz < 1 || centerHz - bandwidthHz / 2 < 1 || centerHz + bandwidthHz / 2 > sampleRate / 2 - 1) {
    return { score: 0, paprDb: 0, flatness: 1 };
  }
  const filtered = bandpass(samples, sampleRate, centerHz, bandwidthHz);
  // Drop filter ringing at the start.
  const usable = filtered.length > FILTER_SETTLE_SAMPLES * 2 ? filtered.subarray(FILTER_SETTLE_SAMPLES) : filtered;
  const power = welchPowerSpectrum(usable, sampleRate);
  const lo = centerHz - bandwidthHz / 2;
  const hi = centerHz + bandwidthHz / 2;
  const inBand = sliceByFreq(power, sampleRate, lo, hi);
  if (inBand.length === 0) return { score: 0, paprDb: 0, flatness: 1 };

  let peak = 0;
  let mean = 0;
  let logSum = 0;
  let nonZero = 0;
  const eps = 1e-12;
  for (const p of inBand) {
    if (p > peak) peak = p;
    mean += p;
    if (p > eps) {
      logSum += Math.log(p);
      nonZero++;
    } else {
      logSum += Math.log(eps);
      nonZero++;
    }
  }
  mean /= inBand.length;
  const geoMean = Math.exp(logSum / nonZero);
  const flatness = mean > 0 ? Math.min(1, geoMean / mean) : 1;
  const paprDb = mean > 0 ? 10 * Math.log10(peak / mean) : 0;

  // Normalize PAPR: 5 dB ≈ broadband, 30 dB ≈ strong tonal.
  const paprNorm = Math.max(0, Math.min(1, (paprDb - 5) / 25));
  const score = paprNorm * (1 - flatness);
  return { score, paprDb, flatness };
}

function bandpass(samples: Float32Array, fsRate: number, centerHz: number, bandwidthHz: number): Float32Array {
  const calc = new Fili.CalcCascades();
  const coeffs = calc.bandpass({
    order: 4,
    characteristic: "butterworth",
    Fs: fsRate,
    Fc: centerHz,
    BW: bandwidthHz,
  });
  const filter = new Fili.IirFilter(coeffs);
  const out = new Float32Array(samples.length);
  // multiStep accepts arrays; we feed sample-by-sample to avoid a giant alloc.
  for (let i = 0; i < samples.length; i++) {
    out[i] = filter.singleStep(samples[i]);
  }
  return out;
}

/** Welch power spectrum: average of |FFT(Hann*x_i)|^2 across overlapping windows. */
function welchPowerSpectrum(samples: Float32Array | Float32Array, fsRate: number): Float32Array {
  const N = FFT_SIZE;
  const hop = FFT_HOP;
  if (samples.length < N) {
    return new Float32Array(N / 2);
  }
  const window = hann(N);
  const halfBins = N / 2;
  const accum = new Float64Array(halfBins);
  let frames = 0;
  const buf = new Array<number>(N);
  for (let start = 0; start + N <= samples.length; start += hop) {
    for (let i = 0; i < N; i++) buf[i] = samples[start + i] * window[i];
    const spectrum = fftJs.fft(buf) as [number, number][];
    for (let k = 0; k < halfBins; k++) {
      const re = spectrum[k][0];
      const im = spectrum[k][1];
      accum[k] += re * re + im * im;
    }
    frames++;
  }
  const out = new Float32Array(halfBins);
  if (frames === 0) return out;
  for (let k = 0; k < halfBins; k++) out[k] = accum[k] / frames;
  void fsRate; // sample rate is implicit in caller's slice-by-frequency logic
  return out;
}

function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
  return w;
}

function sliceByFreq(power: Float32Array, fsRate: number, loHz: number, hiHz: number): Float32Array {
  const N = power.length * 2; // we hold half-spectrum
  const binHz = fsRate / N;
  const lo = Math.max(0, Math.floor(loHz / binHz));
  const hi = Math.min(power.length - 1, Math.ceil(hiHz / binHz));
  if (hi <= lo) return new Float32Array(0);
  return power.subarray(lo, hi + 1);
}
