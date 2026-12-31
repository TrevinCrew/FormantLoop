/**
 * Bitcrushed 16-Step Synthesized Drum Beatmaker.
 * Pure Web Audio API synthesis (no sample packs).
 * 4 tracks: Kick, Snare, Closed Hat, Open Hat / Perc.
 * Each track has its own uncompressed-by-default bitcrusher + sample-rate reducer.
 */
export class DrumMachine {
  constructor(engine) {
    this.engine = engine;
    this.tracks = [
      { id: 'kick', label: 'KICK', color: '#f59e0b', muted: false, bits: 16, rateFactor: 1, crushMix: 0, level: 0.95 },
      { id: 'snare', label: 'SNARE', color: '#ef4444', muted: false, bits: 16, rateFactor: 1, crushMix: 0, level: 0.8 },
      { id: 'chat', label: 'C.HAT', color: '#2dd4bf', muted: false, bits: 16, rateFactor: 1, crushMix: 0, level: 0.65 },
      { id: 'ohat', label: 'O.HAT', color: '#a3e635', muted: false, bits: 16, rateFactor: 1, crushMix: 0, level: 0.55 },
    ];

    // Starter Midwest-emo groove pattern (16 steps)
    this.pattern = {
      kick:  [1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0],
      snare: [0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0],
      chat:  [1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 0, 1, 1, 1, 0],
      ohat:  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    };

    this.trackBuses = {};
    this.trackCrushers = {};
    this.noiseBuffer = null;

    // Live fill/roll state
    this.rollActive = false;
    this.rollTimer = null;
    this.rollTrack = 'snare';
    this.rollSubdiv = 32; // 16 or 32
  }

  init() {
    const ctx = this.engine.ctx;
    // Generate 1-second white noise buffer (raw float32 PCM)
    const len = ctx.sampleRate;
    this.noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    for (const tr of this.tracks) {
      const gain = ctx.createGain();
      gain.gain.value = tr.level;
      const crusher = this.engine.createBitcrusherNode();
      crusher.setParams(tr.bits, tr.rateFactor, tr.crushMix);

      gain.connect(crusher.input);
      crusher.output.connect(this.engine.channels.drums);

      this.trackBuses[tr.id] = gain;
      this.trackCrushers[tr.id] = crusher;
    }

    this.engine.onStep((step, time) => {
      this.playStep(step, time);
    });
  }

  setTrackCrush(trackId, bits, rateFactor, mix) {
    const tr = this.tracks.find((t) => t.id === trackId);
    if (!tr) return;
    tr.bits = bits;
    tr.rateFactor = rateFactor;
    tr.crushMix = mix;
    if (this.trackCrushers[trackId]) {
      this.trackCrushers[trackId].setParams(bits, rateFactor, mix);
    }
  }

  setTrackMute(trackId, muted) {
    const tr = this.tracks.find((t) => t.id === trackId);
    if (tr) tr.muted = muted;
  }

  toggleStep(trackId, step) {
    if (!this.pattern[trackId]) return 0;
    this.pattern[trackId][step] = this.pattern[trackId][step] ? 0 : 1;
    return this.pattern[trackId][step];
  }

  randomize() {
    // Musical weighted randomization
    const kickWeights =  [0.95, 0.08, 0.25, 0.55, 0.05, 0.15, 0.65, 0.15, 0.78, 0.12, 0.35, 0.3, 0.08, 0.55, 0.22, 0.15];
    const snareWeights = [0.05, 0.05, 0.15, 0.1,  0.95, 0.08, 0.12, 0.38, 0.08, 0.12, 0.15, 0.18, 0.92, 0.08, 0.22, 0.3];
    const chatWeights =  [0.85, 0.3,  0.8,  0.4,  0.85, 0.25, 0.85, 0.55, 0.85, 0.3,  0.8,  0.45, 0.85, 0.35, 0.75, 0.5];
    const ohatWeights =  [0.05, 0.05, 0.35, 0.1,  0.05, 0.05, 0.25, 0.2,  0.05, 0.05, 0.45, 0.12, 0.05, 0.08, 0.22, 0.48];

    const pick = (w) => w.map((p) => (Math.random() < p ? 1 : 0));
    this.pattern.kick = pick(kickWeights);
    this.pattern.snare = pick(snareWeights);
    this.pattern.chat = pick(chatWeights);
    this.pattern.ohat = pick(ohatWeights);
    // Guarantee strong downbeat feel
    this.pattern.kick[0] = 1;
    this.pattern.snare[4] = 1;
    this.pattern.snare[12] = 1;
    return this.pattern;
  }

