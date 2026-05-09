// Direction-of-arrival via band-limited GCC-PHAT + 2-D hyperbolic localization.
//
// Pipeline (changes vs. v1 in CAPS):
//   1. Read each WAV. ESTIMATE PER-DEVICE GAIN from the leading "pre-roll"
//      window and normalize to a common reference (mic gain calibration).
//   2. ESTIMATE PER-DEVICE NOISE FLOOR from the same pre-roll. Spectral-
//      subtract it from each analysis window before correlation (denoise).
//   3. BAND-LIMIT the analysis windows to the drone signature band passed
//      in by the analyzer (centerHz ± bandwidthHz/2). Outside that band is
//      noise that whitens the PHAT spectrum and broadens the peak.
//   4. Run GCC-PHAT on OVERLAPPING SUB-WINDOWS, not one big window, so a
//      moving drone produces a track instead of a single fix.
//   5. Per sub-window: compute pair TDOAs, then localize via grid + zoom.
//   6. CHECK SPATIAL NYQUIST: c / (2 * max-pair-distance). If the analyzer
//      band exceeds it, flag aliasing — bearings above that frequency are
//      ambiguous regardless of how good the math is.
//   7. With ≥3 detected devices: 2-D hyperbolic fix. With exactly 2 devices:
//      AZIMUTH-ONLY BEARING from the single pair (degraded but useful).
//
// The detection gate (pre-localization) lives in ws-hub.ts: it filters which
// devices are passed in here based on per-device analyzer score/PAPR.
//
// Honest caveats:
//   - Time alignment relies on captureTs accuracy (recorder.ts). 1 ms of
//     residual skew = ~34 cm of localization error.
//   - The pre-roll noise estimate assumes the source isn't audible in the
//     first 200 ms of the recording. If the admin starts late this is wrong.
//   - Indoor reverb still broadens GCC peaks; band-limiting helps but doesn't
//     eliminate it.
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
const cjsRequire = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { WaveFile }: any = cjsRequire("wavefile");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fftJs: any = cjsRequire("fft-js");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Fili: any = cjsRequire("fili");

import { SAMPLE_RATE } from "../lib/protocol";

const SPEED_OF_SOUND = 343.0; // m/s, dry air ~20 °C
const MAX_TDOA_SECONDS = 0.05; // ±50 ms — well above any realistic mesh extent
const MIN_PEAK_RATIO = 1.5;
const NOISE_FLOOR_SECONDS = 0.2;
const FRAME_WINDOW_SECONDS = 1.0; // sub-window length for the track
const FRAME_HOP_SECONDS = 0.5;
const SPECTRAL_SUB_ALPHA = 1.5; // over-subtraction factor; >1 dampens residual
const SPECTRAL_SUB_FLOOR = 0.05; // minimum scale relative to original spectrum

export type DoaInput = {
  deviceId: string;
  wavPath: string;
  position: { x: number; y: number };
};

export type DoaOptions = {
  // Drone signature band from the analyzer. If omitted, the full audible band
  // is used (legacy behavior).
  centerHz?: number;
  bandwidthHz?: number;
};

export type DoaTrackPoint = {
  tSec: number;
  x: number;
  y: number;
  confidence: number;
  pairCount: number;
};

export type DoaOutput = {
  mode: "fix" | "bearing" | "no-detection";
  confidence: number;
  pairCount: number;
  detectedDevices: string[];
  bandHz: { low: number; high: number };
  spatialNyquistHz: number;
  aliasingWarning: boolean;
  reason?: string;
  // fix
  x?: number;
  y?: number;
  residualSeconds?: number;
  track?: DoaTrackPoint[];
  // bearing
  bearingDeg?: number;
  bearingPair?: [string, string];
};

