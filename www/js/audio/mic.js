/**
 * Live Mic Engine:
 * - Raw uncompressed getUserMedia capture (echoCancellation toggleable for low latency)
 * - Simple RMS noise gate (prevents speaker feedback)
 * - Real-time autocorrelation pitch detector locked to active musical scale
 * - Retune Speed slider (natural -> hard robotic snap)
 * - Parallel choral harmonizer (root, diatonic 3rd, 5th, octave) + formant shift
 * - 16-band bandpass Vocoder mode modulated by live mic & driven by guitar/tract carrier
 */
import { freqToMidi, midiToFreq, midiToName, snapMidiToScale, transposeDiatonic } from '../scales.js';

export class MicEngine {
  constructor(engine) {
    this.engine = engine;
    this.active = false;
    this.stream = null;
    this.source = null;

    // Settings
    this.echoCancellation = false; // off by default for lower latency
    this.gateThreshold = 0.025; // RMS threshold
    this.retuneSpeed = 0.72; // 0 = natural, 1 = hard robotic snap
    this.autotuneEnabled = true;
    this.formantShift = 0; // -1..+1 (deep baritone -> airy choir)
    this.vocoderMode = false;
    this.harmonyMix = {
      root: 1.0,
      third: 0.45,
      fifth: 0.4,
      octave: 0.3,
    };

    // Analysis / live telemetry
    this.detectedFreq = 0;
    this.targetFreq = 0;
    this.detectedNote = '--';
    this.targetNote = '--';
    this.inputLevel = 0;
    this.gateOpen = false;
    this.smoothedRatio = 1.0;

    // Nodes
    this.gateGain = null;
    this.dryGain = null;
    this.pitchNode = null;
    this.formantFilters = [];
    this.analyser = null;
    this.timeBuf = null;
    this.detectTimer = null;

    // Vocoder nodes (16 bands)
    this.vocoderOutput = null;
    this.vocoderBands = [];
    this.vocoderTimer = null;
    this.vocoderActive = false;

    // Delay-line granular pitch shifter state for root + harmonies
    this.harmShifters = [];
  }

