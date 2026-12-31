/**
 * FormantLoop Master Audio Engine.
 * Uncompressed 32-bit float linear PCM internal pipeline throughout.
 * No lossy codecs, no Opus/MP3 downsampling.
 */
import { TUNINGS } from '../scales.js';

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.initialized = false;
    this.workletsReady = false;

    // Musical globals
    this.bpm = 128;
    this.swing = 0.08; // 0..0.5
    this.tuningKey = 'FACGCE';
    this.isPlaying = false;

    // Clock state
    this.currentStep = 0; // 0..15
    this.totalSteps = 0;
    this.nextNoteTime = 0;
    this.clockTimer = null;
    this.lookaheadMs = 25;
    this.scheduleAheadSec = 0.1;

    // Subscribers
    this.stepListeners = new Set();
    this.transportListeners = new Set();
    this.tuningListeners = new Set();

    // Sidechain
    this.sidechainEnabled = true;
    this.sidechainDepth = 0.72; // 0..0.95

    // Mixer channels
    this.channels = {};
    this.channelLevels = {
      drums: 0.9,
      guitar: 0.85,
      mic: 0.85,
      tract: 0.75,
      riser: 0.45,
    };

    // Nodes
    this.masterSum = null;
    this.sidechainBus = null;
    this.masterCrusher = null;
    this.glitchNode = null;
    this.limiter = null;
    this.masterGain = null;
    this.analyser = null;
    this.recordTap = null;
    this.vocoderCarrierBus = null;

    // Glitch state
    this.glitchActive = false;
    this.glitchX = 0.5;
    this.glitchY = 0;
  }

  get tuning() {
    return TUNINGS[this.tuningKey] || TUNINGS.FACGCE;
  }

  async init() {
    if (this.initialized) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return this.ctx;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    try {
      this.ctx = new AudioCtx({ latencyHint: 'interactive', sampleRate: 48000 });
    } catch (_) {
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    // Load AudioWorklets if supported
    if (this.ctx.audioWorklet) {
      try {
        await Promise.all([
          this.ctx.audioWorklet.addModule('./js/worklets/bitcrusher.js'),
          this.ctx.audioWorklet.addModule('./js/worklets/glitch.js'),
        ]);
        this.workletsReady = true;
      } catch (err) {
        console.warn('AudioWorklet failed to load, using ScriptProcessor fallback:', err);
        this.workletsReady = false;
      }
    }

    // Core routing nodes
    this.masterSum = this.ctx.createGain();
    this.masterSum.gain.value = 0.92;

    this.sidechainBus = this.ctx.createGain();
    this.sidechainBus.gain.value = 1.0;

    // Carrier bus tapped by Vocoder (Guitar + Vocal Tract synth)
    this.vocoderCarrierBus = this.ctx.createGain();
    this.vocoderCarrierBus.gain.value = 1.0;

    // Master bitcrusher (default: clean 16-bit full rate, mix = 0 bypass)
    this.masterCrusher = this.createBitcrusherNode();
    this.setMasterCrush(16, 1, 0);

    // Master XY Glitch Pad
    this.glitchNode = this.createGlitchNode();

    // Very gentle peak safety ceiling only (prevents hard digital clip at > -0.5 dBFS)
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -0.8;
    this.limiter.knee.value = 3;
    this.limiter.ratio.value = 12;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.08;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.95;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.72;

    this.recordTap = this.ctx.createGain();
    this.recordTap.gain.value = 1.0;

    // Create 5 mixer channels
    const names = ['drums', 'guitar', 'mic', 'tract', 'riser'];
    for (const name of names) {
      const chGain = this.ctx.createGain();
      chGain.gain.value = this.channelLevels[name];
      this.channels[name] = chGain;

      if (name === 'riser' || name === 'tract') {
        chGain.connect(this.sidechainBus);
      } else {
        chGain.connect(this.masterSum);
      }
    }

    this.sidechainBus.connect(this.masterSum);
    this.masterSum.connect(this.masterCrusher.input);
    this.masterCrusher.output.connect(this.glitchNode.input);
    this.glitchNode.output.connect(this.limiter);
    this.limiter.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);
    this.masterGain.connect(this.recordTap);

    this.initialized = true;
    return this.ctx;
  }

  /**
   * Creates an AudioWorklet bitcrusher with graceful ScriptProcessorNode fallback.
   */
  createBitcrusherNode() {
    if (this.workletsReady) {
      const node = new AudioWorkletNode(this.ctx, 'bitcrusher-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      return {
        input: node,
        output: node,
        setParams: (bits, rateFactor, mix) => {
          const t = this.ctx.currentTime;
          node.parameters.get('bits').setValueAtTime(bits, t);
          node.parameters.get('rateFactor').setValueAtTime(rateFactor, t);
          node.parameters.get('mix').setValueAtTime(mix, t);
        },
      };
    }

    // Fallback ScriptProcessorNode (uncompressed float32)
    const state = { bits: 16, rateFactor: 1, mix: 0, phase: [0, 0], last: [0, 0] };
    const sp = this.ctx.createScriptProcessor(512, 2, 2);
    sp.onaudioprocess = (ev) => {
      const bypass = state.mix <= 0.001 || (state.bits >= 15.95 && state.rateFactor <= 1.01);
      const levels = Math.pow(2, state.bits - 1);
      const normFreq = 1 / Math.max(1, state.rateFactor);
      for (let ch = 0; ch < 2; ch++) {
        const inp = ev.inputBuffer.getChannelData(Math.min(ch, ev.inputBuffer.numberOfChannels - 1));
        const out = ev.outputBuffer.getChannelData(ch);
        if (bypass) {
          out.set(inp);
          continue;
        }
        let ph = state.phase[ch];
        let last = state.last[ch];
        for (let i = 0; i < inp.length; i++) {
          const dry = inp[i];
          ph += normFreq;
          if (ph >= 1) {
            ph -= Math.floor(ph);
            last = state.bits >= 15.95 ? dry : Math.round(dry * levels) / levels;
          }
          out[i] = dry * (1 - state.mix) + last * state.mix;
        }
        state.phase[ch] = ph;
        state.last[ch] = last;
      }
    };
    return {
      input: sp,
      output: sp,
      setParams: (bits, rateFactor, mix) => {
        state.bits = bits;
        state.rateFactor = rateFactor;
        state.mix = mix;
      },
    };
  }

  /**
   * Creates the Master XY Glitch node (AudioWorklet or pass-through fallback).
   */
  createGlitchNode() {
    if (this.workletsReady) {
      const node = new AudioWorkletNode(this.ctx, 'glitch-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      return {
        input: node,
        output: node,
        setParams: (active, stutterSamples, tapeStop) => {
          const t = this.ctx.currentTime;
          node.parameters.get('active').setValueAtTime(active ? 1 : 0, t);
          node.parameters.get('stutterSamples').setValueAtTime(stutterSamples, t);
          node.parameters.get('tapeStop').setValueAtTime(tapeStop, t);
        },
      };
    }

    const pass = this.ctx.createGain();
    return {
      input: pass,
      output: pass,
      setParams: () => {},
    };
  }

  setChannelLevel(name, level) {
    const clamped = Math.max(0, Math.min(1.5, level));
    this.channelLevels[name] = clamped;
    if (this.channels[name]) {
      this.channels[name].gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.015);
    }
  }

  setMasterCrush(bits, rateFactor, mix) {
    if (this.masterCrusher) {
      this.masterCrusher.setParams(bits, rateFactor, mix);
    }
  }

  setGlitch(active, xNorm, yNorm) {
    this.glitchActive = active;
    this.glitchX = Math.max(0, Math.min(1, xNorm));
    this.glitchY = Math.max(0, Math.min(1, yNorm));
    if (!this.glitchNode || !this.ctx) return;

    // X-axis maps to musical stutter slice: 1/8 (left) -> 1/16 (mid) -> 1/32 (right)
    const beatSec = 60 / this.bpm;
    let div = 0.5; // 1/8 note
    if (this.glitchX > 0.66) div = 0.125; // 1/32
    else if (this.glitchX > 0.33) div = 0.25; // 1/16

    const stutterSamples = Math.round(beatSec * div * this.ctx.sampleRate);
    this.glitchNode.setParams(active, stutterSamples, this.glitchY);
  }

  triggerSidechain(time) {
    if (!this.sidechainEnabled || !this.sidechainBus || !this.ctx) return;
    const g = this.sidechainBus.gain;
    const minLevel = Math.max(0.08, 1.0 - this.sidechainDepth);
    const beatSec = 60 / this.bpm;
    g.cancelScheduledValues(time);
    g.setValueAtTime(1.0, time);
    g.linearRampToValueAtTime(minLevel, time + 0.014);
    g.exponentialRampToValueAtTime(1.0, time + Math.min(0.45, beatSec * 0.72));
  }

  setBpm(bpm) {
    this.bpm = Math.max(60, Math.min(200, Math.round(bpm)));
    if (this.glitchActive) {
      this.setGlitch(true, this.glitchX, this.glitchY);
    }
  }

  setSwing(swing) {
    this.swing = Math.max(0, Math.min(0.5, swing));
  }

  setTuning(key) {
    if (!TUNINGS[key]) return;
    this.tuningKey = key;
    for (const fn of this.tuningListeners) fn(this.tuning);
  }

  onStep(fn) {
    this.stepListeners.add(fn);
    return () => this.stepListeners.delete(fn);
  }

  onTransport(fn) {
    this.transportListeners.add(fn);
    return () => this.transportListeners.delete(fn);
  }

  onTuning(fn) {
    this.tuningListeners.add(fn);
    return () => this.tuningListeners.delete(fn);
  }

  start() {
    if (!this.initialized || this.isPlaying) return;
    if (this.ctx.state === 'suspended') this.ctx.resume();
    this.isPlaying = true;
    this.currentStep = 0;
    this.totalSteps = 0;
    this.nextNoteTime = this.ctx.currentTime + 0.05;

    for (const fn of this.transportListeners) fn(true);

    this.clockTimer = setInterval(() => this.scheduler(), this.lookaheadMs);
  }

  stop() {
    if (!this.isPlaying) return;
    this.isPlaying = false;
    if (this.clockTimer) {
      clearInterval(this.clockTimer);
      this.clockTimer = null;
    }
    for (const fn of this.transportListeners) fn(false);
  }

  togglePlay() {
    if (this.isPlaying) this.stop();
    else this.start();
  }

  scheduler() {
    if (!this.isPlaying || !this.ctx) return;
    while (this.nextNoteTime < this.ctx.currentTime + this.scheduleAheadSec) {
      const step = this.currentStep;
      const time = this.nextNoteTime;
      const totalStep = this.totalSteps;

      for (const fn of this.stepListeners) {
        fn(step, time, totalStep);
      }

      // Compute duration to next 16th note with swing on odd steps
      const baseStepDur = 60.0 / this.bpm / 4.0;
      const swingOffset = (step % 2 === 0 ? 1 : -1) * baseStepDur * this.swing * 0.5;
      this.nextNoteTime += baseStepDur + swingOffset;

      this.currentStep = (this.currentStep + 1) % 16;
      this.totalSteps += 1;
    }
  }
}