export async function computeDoa(
  devices: DoaInput[],
  opts: DoaOptions = {},
): Promise<DoaOutput | null> {
  if (devices.length < 2) return null;

  // Decide working band. Default to drone-relevant 100 Hz – 8 kHz when no
  // analyzer hint is provided; otherwise use the discovered band, slightly
  // expanded to avoid clipping the harmonics right at the edge.
  const band = chooseBand(opts);

  // Spatial Nyquist: above c/(2*d) any pair aliases — for narrowband content
  // GCC-PHAT can produce multiple equal-height correlation peaks. For
  // broadband content (typical drone signature spans BPF + harmonics) the
  // wideband phase incoherence breaks most of the ambiguity, so we proceed
  // past Nyquist but flag the risk and apply a confidence penalty downstream.
  // Note: wider baseline → LOWER Nyquist (a 10 m mesh aliases above 17 Hz).
  // For drone work, mics should be packed closer together than the lowest
  // wavelength of interest; a typical phone mesh of 0.5–3 m hits Nyquist in
  // the 50–350 Hz range, well below most drone harmonics.
  const maxPairDistance = computeMaxPairDistance(devices.map((d) => d.position));
  const spatialNyquistHz = maxPairDistance > 0 ? SPEED_OF_SOUND / (2 * maxPairDistance) : Infinity;
  const aliasingWarning = band.high > spatialNyquistHz;
  // We do NOT clamp the analysis band to the spatial Nyquist — for broadband
  // sources (drones, voices) GCC-PHAT continues to work past it. We only
  // refuse if the geometry leaves no usable band at all.
  const effectiveBand = { low: band.low, high: band.high };
  if (spatialNyquistHz < 20) {
    return {
      mode: "no-detection",
      confidence: 0,
      pairCount: 0,
      detectedDevices: devices.map((d) => d.deviceId),
      bandHz: effectiveBand,
      spatialNyquistHz,
      aliasingWarning,
      reason:
        `array spread too wide for drone localization: spatial Nyquist ` +
        `${spatialNyquistHz.toFixed(1)} Hz; pack devices closer together`,
    };
  }
  // Penalty factor for aliasing — applied to per-frame confidence below.
  // 1.0 = clean; 0.4 = entire band aliases.
  const aliasingPenalty = aliasingWarning
    ? Math.max(0.4, Math.min(1, spatialNyquistHz / band.high))
    : 1;

  // Load + calibrate + denoise each device.
  const tracks = await Promise.all(devices.map(async (d) => loadMonoFloat32(d.wavPath)));
  const noiseSeconds = NOISE_FLOOR_SECONDS;
  const calibSamples = Math.min(...tracks.map((t) => t.length), Math.floor(noiseSeconds * SAMPLE_RATE));
  const refRms = 0.05; // arbitrary fixed reference; only relative gain matters.
  const calibrated = tracks.map((t) => calibrateGain(t, calibSamples, refRms));
  const noiseSpectra = calibrated.map((t) => estimateNoiseSpectrum(t, calibSamples, effectiveBand));

  const minLen = Math.min(...calibrated.map((t) => t.length));
  if (minLen < SAMPLE_RATE) return null; // need at least 1 s of common audio

  // Frame-based pipeline: slide a window across the common timeline, compute
  // a fix per window. The "main" result is the highest-confidence fix; the
  // full sequence is returned as `track` when we have a real 2-D fix.
  const winSamples = Math.min(Math.floor(FRAME_WINDOW_SECONDS * SAMPLE_RATE), minLen);
  const hopSamples = Math.floor(FRAME_HOP_SECONDS * SAMPLE_RATE);
  const startSamples = Math.max(0, calibSamples); // skip the noise-floor pre-roll
  const usable = minLen - startSamples;
  const frameStarts: number[] = [];
  if (usable >= winSamples) {
    for (let s = startSamples; s + winSamples <= minLen; s += hopSamples) frameStarts.push(s);
  } else {
    frameStarts.push(Math.max(0, minLen - winSamples));
  }

  const positions = devices.map((d) => d.position);
  const fftN = nextPow2(winSamples * 2); // zero-pad for linear (non-circular) corr

  type FrameResult = {
    tSec: number;
    fix: { x: number; y: number; cost: number } | null;
    bearing: { deg: number; pair: [number, number]; peakRatio: number } | null;
    pairs: PairResult[];
  };
  const frames: FrameResult[] = [];

  for (const start of frameStarts) {
    // Build per-device, band-limited, denoised spectra for this window.
    const spectra: Complex[][] = [];
    for (let i = 0; i < calibrated.length; i++) {
      const win = preEmphasizeWindowed(calibrated[i], start, winSamples);
      const banded = applyBandpass(win, effectiveBand.low, effectiveBand.high);
      const X = fftZeroPad(banded, fftN);
      spectralSubtractInPlace(X, noiseSpectra[i], fftN);
      spectra.push(X);
    }

    // Pair correlations.
    const pairs: PairResult[] = [];
    for (let i = 0; i < devices.length; i++) {
      for (let j = i + 1; j < devices.length; j++) {
        const r = gccPhat(spectra[i], spectra[j], fftN);
        pairs.push({ i, j, ...r });
      }
    }
    const goodPairs = pairs.filter((p) => p.peakRatio >= MIN_PEAK_RATIO);

    const tSec = (start + winSamples / 2) / SAMPLE_RATE;

    let fix: FrameResult["fix"] = null;
    let bearing: FrameResult["bearing"] = null;
    if (devices.length >= 3 && goodPairs.length >= 2) {
      const f = localize(goodPairs, positions);
      fix = { x: f.x, y: f.y, cost: f.cost };
    } else if (goodPairs.length >= 1) {
      const best = goodPairs.reduce((a, b) => (b.peakRatio > a.peakRatio ? b : a));
      const deg = bearingFromPair(positions[best.i], positions[best.j], best.tdoa);
      if (deg != null) bearing = { deg, pair: [best.i, best.j], peakRatio: best.peakRatio };
    }

    frames.push({ tSec, fix, bearing, pairs: goodPairs });
  }

  const detectedDevices = devices.map((d) => d.deviceId);

  // ---- Compose output ----
  if (devices.length >= 3) {
    const fixFrames = frames.filter((f) => f.fix && f.pairs.length >= 2);
    if (fixFrames.length === 0) {
      return {
        mode: "no-detection",
        confidence: 0,
        pairCount: 0,
        detectedDevices,
        bandHz: effectiveBand,
        spatialNyquistHz,
        aliasingWarning,
        reason: "all frames below correlation quality threshold",
      };
    }
    // Per-frame confidence from per-pair peak ratios.
    const trackPts: DoaTrackPoint[] = fixFrames.map((f) => ({
      tSec: f.tSec,
      x: f.fix!.x,
      y: f.fix!.y,
      confidence: pairConfidence(f.pairs) * aliasingPenalty,
      pairCount: f.pairs.length,
    }));
    // "Main" result is the highest-confidence frame.
    const best = trackPts.reduce((a, b) => (b.confidence > a.confidence ? b : a));
    const bestFrame = fixFrames[trackPts.indexOf(best)];
    const residual = Math.sqrt(bestFrame.fix!.cost / Math.max(1, bestFrame.pairs.length)) / SPEED_OF_SOUND;
    return {
      mode: "fix",
      confidence: best.confidence,
      pairCount: best.pairCount,
      detectedDevices,
      bandHz: effectiveBand,
      spatialNyquistHz,
      aliasingWarning,
      x: best.x,
      y: best.y,
      residualSeconds: residual,
      track: trackPts,
    };
  }

  // exactly 2 devices: bearing-only (#10)
  const bearingFrames = frames.filter((f) => f.bearing);
  if (bearingFrames.length === 0) {
    return {
      mode: "no-detection",
      confidence: 0,
      pairCount: 0,
      detectedDevices,
      bandHz: effectiveBand,
      spatialNyquistHz,
      aliasingWarning,
      reason: "two devices but no usable correlation peak",
    };
  }
  const bestBearing = bearingFrames.reduce((a, b) =>
    (b.bearing!.peakRatio > a.bearing!.peakRatio ? b : a),
  );
  const conf = peakRatioToConfidence(bestBearing.bearing!.peakRatio) * aliasingPenalty;
  return {
    mode: "bearing",
    confidence: conf,
    pairCount: 1,
    detectedDevices,
    bandHz: effectiveBand,
    spatialNyquistHz,
    aliasingWarning,
    bearingDeg: bestBearing.bearing!.deg,
    bearingPair: [
      devices[bestBearing.bearing!.pair[0]].deviceId,
      devices[bestBearing.bearing!.pair[1]].deviceId,
    ],
  };
}

