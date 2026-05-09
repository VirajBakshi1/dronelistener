// AudioWorklet processor. Runs on the audio render thread.
// - Accumulates input frames into 100 ms (4800 sample @ 48 kHz) chunks.
// - Posts each chunk to the main thread as Int16 PCM with capture timestamp.
// - Posts a peak/RMS level message every ~100 ms for the level meter.
//
// This is loaded as a static asset, NOT bundled by Next, so it must remain
// vanilla JS. Keep it small and free of imports.
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.frameSamples = opts.frameSamples || 4800; // 100 ms @ 48 kHz
    this.buffer = new Int16Array(this.frameSamples);
    this.bufferIndex = 0;
    this.sumSquares = 0;
    this.peak = 0;
  }

  static get parameterDescriptors() {
    return [];
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channel = input[0];
    if (!channel) return true;

    for (let i = 0; i < channel.length; i++) {
      const f = channel[i];
      const abs = f < 0 ? -f : f;
      if (abs > this.peak) this.peak = abs;
      this.sumSquares += f * f;
      // Clamp Float32 [-1,1] to Int16.
      let s = f;
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      this.buffer[this.bufferIndex++] = (s * 0x7fff) | 0;

      if (this.bufferIndex >= this.frameSamples) {
        const rms = Math.sqrt(this.sumSquares / this.frameSamples);
        const captureTs = Date.now();
        // Transfer the underlying buffer to the main thread to avoid copies.
        const out = new Int16Array(this.frameSamples);
        out.set(this.buffer);
        this.port.postMessage(
          { type: "frame", pcm: out, captureTs, rms, peak: this.peak },
          [out.buffer],
        );
        this.bufferIndex = 0;
        this.sumSquares = 0;
        this.peak = 0;
      }
    }

    return true;
  }
}

registerProcessor("pcm-capture", PcmCaptureProcessor);
