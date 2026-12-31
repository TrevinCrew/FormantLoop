/**
 * Touch Vocal Tract ("Pink Trombone" inspired 2D formant synthesizer).
 * Dragging on the 2D canvas shapes throat/tongue constriction to sweep
 * real-time vowel formants (a, e, i, o, u) over a glottal pulse/sawtooth carrier.
 * Modes:
 * - Solo talkbox voice
 * - Harmonizer pad mode (root + diatonic 3rd + 5th + octave chords snapped to active scale)
 * Also feeds the Vocoder carrier bus so you can talk/sing through the tract.
 */
import { midiToFreq, snapMidiToScale, transposeDiatonic } from '../scales.js';

// Vowel formant targets (F1, F2, F3 in Hz)
const VOWELS = [
  { label: 'u', x: 0.14, y: 0.18, f1: 300, f2: 870, f3: 2240 },
  { label: 'o', x: 0.16, y: 0.56, f1: 500, f2: 960, f3: 2400 },
  { label: 'a', x: 0.50, y: 0.85, f1: 730, f2: 1120, f3: 2450 },
  { label: 'e', x: 0.84, y: 0.54, f1: 530, f2: 1840, f3: 2480 },
  { label: 'i', x: 0.86, y: 0.18, f1: 270, f2: 2290, f3: 3010 },
];

export class VocalTract {
  constructor(engine) {
    this.engine = engine;
    this.active = false;
    this.chordMode = false; // false = solo talkbox, true = harmonizer pad
    this.droneLatch = false;
    this.x = 0.5;
    this.y = 0.72;
    this.baseMidi = 53; // F3
    this.currentVowel = 'a';
    this.vowels = VOWELS;

    this.carrierOscs = [];
    this.carrierGains = [];
    this.carrierSum = null;
    this.filters = [];
    this.masterEnv = null;
    this.currentFormants = { f1: 700, f2: 1220, f3: 2500 };
  }

  init() {
    const ctx = this.engine.ctx;
    this.carrierSum = ctx.createGain();
    this.carrierSum.gain.value = 0.3;

    // 4 glottal/sawtooth carrier oscillators for solo or chord harmonizer pads
    for (let i = 0; i < 4; i++) {
      const osc = ctx.createOscillator();
      osc.type = i === 0 ? 'sawtooth' : 'triangle';
      const g = ctx.createGain();
      g.gain.value = i === 0 ? 0.7 : 0;
      osc.connect(g);
      g.connect(this.carrierSum);
      osc.start();
      this.carrierOscs.push(osc);
      this.carrierGains.push(g);
    }

    // 3 parallel resonant formant bandpass filters (F1, F2, F3)
    this.masterEnv = ctx.createGain();
    this.masterEnv.gain.value = 0;

    const specs = [
      { f: 700, q: 6.5, g: 1.5 },
      { f: 1220, q: 7.5, g: 1.1 },
      { f: 2500, q: 9.0, g: 0.55 },
    ];

    this.filters = specs.map((s) => {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = s.f;
      bp.Q.value = s.q;

      const fg = ctx.createGain();
      fg.gain.value = s.g;

      this.carrierSum.connect(bp);
      bp.connect(fg);
      fg.connect(this.masterEnv);
      return bp;
    });

    // Subtle throat warmth lowpass
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3400;

    this.masterEnv.connect(lp);
    lp.connect(this.engine.channels.tract);
    // Also feed vocoder carrier bus so mic can vocode the vocal tract!
    lp.connect(this.engine.vocoderCarrierBus);

    this.engine.onTuning(() => this.updatePitch());
    this.updatePitch();
    this.updateFormants(this.x, this.y);
  }

  updatePitch() {
    if (!this.carrierOscs.length || !this.engine.ctx) return;
    const t = this.engine.ctx.currentTime;
    const tuning = this.engine.tuning;
    const rootMidi = snapMidiToScale(48 + tuning.rootPc, tuning); // e.g. F3 / D3
    this.baseMidi = rootMidi;

    const chordMidis = [
      rootMidi,
      transposeDiatonic(rootMidi, 2, tuning),
      transposeDiatonic(rootMidi, 4, tuning),
      rootMidi + 12,
    ];

    for (let i = 0; i < 4; i++) {
      this.carrierOscs[i].frequency.setTargetAtTime(midiToFreq(chordMidis[i]), t, 0.02);
      const gainTarget = i === 0 ? 0.72 : this.chordMode ? (i === 3 ? 0.28 : 0.42) : 0;
      this.carrierGains[i].gain.setTargetAtTime(gainTarget, t, 0.03);
    }
  }

  setChordMode(enabled) {
    this.chordMode = enabled;
    this.updatePitch();
  }

  setDroneLatch(enabled) {
    this.droneLatch = enabled;
    if (!this.masterEnv || !this.engine.ctx) return;
    const t = this.engine.ctx.currentTime;
    if (enabled) {
      this.masterEnv.gain.setTargetAtTime(0.85, t, 0.05);
    } else if (!this.active) {
      this.masterEnv.gain.setTargetAtTime(0, t, 0.08);
    }
  }

  startTouch(xNorm, yNorm) {
    if (!this.engine.initialized) return;
    if (!this.masterEnv) this.init();
    this.active = true;
    this.updateFormants(xNorm, yNorm);
    const t = this.engine.ctx.currentTime;
    this.masterEnv.gain.setTargetAtTime(0.95, t, 0.015);
  }

  moveTouch(xNorm, yNorm) {
    if (!this.masterEnv) return;
    this.updateFormants(xNorm, yNorm);
  }

  endTouch() {
    this.active = false;
    if (!this.masterEnv || !this.engine.ctx) return;
    if (!this.droneLatch) {
      this.masterEnv.gain.setTargetAtTime(0, this.engine.ctx.currentTime, 0.06);
    }
  }

  updateFormants(xNorm, yNorm) {
    this.x = Math.max(0, Math.min(1, xNorm));
    this.y = Math.max(0, Math.min(1, yNorm));
    if (!this.filters.length || !this.engine.ctx) return;

    // Inverse-distance interpolation between vowel anchor points
    let wSum = 0;
    let f1 = 0;
    let f2 = 0;
    let f3 = 0;
    let nearest = VOWELS[0];
    let nearestDist = Infinity;

    for (const v of VOWELS) {
      const dx = this.x - v.x;
      const dy = this.y - v.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < nearestDist) {
        nearestDist = d;
        nearest = v;
      }
      const w = 1 / (d * d + 0.018);
      wSum += w;
      f1 += v.f1 * w;
      f2 += v.f2 * w;
      f3 += v.f3 * w;
    }

    f1 /= wSum;
    f2 /= wSum;
    f3 /= wSum;

    this.currentVowel = nearest.label;
    this.currentFormants = { f1, f2, f3 };

    const t = this.engine.ctx.currentTime;
    this.filters[0].frequency.setTargetAtTime(f1, t, 0.018);
    this.filters[1].frequency.setTargetAtTime(f2, t, 0.018);
    this.filters[2].frequency.setTargetAtTime(f3, t, 0.018);
  }
}
