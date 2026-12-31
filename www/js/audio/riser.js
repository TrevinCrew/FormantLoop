/**
 * Shepard Tone / Binaural Riser Drone Pad.
 * 6 octave-spaced oscillators sweeping infinitely upward with a bell-shaped
 * Gaussian amplitude envelope across log-frequency space.
 * Includes optional stereo binaural detune (6 Hz theta/alpha beat) for headphones.
 * Routed through the sidechain bus so it breathes with the Kick drum.
 */
export class ShepardRiser {
  constructor(engine) {
    this.engine = engine;
    this.tension = 0; // 0..1 slider
    this.binaural = true;
    this.phase = 0; // 0..1 cyclic Shepard phase
    this.numVoices = 6;
    this.baseFreq = 55; // A1
    this.leftOscs = [];
    this.rightOscs = [];
    this.voiceGains = [];
    this.masterGain = null;
    this.timer = null;
  }

  init() {
    const ctx = this.engine.ctx;
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0;

    // Gentle lowpass warmth so the riser feels lush and hypnotic
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2600;
    lp.Q.value = 0.7;

    this.masterGain.connect(lp);
    lp.connect(this.engine.channels.riser);

    for (let i = 0; i < this.numVoices; i++) {
      const vg = ctx.createGain();
      vg.gain.value = 0;

      const panL = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
      const panR = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
      if (panL.pan) {
        panL.pan.value = -0.8;
        panR.pan.value = 0.8;
      }

      const oscL = ctx.createOscillator();
      oscL.type = i < 2 ? 'triangle' : 'sine';
      const oscR = ctx.createOscillator();
      oscR.type = i < 2 ? 'triangle' : 'sine';

      const half = ctx.createGain();
      half.gain.value = 0.5;

      oscL.connect(panL);
      oscR.connect(panR);
      panL.connect(half);
      panR.connect(half);
      half.connect(vg);
      vg.connect(this.masterGain);

      oscL.start();
      oscR.start();

      this.leftOscs.push(oscL);
      this.rightOscs.push(oscR);
      this.voiceGains.push(vg);
    }

    this.updateVoices();
    this.timer = setInterval(() => this.tick(), 30);
  }

  setTension(val) {
    this.tension = Math.max(0, Math.min(1, val));
    if (!this.masterGain || !this.engine.ctx) return;
    // Fade in smoothly from silent at 0 to full atmospheric swell at 1
    const level = this.tension <= 0.01 ? 0 : Math.pow(this.tension, 1.2) * 0.42;
    this.masterGain.gain.setTargetAtTime(level, this.engine.ctx.currentTime, 0.05);
  }

  setBinaural(enabled) {
    this.binaural = enabled;
    this.updateVoices();
  }

  tick() {
    if (this.tension <= 0.01 || !this.engine.ctx) return;
    // Higher tension sweeps upward faster
    const speed = 0.002 + this.tension * 0.012;
    this.phase = (this.phase + speed) % 1;
    this.updateVoices();
  }

  updateVoices() {
    if (!this.leftOscs.length || !this.engine.ctx) return;
    const t = this.engine.ctx.currentTime;
    const detuneHz = this.binaural ? 3.2 : 0; // ~6.4 Hz binaural beat stereo difference

    for (let i = 0; i < this.numVoices; i++) {
      // Position in [0, 1] across the 6-octave span
      const p = (i / this.numVoices + this.phase / this.numVoices) % 1;
      const freq = this.baseFreq * Math.pow(2, p * this.numVoices);

      // Gaussian bell curve peaking in the middle of the spectrum (p = 0.5)
      const centered = (p - 0.5) * 2.0; // -1..1
      const amp = Math.exp(-centered * centered * 3.8) / this.numVoices * 2.1;

      this.leftOscs[i].frequency.setTargetAtTime(freq - detuneHz, t, 0.03);
      this.rightOscs[i].frequency.setTargetAtTime(freq + detuneHz, t, 0.03);
      this.voiceGains[i].gain.setTargetAtTime(amp, t, 0.03);
    }
  }
}
