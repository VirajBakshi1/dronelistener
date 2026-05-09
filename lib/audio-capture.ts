// Browser-side mic capture using AudioWorklet for raw PCM at 48 kHz mono.
// We deliberately don't fall back to MediaRecorder per the design decision —
// devices without AudioWorklet show an "unsupported browser" message instead.
import {
  AUDIO_HEADER_BYTES,
  AUDIO_MAGIC,
  FRAME_SAMPLES,
  SAMPLE_RATE,
} from "./protocol";

export type FrameCallback = (frame: { pcm: Int16Array; captureTs: number }) => void;
export type LevelCallback = (level: { rms: number; peak: number }) => void;

export function isAudioWorkletSupported(): boolean {
  if (typeof window === "undefined") return false;
  const ctor =
    (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!ctor) return false;
  // Probe AudioWorkletNode availability without constructing it.
  return typeof (window as unknown as { AudioWorkletNode?: unknown }).AudioWorkletNode !== "undefined";
}

export class AudioCapture {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private frameCb: FrameCallback | null = null;
  private levelCb: LevelCallback | null = null;
  private streaming = false;
  private seq = 0;

  async init(): Promise<void> {
    if (this.ctx) return;
    const Ctor: typeof AudioContext =
      (window as unknown as { AudioContext: typeof AudioContext }).AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctor({ sampleRate: SAMPLE_RATE });
    if (this.ctx.state === "suspended") {
      // iOS Safari requires resume() inside a user gesture; the caller is
      // expected to invoke init() from a click handler.
      await this.ctx.resume();
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
      video: false,
    });
    await this.ctx.audioWorklet.addModule("/audio/pcm-worklet.js");
    this.node = new AudioWorkletNode(this.ctx, "pcm-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      processorOptions: { frameSamples: FRAME_SAMPLES },
    });
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.source.connect(this.node);

    this.node.port.onmessage = (ev) => {
      const data = ev.data as { type: string; pcm: Int16Array; captureTs: number; rms: number; peak: number };
      if (data.type !== "frame") return;
      this.levelCb?.({ rms: data.rms, peak: data.peak });
      if (this.streaming) {
        this.frameCb?.({ pcm: data.pcm, captureTs: data.captureTs });
      }
    };
  }

  /** Begin emitting frames via onFrame. Idempotent. */
  startStreaming(): void {
    this.streaming = true;
    this.seq = 0;
  }

  /** Stop emitting frames. Mic stays open so level meter keeps updating. */
  stopStreaming(): void {
    this.streaming = false;
  }

  onFrame(cb: FrameCallback): void {
    this.frameCb = cb;
  }

  onLevel(cb: LevelCallback): void {
    this.levelCb = cb;
  }

  nextSeq(): number {
    return this.seq++;
  }

  async destroy(): Promise<void> {
    this.streaming = false;
    if (this.node) {
      try { this.node.port.onmessage = null; } catch { /* ignore */ }
      try { this.node.disconnect(); } catch { /* ignore */ }
    }
    if (this.source) {
      try { this.source.disconnect(); } catch { /* ignore */ }
    }
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
    }
    if (this.ctx) {
      try { await this.ctx.close(); } catch { /* ignore */ }
    }
    this.node = null;
    this.source = null;
    this.stream = null;
    this.ctx = null;
  }
}

/** Build a binary frame: [magic u32 | seq u32 | captureTs f64 | Int16 PCM]. */
export function buildAudioFrame(seq: number, captureTs: number, pcm: Int16Array): ArrayBuffer {
  const buf = new ArrayBuffer(AUDIO_HEADER_BYTES + pcm.byteLength);
  const view = new DataView(buf);
  view.setUint32(0, AUDIO_MAGIC, true);
  view.setUint32(4, seq, true);
  view.setFloat64(8, captureTs, true);
  new Int16Array(buf, AUDIO_HEADER_BYTES).set(pcm);
  return buf;
}