  initNodes() {
    const ctx = this.engine.ctx;
    this.gateGain = ctx.createGain();
    this.gateGain.gain.value = 0;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.timeBuf = new Float32Array(this.analyser.fftSize);

    // Formant filter bank (shapes timbre from deep baritone to airy choir)
    const f1 = ctx.createBiquadFilter();
    f1.type = 'peaking';
    f1.frequency.value = 500;
    f1.Q.value = 2.2;
    f1.gain.value = 0;

    const f2 = ctx.createBiquadFilter();
    f2.type = 'peaking';
    f2.frequency.value = 1500;
    f2.Q.value = 2.6;
    f2.gain.value = 0;

    const f3 = ctx.createBiquadFilter();
    f3.type = 'highshelf';
    f3.frequency.value = 2600;
    f3.gain.value = 0;

    this.formantFilters = [f1, f2, f3];

    // Output mix bus for autotune/harmony path
    this.autotuneOut = ctx.createGain();
    this.autotuneOut.gain.value = 1.0;

    this.dryGain = ctx.createGain();
    this.dryGain.gain.value = 0.0;

    // Build real-time ScriptProcessor pitch-shifter + harmonizer (4 voices: root, 3rd, 5th, oct)
    // Uses dual-window overlapping fractional delay line (zero external deps, low latency)
    const winSize = 1024;
    const bufSize = 4096;
    const delayBuf = new Float32Array(bufSize);
    let writeIdx = 0;
    const phases = [0, 0, 0, 0];
    this.harmRatios = [1.0, 1.25, 1.5, 2.0];

    this.pitchNode = ctx.createScriptProcessor(512, 1, 1);
    this.pitchNode.onaudioprocess = (ev) => {
      const inp = ev.inputBuffer.getChannelData(0);
      const out = ev.outputBuffer.getChannelData(0);
      if (this.vocoderMode) {
        out.fill(0);
        return;
      }

      const mix = [
        this.harmonyMix.root,
        this.harmonyMix.third,
        this.harmonyMix.fifth,
        this.harmonyMix.octave,
      ];
      const norm = Math.max(1, mix[0] + mix[1] + mix[2] + mix[3]) * 0.85;

      for (let i = 0; i < inp.length; i++) {
        delayBuf[writeIdx] = inp[i];
        let sum = 0;

        for (let v = 0; v < 4; v++) {
          const g = mix[v];
          if (g <= 0.005) continue;
          const ratio = v === 0 && !this.autotuneEnabled ? 1.0 : this.harmRatios[v];
          // Phase advances relative to write pointer to shift pitch
          phases[v] += (1 - ratio) / winSize;
          if (phases[v] >= 1) phases[v] -= Math.floor(phases[v]);
          if (phases[v] < 0) phases[v] += 1;

          const pA = phases[v];
          const pB = (phases[v] + 0.5) % 1;

          const dA = pA * winSize + 32;
          const dB = pB * winSize + 32;

          // Triangle crossfade window for smooth overlap-add
          const wA = 1 - Math.abs(2 * pA - 1);
          const wB = 1 - Math.abs(2 * pB - 1);

          const rA = (writeIdx - dA + bufSize) % bufSize;
          const iA = Math.floor(rA);
          const sA = delayBuf[iA] + (delayBuf[(iA + 1) % bufSize] - delayBuf[iA]) * (rA - iA);

          const rB = (writeIdx - dB + bufSize) % bufSize;
          const iB = Math.floor(rB);
          const sB = delayBuf[iB] + (delayBuf[(iB + 1) % bufSize] - delayBuf[iB]) * (rB - iB);

          sum += (sA * wA + sB * wB) * g;
        }

        out[i] = sum / norm;
        writeIdx = (writeIdx + 1) % bufSize;
      }
    };

    // Route autotune/harmony -> formant filters -> autotuneOut -> channels.mic
    this.gateGain.connect(this.dryGain);
    this.dryGain.connect(this.autotuneOut);

    this.gateGain.connect(this.pitchNode);
    this.pitchNode.connect(f1);
    f1.connect(f2);
    f2.connect(f3);
    f3.connect(this.autotuneOut);
    this.autotuneOut.connect(this.engine.channels.mic);

    // 16-band Vocoder setup
    this.vocoderOutput = ctx.createGain();
    this.vocoderOutput.gain.value = 0;
    this.vocoderOutput.connect(this.engine.channels.mic);

    const numBands = 16;
    const minFreq = 130;
    const maxFreq = 7200;
    for (let i = 0; i < numBands; i++) {
      const freq = minFreq * Math.pow(maxFreq / minFreq, i / (numBands - 1));
      // Modulator (mic) bandpass + analyser
      const modBp = ctx.createBiquadFilter();
      modBp.type = 'bandpass';
      modBp.frequency.value = freq;
      modBp.Q.value = 5.5;

      const modAn = ctx.createAnalyser();
      modAn.fftSize = 128;

      // Carrier (guitar/tract bus) bandpass + envelope gain
      const carBp = ctx.createBiquadFilter();
      carBp.type = 'bandpass';
      carBp.frequency.value = freq;
      carBp.Q.value = 6.0;

      const envGain = ctx.createGain();
      envGain.gain.value = 0;

      this.gateGain.connect(modBp);
      modBp.connect(modAn);

      this.engine.vocoderCarrierBus.connect(carBp);
      carBp.connect(envGain);
      envGain.connect(this.vocoderOutput);

      this.vocoderBands.push({ freq, modAn, envGain, buf: new Float32Array(modAn.fftSize) });
    }

    this.applyFormantShift(this.formantShift);
  }

  async start() {
    if (!this.engine.initialized) await this.engine.init();
    if (!this.gateGain) this.initNodes();
    if (this.active) return true;

    try {
      const constraints = {
        audio: {
          echoCancellation: this.echoCancellation,
          noiseSuppression: false,
          autoGainControl: false,
          latency: 0.01,
          channelCount: 1,
        },
        video: false,
      };
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
      this.source = this.engine.ctx.createMediaStreamSource(this.stream);
      this.source.connect(this.analyser);
      this.source.connect(this.gateGain);
      this.active = true;

      this.startAnalysisLoop();
      return true;
    } catch (err) {
      console.error('Mic capture failed:', err);
      this.active = false;
      throw err;
    }
  }

  stop() {
    this.active = false;
    if (this.detectTimer) {
      clearInterval(this.detectTimer);
      this.detectTimer = null;
    }
    if (this.source) {
      try {
        this.source.disconnect();
      } catch (_) {}
      this.source = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.gateGain) {
      this.gateGain.gain.setTargetAtTime(0, this.engine.ctx.currentTime, 0.02);
    }
    this.detectedFreq = 0;
    this.targetFreq = 0;
    this.detectedNote = '--';
    this.targetNote = '--';
    this.gateOpen = false;
  }

  async setEchoCancellation(enabled) {
    this.echoCancellation = enabled;
    if (this.active) {
      this.stop();
      await this.start();
    }
  }

  setVocoderMode(enabled) {
    this.vocoderMode = enabled;
    if (!this.engine.ctx || !this.vocoderOutput) return;
    const t = this.engine.ctx.currentTime;
    this.vocoderOutput.gain.setTargetAtTime(enabled ? 2.6 : 0, t, 0.025);
    this.autotuneOut.gain.setTargetAtTime(enabled ? 0 : 1.0, t, 0.025);
  }

