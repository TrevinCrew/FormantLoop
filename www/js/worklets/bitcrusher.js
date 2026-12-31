/**
 * Uncompressed-by-default Bitcrusher & Sample-Rate Reducer AudioWorkletProcessor.
 * Runs at native 32-bit float PCM. Only quantizes/downsamples when user enables
 * bitDepth < 16 or rateReduction > 1.
 */
class BitcrusherProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: 'bits',
        defaultValue: 16,
        minValue: 2,
        maxValue: 16,
        automationRate: 'k-rate',
      },
      {
        name: 'rateFactor',
        defaultValue: 1,
        minValue: 1,
        maxValue: 24, // 48kHz / 24 = 2kHz
        automationRate: 'k-rate',
      },
      {
        name: 'mix',
        defaultValue: 0,
        minValue: 0,
        maxValue: 1,
        automationRate: 'k-rate',
      },
    ];
  }

  constructor() {
    super();
    this.phases = [0, 0];
    this.lastSamples = [0, 0];
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;

    const bits = parameters.bits[0];
    const rateFactor = Math.max(1, parameters.rateFactor[0]);
    const mix = parameters.mix[0];

    // True bypass when dry or effectively clean 16-bit full rate
    const bypass = mix <= 0.001 || (bits >= 15.95 && rateFactor <= 1.01);
    const levels = Math.pow(2, bits - 1);
    const normFreq = 1 / rateFactor;

    const channelCount = Math.min(input.length, output.length);
    for (let ch = 0; ch < channelCount; ch++) {
      const inCh = input[ch];
      const outCh = output[ch];
      if (!inCh || !outCh) continue;

      if (bypass) {
        outCh.set(inCh);
        continue;
      }

      let phase = this.phases[ch] || 0;
      let last = this.lastSamples[ch] || 0;
      const dryMix = 1 - mix;

      for (let i = 0; i < inCh.length; i++) {
        const dry = inCh[i];
        phase += normFreq;
        if (phase >= 1.0) {
          phase -= Math.floor(phase);
          // Bit depth quantization (mid-tread)
          last = bits >= 15.95 ? dry : Math.round(dry * levels) / levels;
        }
        outCh[i] = dry * dryMix + last * mix;
      }

      this.phases[ch] = phase;
      this.lastSamples[ch] = last;
    }

    return true;
  }
}

registerProcessor('bitcrusher-processor', BitcrusherProcessor);