// ---------- Band selection ----------

function chooseBand(opts: DoaOptions): { low: number; high: number } {
  if (opts.centerHz && opts.bandwidthHz && opts.bandwidthHz > 0) {
    // Expand the analyzer's narrow tonal window so we keep the BPF and a few
    // harmonics — the tonal window is great for *detection*, but a wider band
    // gives the GCC-PHAT more samples to work with.
    const expand = Math.max(opts.bandwidthHz, 400);
    const low = Math.max(50, opts.centerHz - expand);
    const high = Math.min(SAMPLE_RATE / 2 - 1, opts.centerHz + expand);
    return { low, high };
  }
  // Drone-relevant default per Ghouli 2026: 100 Hz – 8 kHz captures BPF and
  // first ~5 harmonics for typical multirotors.
  return { low: 100, high: 8000 };
}

function computeMaxPairDistance(positions: { x: number; y: number }[]): number {
  let max = 0;
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      const d = Math.hypot(positions[i].x - positions[j].x, positions[i].y - positions[j].y);
      if (d > max) max = d;
    }
  }
  return max;
}

// ---------- WAV / preprocessing ----------

async function loadMonoFloat32(path: string): Promise<Float32Array> {
  const buf = await fs.readFile(path);
  const w = new WaveFile();
  w.fromBuffer(buf);
  w.toBitDepth("32f");
  const samples = w.getSamples(false, Float32Array);
  if (Array.isArray(samples)) {
    const ch0 = samples[0] as Float32Array;
    const out = new Float32Array(ch0.length);
    for (let i = 0; i < ch0.length; i++) {
      let s = 0;
      for (const c of samples) s += c[i];
      out[i] = s / samples.length;
    }
    return out;
  }
  return samples as Float32Array;
}