  applyFormantShift(shift) {
    this.formantShift = Math.max(-1, Math.min(1, shift));
    if (!this.formantFilters.length || !this.engine.ctx) return;
    const [f1, f2, f3] = this.formantFilters;
    const t = this.engine.ctx.currentTime;
    const mult = Math.pow(2, this.formantShift * 0.85);
    f1.frequency.setTargetAtTime(Math.max(180, Math.min(1400, 480 * mult)), t, 0.02);
    f1.gain.setTargetAtTime(this.formantShift * -4, t, 0.02);
    f2.frequency.setTargetAtTime(Math.max(600, Math.min(3400, 1480 * mult)), t, 0.02);
    f2.gain.setTargetAtTime(Math.abs(this.formantShift) * 6, t, 0.02);
    f3.gain.setTargetAtTime(this.formantShift * 7, t, 0.02);
  }

  startAnalysisLoop() {
    if (this.detectTimer) clearInterval(this.detectTimer);
    this.detectTimer = setInterval(() => {
      if (!this.active || !this.analyser) return;
      this.analyser.getFloatTimeDomainData(this.timeBuf);

      // RMS level & simple noise gate
      let sumSq = 0;
      for (let i = 0; i < this.timeBuf.length; i++) {
        const s = this.timeBuf[i];
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / this.timeBuf.length);
      this.inputLevel = rms;
      const open = rms >= this.gateThreshold;
      this.gateOpen = open;

      const t = this.engine.ctx.currentTime;
      this.gateGain.gain.setTargetAtTime(open ? 1.0 : 0.0, t, open ? 0.008 : 0.045);

      // Update 16-band vocoder envelopes
      if (this.vocoderMode && this.vocoderBands.length) {
        for (let b = 0; b < this.vocoderBands.length; b++) {
          const band = this.vocoderBands[b];
          band.modAn.getFloatTimeDomainData(band.buf);
          let bSum = 0;
          for (let j = 0; j < band.buf.length; j++) bSum += band.buf[j] * band.buf[j];
          const bRms = Math.sqrt(bSum / band.buf.length);
          const env = open ? Math.min(1.8, bRms * 10.5) : 0;
          band.envGain.gain.setTargetAtTime(env, t, 0.014);
        }
      }

      if (!open) {
        this.detectedFreq = 0;
        this.detectedNote = '--';
        this.targetNote = '--';
        return;
      }

      // Autocorrelation pitch detection (human voice range ~75Hz to ~880Hz)
      const freq = this.autoCorrelate(this.timeBuf, this.engine.ctx.sampleRate);
      if (freq > 75 && freq < 920) {
        this.detectedFreq = freq;
        const detMidi = freqToMidi(freq);
        const tuning = this.engine.tuning;
        const targetMidi = snapMidiToScale(detMidi, tuning);
        this.targetFreq = midiToFreq(targetMidi);
        this.detectedNote = midiToName(detMidi);
        this.targetNote = midiToName(targetMidi);

        const rawRatio = Math.max(0.5, Math.min(2.0, this.targetFreq / freq));
        const alpha = 0.08 + this.retuneSpeed * 0.92; // smooth -> instant robotic snap
        this.smoothedRatio = this.smoothedRatio + (rawRatio - this.smoothedRatio) * alpha;

        // Diatonic harmony ratios relative to detected vocal pitch
        const thirdMidi = transposeDiatonic(targetMidi, 2, tuning);
        const fifthMidi = transposeDiatonic(targetMidi, 4, tuning);
        const octMidi = targetMidi + 12;

        this.harmRatios[0] = this.smoothedRatio;
        this.harmRatios[1] = Math.max(0.5, Math.min(2.5, midiToFreq(thirdMidi) / freq));
        this.harmRatios[2] = Math.max(0.5, Math.min(2.5, midiToFreq(fifthMidi) / freq));
        this.harmRatios[3] = Math.max(0.5, Math.min(3.0, midiToFreq(octMidi) / freq));
      }
    }, 24);
  }

  autoCorrelate(buf, sampleRate) {
    const size = buf.length;
    const minLag = Math.floor(sampleRate / 920);
    const maxLag = Math.floor(sampleRate / 75);

    let bestOffset = -1;
    let bestCorr = 0;

    for (let offset = minLag; offset < maxLag && offset < size / 2; offset++) {
      let corr = 0;
      let energy = 0;
      const lim = size - offset;
      // Stride 2 for crisp real-time performance on Android
      for (let i = 0; i < lim; i += 2) {
        const a = buf[i];
        const b = buf[i + offset];
        corr += a * b;
        energy += a * a + b * b;
      }
      const norm = energy > 0 ? (2 * corr) / energy : 0;
      if (norm > bestCorr) {
        bestCorr = norm;
        bestOffset = offset;
      }
    }

    if (bestCorr > 0.62 && bestOffset > 0) {
      return sampleRate / bestOffset;
    }
    return -1;
  }
}
