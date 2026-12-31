/**
 * Master XY Glitch Pad AudioWorkletProcessor.
 * - Continuously writes incoming stereo 32-bit float PCM into a 2-second ring buffer.
 * - X-axis active stutter: freezes & loops slices (1/8, 1/16, 1/32 of a beat).
 * - Y-axis tape stop: decelerates playback read rate down to 0 for tape-stop pitch drop.
 * Fully lockstep with master BPM via parameter updates.
 */
class GlitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'active', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'stutterSamples', defaultValue: 6000, minValue: 128, maxValue: 48000, automationRate: 'k-rate' },
      { name: 'tapeStop', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.bufLen = 96000; // 2 seconds at 48kHz
    this.buffers = [new Float32Array(this.bufLen), new Float32Array(this.bufLen)];
    this.writePos = 0;
    this.freezeAnchor = 0;
    this.readOffset = 0;
    this.tapePos = 0;
    this.playbackRate = 1.0;
    this.wasActive = false;
    this.crossfade = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0 || !output || output.length === 0) return true;

    const active = parameters.active[0] > 0.5;
    const stutterSamples = Math.max(128, Math.min(this.bufLen - 1024, Math.floor(parameters.stutterSamples[0])));
    const tapeStop = parameters.tapeStop[0]; // 0 = normal speed, 1 = full stop

    const nCh = Math.min(input.length, output.length, 2);
    const frames = output[0].length;

    // On engagement, latch freeze anchor to current writePos minus one slice
    if (active && !this.wasActive) {
      this.freezeAnchor = (this.writePos - stutterSamples + this.bufLen) % this.bufLen;
      this.readOffset = 0;
      this.tapePos = (this.writePos - 1 + this.bufLen) % this.bufLen;
      this.playbackRate = 1.0;
    }
    this.wasActive = active;

    const targetRate = active ? Math.max(0.0, 1.0 - tapeStop * 1.05) : 1.0;

    for (let i = 0; i < frames; i++) {
      // Smoothly ramp playback rate for authentic tape-stop inertia
      this.playbackRate += (targetRate - this.playbackRate) * (active ? 0.0022 : 0.01);

      // Always keep recording live audio into ring buffer when inactive (or gently fade back)
      for (let ch = 0; ch < nCh; ch++) {
        this.buffers[ch][this.writePos] = input[ch] ? input[ch][i] : 0;
      }

      if (active) {
        this.crossfade = Math.min(1, this.crossfade + 0.01);
      } else {
        this.crossfade = Math.max(0, this.crossfade - 0.01);
      }

      if (this.crossfade <= 0.0001) {
        for (let ch = 0; ch < nCh; ch++) {
          output[ch][i] = input[ch] ? input[ch][i] : 0;
        }
      } else {
        // Compute fractional read position inside stutter slice
        const pos = (this.freezeAnchor + this.readOffset) % this.bufLen;
        const idx0 = Math.floor(pos);
        const idx1 = (idx0 + 1) % this.bufLen;
        const frac = pos - idx0;

        // Micro edge de-click window (first/last 64 samples of slice)
        let win = 1.0;
        if (this.readOffset < 64) win = this.readOffset / 64;
        else if (this.readOffset > stutterSamples - 64) win = (stutterSamples - this.readOffset) / 64;
        win = Math.max(0, Math.min(1, win));

        for (let ch = 0; ch < nCh; ch++) {
          const buf = this.buffers[ch];
          const wet = (buf[idx0] + (buf[idx1] - buf[idx0]) * frac) * win;
          const dry = input[ch] ? input[ch][i] : 0;
          output[ch][i] = dry * (1 - this.crossfade) + wet * this.crossfade;
        }

        this.readOffset += this.playbackRate;
        if (this.readOffset >= stutterSamples) {
          this.readOffset -= stutterSamples;
        }
      }

      this.writePos = (this.writePos + 1) % this.bufLen;
    }

    return true;
  }
}

registerProcessor('glitch-processor', GlitchProcessor);
