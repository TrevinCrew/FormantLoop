/**
 * Midwest Emo 6-String Karplus-Strong Guitar & 4-Bar Clock-Synced Looper.
 * Pure Web Audio raw 32-bit float synthesis with zero external sample packs.
 * Feeds both the guitar mixer bus and the vocoder carrier bus.
 */
import { midiToFreq, midiToName } from '../scales.js';

export class GuitarLooper {
  constructor(engine) {
    this.engine = engine;
    this.output = null;
    this.bodyFilter = null;
    this.damping = 0.996; // acoustic/twinkly electric ring
    this.brightness = 0.55; // lowpass averaging factor

    // 4-bar clock-synced looper state (64 sixteenth-note steps)
    this.loopSteps = 64;
    this.loopEvents = []; // { step, frac, stringIdx, fret, vel }
    this.state = 'idle'; // 'idle' | 'countin' | 'recording' | 'playing'
    this.countInRemaining = 0;
    this.recordStepCounter = 0;
    this.playStepCounter = 0;
    this.onStateChange = null;
  }

  init() {
    const ctx = this.engine.ctx;
    this.output = ctx.createGain();
    this.output.gain.value = 0.9;

    // Warm amp-like cab/body shaping
    this.bodyFilter = ctx.createBiquadFilter();
    this.bodyFilter.type = 'lowpass';
    this.bodyFilter.frequency.value = 4600;
    this.bodyFilter.Q.value = 0.8;

    const shimmer = ctx.createBiquadFilter();
    shimmer.type = 'peaking';
    shimmer.frequency.value = 1850;
    shimmer.Q.value = 1.2;
    shimmer.gain.value = 3.0;

    this.output.connect(shimmer);
    shimmer.connect(this.bodyFilter);
    this.bodyFilter.connect(this.engine.channels.guitar);
    this.bodyFilter.connect(this.engine.vocoderCarrierBus);

    // Sync looper to master BPM clock
    this.engine.onStep((step, time) => this.onClockStep(step, time));
  }

  getStrings() {
    return this.engine.tuning.strings;
  }

  pluck(stringIdx, fret = 0, vel = 0.9, time = null, fromLoop = false) {
    if (!this.engine.initialized || !this.output) return null;
    const strings = this.getStrings();
    const s = strings[stringIdx];
    if (!s) return null;

    const ctx = this.engine.ctx;
    const t = time ?? ctx.currentTime;
    const midi = s.midi + fret;
    const freq = midiToFreq(midi);

    // Synthesize Karplus-Strong plucked buffer (raw 32-bit float PCM)
    const duration = Math.max(1.2, Math.min(3.2, 220 / Math.max(60, freq) + 1.0));
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * duration);
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const out = buffer.getChannelData(0);

    const period = Math.max(4, Math.round(sampleRate / freq));
    const delayLine = new Float32Array(period);

    // Shaped noise excitation burst (warmer for lower frets/strings)
    let prevNoise = 0;
    const excColor = 0.35 + (stringIdx / 5) * 0.45;
    for (let i = 0; i < period; i++) {
      const white = Math.random() * 2 - 1;
      prevNoise = prevNoise * (1 - excColor) + white * excColor;
      delayLine[i] = prevNoise * vel;
    }

    // String feedback decay tuned per pitch so high strings sparkle & low strings ring cleanly
    const damp = Math.min(0.9978, this.damping - (stringIdx * 0.00055));
    const blend = Math.max(0.25, Math.min(0.65, this.brightness));
    let ptr = 0;

    for (let i = 0; i < length; i++) {
      const curr = delayLine[ptr];
      const next = delayLine[(ptr + 1) % period];
      // Two-point averaging lowpass filter for natural string loss
      const filtered = (curr * blend + next * (1 - blend)) * damp;
      delayLine[ptr] = filtered;
      out[i] = curr;
      ptr = (ptr + 1) % period;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.65, t);
    gain.gain.setTargetAtTime(0.001, t + duration - 0.12, 0.04);

    src.connect(gain);
    gain.connect(this.output);
    src.start(t);
    src.stop(t + duration);

    // Capture into looper if recording
    if (!fromLoop && this.state === 'recording') {
      this.loopEvents.push({
        step: this.recordStepCounter,
        stringIdx,
        fret,
        vel,
      });
    }

    return { name: midiToName(midi), midi, freq };
  }

  toggleLoopRecord() {
    if (!this.engine.initialized) return;
    if (this.state === 'idle' || this.state === 'playing') {
      // Start 1-bar (16 steps) count-in and ensure master clock is running
      this.state = 'countin';
      this.countInRemaining = 16;
      this.recordStepCounter = 0;
      this.loopEvents = [];
      if (!this.engine.isPlaying) {
        this.engine.start();
      }
      this.emitState();
    } else if (this.state === 'countin' || this.state === 'recording') {
      if (this.loopEvents.length > 0) {
        this.state = 'playing';
        this.playStepCounter = 0;
      } else {
        this.state = 'idle';
      }
      this.emitState();
    }
  }

  clearLoop() {
    this.loopEvents = [];
    this.state = 'idle';
    this.recordStepCounter = 0;
    this.playStepCounter = 0;
    this.emitState();
  }

  onClockStep(step, time) {
    if (this.state === 'countin') {
      // Play crisp metronome wood-click on quarter notes during count-in
      if (step % 4 === 0) {
        this.playCountClick(time, step === 0 ? 1100 : 780);
      }
      this.countInRemaining--;
      this.emitState();
      if (this.countInRemaining <= 0) {
        this.state = 'recording';
        this.recordStepCounter = 0;
        this.emitState();
      }
      return;
    }

    if (this.state === 'recording') {
      // Replay already-captured events if overdubbing isn't used; advance 4-bar counter
      this.recordStepCounter++;
      this.emitState();
      if (this.recordStepCounter >= this.loopSteps) {
        this.state = this.loopEvents.length > 0 ? 'playing' : 'idle';
        this.playStepCounter = 0;
        this.emitState();
      }
      return;
    }

    if (this.state === 'playing' && this.loopEvents.length > 0) {
      const s = this.playStepCounter;
      for (const ev of this.loopEvents) {
        if (ev.step === s) {
          this.pluck(ev.stringIdx, ev.fret, ev.vel, time, true);
        }
      }
      this.playStepCounter = (this.playStepCounter + 1) % this.loopSteps;
      this.emitState();
    }
  }

  playCountClick(time, freq) {
    const ctx = this.engine.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, time);
    g.gain.setValueAtTime(0.28, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.045);
    osc.connect(g);
    g.connect(this.engine.masterSum);
    osc.start(time);
    osc.stop(time + 0.05);
  }

  emitState() {
    if (this.onStateChange) {
      this.onStateChange({
        state: this.state,
        countInRemaining: this.countInRemaining,
        recordStep: this.recordStepCounter,
        playStep: this.playStepCounter,
        loopSteps: this.loopSteps,
        eventCount: this.loopEvents.length,
      });
    }
  }
}