function calibrateGain(samples: Float32Array, calibSamples: number, refRms: number): Float32Array {
  if (calibSamples < 64) return samples;
  let sumSq = 0;
  for (let i = 0; i < calibSamples; i++) sumSq += samples[i] * samples[i];
  const rms = Math.sqrt(sumSq / calibSamples);
  if (rms < 1e-6) return samples; // mic was effectively silent — leave it alone
  const gain = refRms / rms;
  // Cap gain so a near-silent mic doesn't blow up to clipping.
  const g = Math.min(gain, 50);
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * g;
  return out;
}

function preEmphasizeWindowed(src: Float32Array, start: number, len: number): Float32Array {
  // High-pass pre-emphasis tames LF rumble that otherwise dominates GCC peaks.
  const out = new Float32Array(len);
  let prev = src[start - 1] ?? 0;
  const w = hann(len);
  for (let i = 0; i < len; i++) {
    const x = src[start + i] ?? 0;
    const y = x - 0.97 * prev;
    out[i] = y * w[i];
    prev = x;
  }
  return out;
}

function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
  return w;
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

// ---------- Bandpass (Butterworth IIR via fili) ----------

// Cache filter cascades so we don't re-derive coefficients per window.
const filterCache = new Map<string, unknown>();

function applyBandpass(samples: Float32Array, lo: number, hi: number): Float32Array {
  if (hi - lo < 50 || lo < 1 || hi > SAMPLE_RATE / 2 - 1) return samples;
  const center = (lo + hi) / 2;
  const bw = hi - lo;
  const key = `${center.toFixed(2)}_${bw.toFixed(2)}`;
  let coeffs = filterCache.get(key);
  if (!coeffs) {
    const calc = new Fili.CalcCascades();
    coeffs = calc.bandpass({
      order: 4,
      characteristic: "butterworth",
      Fs: SAMPLE_RATE,
      Fc: center,
      BW: bw,
    });
    filterCache.set(key, coeffs);
  }
  // Each window gets its own filter instance because IIR state is stateful.
  const filter = new Fili.IirFilter(coeffs);
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = filter.singleStep(samples[i]);
  return out;
}

// ---------- Noise floor estimation ----------

function estimateNoiseSpectrum(
  samples: Float32Array,
  calibSamples: number,
  band: { low: number; high: number },
): Float32Array {
  // Welch over the pre-roll: average |FFT|^2 across overlapping Hann frames.
  const N = 1024;
  if (calibSamples < N) {
    return new Float32Array(N / 2 + 1); // zero-mean noise, no subtraction
  }
  const banded = applyBandpass(samples.subarray(0, calibSamples), band.low, band.high);
  const window = hann(N);
  const accum = new Float64Array(N / 2 + 1);
  let frames = 0;
  for (let s = 0; s + N <= banded.length; s += N / 2) {
    const buf = new Array<number>(N);
    for (let i = 0; i < N; i++) buf[i] = banded[s + i] * window[i];
    const sp = fftJs.fft(buf) as [number, number][];
    for (let k = 0; k <= N / 2; k++) {
      const re = sp[k][0];
      const im = sp[k][1];
      accum[k] += re * re + im * im;
    }
    frames++;
  }
  const out = new Float32Array(N / 2 + 1);
  if (frames === 0) return out;
  for (let k = 0; k <= N / 2; k++) out[k] = Math.sqrt(accum[k] / frames);
  return out;
}