  clear() {
    for (const key of Object.keys(this.pattern)) {
      this.pattern[key].fill(0);
    }
  }

  playStep(step, time) {
    for (const tr of this.tracks) {
      if (tr.muted) continue;
      if (this.pattern[tr.id][step]) {
        this.triggerVoice(tr.id, time, 1.0);
      }
    }
  }

  triggerVoice(id, time, vel = 1.0) {
    if (!this.engine.initialized) return;
    const t = time ?? this.engine.ctx.currentTime;
    const dest = this.trackBuses[id];
    if (!dest) return;

    if (id === 'kick') {
      this.synthKick(t, dest, vel);
      this.engine.triggerSidechain(t);
    } else if (id === 'snare') {
      this.synthSnare(t, dest, vel);
    } else if (id === 'chat') {
      this.synthClosedHat(t, dest, vel);
    } else if (id === 'ohat') {
      this.synthOpenHat(t, dest, vel);
    }
  }

  synthKick(time, dest, vel) {
    const ctx = this.engine.ctx;
    const osc = ctx.createOscillator();
    const clickOsc = ctx.createOscillator();
    const gain = ctx.createGain();
    const clickGain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(155, time);
    osc.frequency.exponentialRampToValueAtTime(48, time + 0.085);
    osc.frequency.exponentialRampToValueAtTime(34, time + 0.34);

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(0.95 * vel, time + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.36);

    // Punchy beater click
    clickOsc.type = 'triangle';
    clickOsc.frequency.setValueAtTime(920, time);
    clickOsc.frequency.exponentialRampToValueAtTime(140, time + 0.018);
    clickGain.gain.setValueAtTime(0.32 * vel, time);
    clickGain.gain.exponentialRampToValueAtTime(0.001, time + 0.02);

    osc.connect(gain);
    clickOsc.connect(clickGain);
    gain.connect(dest);
    clickGain.connect(dest);

    osc.start(time);
    osc.stop(time + 0.38);
    clickOsc.start(time);
    clickOsc.stop(time + 0.025);
  }

  synthSnare(time, dest, vel) {
    const ctx = this.engine.ctx;
    // Noise snap
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(2100, time);
    hp.Q.value = 0.7;
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.68 * vel, time);
    nGain.gain.exponentialRampToValueAtTime(0.001, time + 0.16);

    noise.connect(hp);
    hp.connect(nGain);
    nGain.connect(dest);
    noise.start(time);
    noise.stop(time + 0.18);

    // Body tone
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(215, time);
    osc.frequency.exponentialRampToValueAtTime(118, time + 0.09);
    const oGain = ctx.createGain();
    oGain.gain.setValueAtTime(0.55 * vel, time);
    oGain.gain.exponentialRampToValueAtTime(0.001, time + 0.11);

    osc.connect(oGain);
    oGain.connect(dest);
    osc.start(time);
    osc.stop(time + 0.12);
  }

  synthClosedHat(time, dest, vel) {
    const ctx = this.engine.ctx;
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(7600, time);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(10400, time);
    bp.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.45 * vel, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.055);

    noise.connect(hp);
    hp.connect(bp);
    bp.connect(gain);
    gain.connect(dest);
    noise.start(time);
    noise.stop(time + 0.065);
  }

  synthOpenHat(time, dest, vel) {
    const ctx = this.engine.ctx;
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(6400, time);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(8800, time);
    bp.Q.value = 0.9;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.42 * vel, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.28);

    noise.connect(hp);
    hp.connect(bp);
    bp.connect(gain);
    gain.connect(dest);
    noise.start(time);
    noise.stop(time + 0.32);
  }

  startRoll(trackId = 'snare', subdiv = 32) {
    if (this.rollActive || !this.engine.initialized) return;
    this.rollActive = true;
    this.rollTrack = trackId;
    this.rollSubdiv = subdiv;

    const stepMs = (60000 / this.engine.bpm) * (4 / subdiv);
    let count = 0;
    const fire = () => {
      if (!this.rollActive) return;
      const vel = 0.65 + 0.35 * ((count % 4) / 3);
      this.triggerVoice(this.rollTrack, this.engine.ctx.currentTime + 0.005, vel);
      count++;
    };
    fire();
    this.rollTimer = setInterval(fire, Math.max(35, stepMs));
  }

  stopRoll() {
    this.rollActive = false;
    if (this.rollTimer) {
      clearInterval(this.rollTimer);
      this.rollTimer = null;
    }
  }
}