function spectralSubtractInPlace(spectrum: Complex[], noiseMag: Float32Array, N: number): void {
  // Resample noiseMag (length M=NoiseFftSize/2+1) onto the analysis FFT bins
  // (length N/2+1) by nearest-neighbor. Real-valued result; only magnitude is
  // attenuated, phase is preserved.
  const M = noiseMag.length;
  const half = N / 2;
  for (let k = 0; k <= half; k++) {
    const re = spectrum[k][0];
    const im = spectrum[k][1];
    const mag = Math.sqrt(re * re + im * im);
    if (mag < 1e-12) continue;
    const noiseIdx = Math.min(M - 1, Math.round((k / half) * (M - 1)));
    const subtracted = mag - SPECTRAL_SUB_ALPHA * noiseMag[noiseIdx];
    const newMag = Math.max(subtracted, mag * SPECTRAL_SUB_FLOOR);
    const scale = newMag / mag;
    spectrum[k][0] = re * scale;
    spectrum[k][1] = im * scale;
    // Mirror to negative-frequency bin (real signal symmetry).
    if (k > 0 && k < half) {
      const m = N - k;
      spectrum[m][0] = spectrum[k][0];
      spectrum[m][1] = -spectrum[k][1];
    }
  }
}

// ---------- FFT helpers ----------

type Complex = [number, number]; // [real, imag]

function fftZeroPad(samples: Float32Array, N: number): Complex[] {
  const buf = new Array<number>(N);
  for (let i = 0; i < N; i++) buf[i] = i < samples.length ? samples[i] : 0;
  return fftJs.fft(buf) as Complex[];
}

function ifft(spectrum: Complex[]): Complex[] {
  const N = spectrum.length;
  const conj: Complex[] = spectrum.map(([re, im]) => [re, -im]);
  const out = fftJs.fft(conj) as Complex[];
  for (let i = 0; i < N; i++) {
    out[i][0] = out[i][0] / N;
    out[i][1] = -out[i][1] / N;
  }
  return out;
}

function gccPhat(
  X: Complex[],
  Y: Complex[],
  N: number,
): { tdoa: number; peakRatio: number } {
  const R: Complex[] = new Array(N);
  for (let k = 0; k < N; k++) {
    const xr = X[k][0];
    const xi = X[k][1];
    const yr = Y[k][0];
    const yi = -Y[k][1];
    const re = xr * yr - xi * yi;
    const im = xr * yi + xi * yr;
    const mag = Math.sqrt(re * re + im * im) + 1e-10;
    R[k] = [re / mag, im / mag];
  }
  const r = ifft(R);
  const real = r.map(([re]) => re);

  const maxLagSamples = Math.min(Math.floor(MAX_TDOA_SECONDS * SAMPLE_RATE), Math.floor(N / 2) - 1);
  let peakIdx = 0;
  let peakVal = -Infinity;
  let baselineSum = 0;
  let baselineCnt = 0;
  for (let lag = -maxLagSamples; lag <= maxLagSamples; lag++) {
    const idx = lag >= 0 ? lag : N + lag;
    const v = real[idx];
    if (v > peakVal) {
      peakVal = v;
      peakIdx = lag;
    }
    baselineSum += Math.abs(v);
    baselineCnt++;
  }
  const baseline = baselineSum / baselineCnt + 1e-10;
  const peakRatio = peakVal / baseline;
  const idxAt = (lag: number) => (lag >= 0 ? lag : N + lag);
  const yL = real[idxAt(peakIdx - 1)];
  const yC = real[idxAt(peakIdx)];
  const yR = real[idxAt(peakIdx + 1)];
  const denom = yL - 2 * yC + yR;
  const offset = denom !== 0 ? (0.5 * (yL - yR)) / denom : 0;
  const refinedLag = peakIdx + offset;
  const tdoa = refinedLag / SAMPLE_RATE;
  return { tdoa, peakRatio };
}

// ---------- Localizer ----------

type PairResult = { i: number; j: number; tdoa: number; peakRatio: number };

function localize(
  pairs: PairResult[],
  positions: { x: number; y: number }[],
): { x: number; y: number; cost: number } {
  const xs = positions.map((p) => p.x);
  const ys = positions.map((p) => p.y);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  const span = Math.max(xMax - xMin, yMax - yMin, 2);
  const pad = span * 1.2;
  const lo = { x: xMin - pad, y: yMin - pad };
  const hi = { x: xMax + pad, y: yMax + pad };

  const STEPS = 80;
  let best = { x: lo.x, y: lo.y, cost: Infinity };
  const dx = (hi.x - lo.x) / STEPS;
  const dy = (hi.y - lo.y) / STEPS;
  for (let i = 0; i <= STEPS; i++) {
    for (let j = 0; j <= STEPS; j++) {
      const x = lo.x + i * dx;
      const y = lo.y + j * dy;
      const c = cost({ x, y }, pairs, positions);
      if (c < best.cost) best = { x, y, cost: c };
    }
  }

  let halfX = dx;
  let halfY = dy;
  for (let round = 0; round < 4; round++) {
    const newBest = { ...best };
    for (let i = -10; i <= 10; i++) {
      for (let j = -10; j <= 10; j++) {
        const x = best.x + (i / 10) * halfX;
        const y = best.y + (j / 10) * halfY;
        const c = cost({ x, y }, pairs, positions);
        if (c < newBest.cost) {
          newBest.x = x;
          newBest.y = y;
          newBest.cost = c;
        }
      }
    }
    best = newBest;
    halfX *= 0.4;
    halfY *= 0.4;
  }

  return best;
}

function cost(
  s: { x: number; y: number },
  pairs: PairResult[],
  positions: { x: number; y: number }[],
): number {
  let total = 0;
  for (const p of pairs) {
    const di = Math.hypot(s.x - positions[p.i].x, s.y - positions[p.i].y);
    const dj = Math.hypot(s.x - positions[p.j].x, s.y - positions[p.j].y);
    const expected = di - dj;
    const measured = SPEED_OF_SOUND * p.tdoa;
    const w = Math.min(5, p.peakRatio);
    const r = expected - measured;
    total += w * r * r;
  }
  return total;
}

function pairConfidence(pairs: PairResult[]): number {
  if (pairs.length === 0) return 0;
  let logSum = 0;
  for (const p of pairs) logSum += Math.log(Math.min(p.peakRatio, 10));
  const geo = Math.exp(logSum / pairs.length);
  return Math.max(0, Math.min(1, (geo - 1.5) / (10 - 1.5)));
}

function peakRatioToConfidence(pr: number): number {
  return Math.max(0, Math.min(1, (Math.min(pr, 10) - 1.5) / (10 - 1.5)));
}

// ---------- AOA fallback ----------

function bearingFromPair(
  a: { x: number; y: number },
  b: { x: number; y: number },
  tdoa: number,
): number | null {
  // Far-field plane-wave model: cos(theta) = c * tdoa / d, where theta is the
  // angle between the source direction and the baseline from a to b. We map
  // it onto the absolute bearing (0=north / +y, clockwise) under the standard
  // assumption that the source is in front of the array (the front/back
  // ambiguity is inherent to a 2-mic pair and can't be resolved here).
  const baseline = Math.hypot(b.x - a.x, b.y - a.y);
  if (baseline < 1e-3) return null;
  let cosTheta = (SPEED_OF_SOUND * tdoa) / baseline;
  // Clamp; large |cosTheta| usually indicates noise rather than near-axial source.
  if (cosTheta > 1) cosTheta = 1;
  if (cosTheta < -1) cosTheta = -1;
  const theta = Math.acos(cosTheta); // angle off the baseline, 0..pi
  // Baseline azimuth (from a to b), 0=N CW.
  const baselineAz = (Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI;
  // Project: source bearing is baselineAz - theta_deg (front-side convention).
  const thetaDeg = (theta * 180) / Math.PI;
  const bearing = (baselineAz - thetaDeg + 360) % 360;
  return bearing;
}
