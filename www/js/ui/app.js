/**
 * FormantLoop UI Controller
 * Connects the 4-tab mobile interface to the uncompressed 32-bit float AudioEngine.
 */
import { AudioEngine } from '../audio/engine.js';
import { DrumMachine } from '../audio/drums.js';
import { MicEngine } from '../audio/mic.js';
import { VocalTract } from '../audio/vocalTract.js';
import { GuitarLooper } from '../audio/guitar.js';
import { ShepardRiser } from '../audio/riser.js';
import { WavRecorder } from '../audio/wavRecorder.js';

const engine = new AudioEngine();
const drums = new DrumMachine(engine);
const mic = new MicEngine(engine);
const tract = new VocalTract(engine);
const guitar = new GuitarLooper(engine);
const riser = new ShepardRiser(engine);
const recorder = new WavRecorder(engine);

const FRETS = [0, 2, 4, 5, 7, 9, 12];
let selectedCrushTrack = 'kick';
let rollSubdiv = 32;
let wavBitDepth = 24;
let modulesReady = false;
let lastPlayheadStep = -1;

// Native Android bridge callback hook
window.onWavSaved = (success, message) => {
  const el = document.getElementById('wavStatus');
  if (el) {
    el.textContent = success ? `Saved: ${message}` : `Save error: ${message}`;
    el.style.color = success ? '#2dd4bf' : '#ef4444';
  }
};

async function ensureAudio() {
  await engine.init();
  if (!modulesReady) {
    drums.init();
    tract.init();
    guitar.init();
    riser.init();
    mic.initNodes();
    modulesReady = true;

    const srKhz = (engine.ctx.sampleRate / 1000).toFixed(1);
    document.getElementById('pcmBadge').textContent = `${srKhz}k · 32F`;
    document.getElementById('audioStatusDot').classList.add('live');
    updateMasterCrushLabels();
    updateTrackCrushUI();
    startVisualLoop();
  }
}

/* ==================== TAB NAVIGATION ==================== */
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab;
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
  });
});

/* ==================== TRANSPORT HEADER ==================== */
const playBtn = document.getElementById('playBtn');
const playIcon = document.getElementById('playIcon');
const playLabel = document.getElementById('playLabel');

playBtn.addEventListener('click', async () => {
  await ensureAudio();
  engine.togglePlay();
});

engine.onTransport((playing) => {
  playBtn.classList.toggle('playing', playing);
  playIcon.textContent = playing ? '■' : '▶';
  playLabel.textContent = playing ? 'STOP' : 'PLAY';
  if (!playing) highlightPlayhead(-1);
});

const bpmVal = document.getElementById('bpmVal');
function changeBpm(delta) {
  engine.setBpm(engine.bpm + delta);
  bpmVal.textContent = engine.bpm;
}
document.getElementById('bpmDown').addEventListener('click', () => changeBpm(-2));
document.getElementById('bpmUp').addEventListener('click', () => changeBpm(2));

const tuningSelect = document.getElementById('tuningSelect');
tuningSelect.addEventListener('change', (e) => {
  engine.setTuning(e.target.value);
});

engine.onTuning((tuning) => {
  document.getElementById('tuningSubtitle').textContent = tuning.subtitle;
  renderGuitarBoard();
});

/* ==================== TAB 1: DRUMS ==================== */
const stepGrid = document.getElementById('stepGrid');
const stepButtons = {};

function renderDrumGrid() {
  stepGrid.innerHTML = '';
  for (const tr of drums.tracks) {
    stepButtons[tr.id] = [];
    const row = document.createElement('div');
    row.className = 'drum-row';

    const labelBtn = document.createElement('button');
    labelBtn.className = 'track-btn' + (tr.muted ? ' muted' : '');
    labelBtn.textContent = tr.label;
    labelBtn.style.borderLeft = `3px solid ${tr.color}`;
    labelBtn.addEventListener('click', async () => {
      await ensureAudio();
      drums.setTrackMute(tr.id, !tr.muted);
      labelBtn.classList.toggle('muted', tr.muted);
    });

    const stepsWrap = document.createElement('div');
    stepsWrap.className = 'steps-wrap';

    for (let s = 0; s < 16; s++) {
      const btn = document.createElement('button');
      const isOn = drums.pattern[tr.id][s] === 1;
      btn.className = 'step-btn' + (Math.floor(s / 4) % 2 === 1 ? ' beat-alt' : '') + (isOn ? ' on' : '');
      btn.style.backgroundColor = isOn ? tr.color : '';
      btn.addEventListener('pointerdown', async (ev) => {
        ev.preventDefault();
        await ensureAudio();
        const nowOn = drums.toggleStep(tr.id, s);
        btn.classList.toggle('on', nowOn === 1);
        btn.style.backgroundColor = nowOn ? tr.color : '';
        if (nowOn && !engine.isPlaying) {
          drums.triggerVoice(tr.id, null, 0.9);
        }
      });
      stepsWrap.appendChild(btn);
      stepButtons[tr.id].push(btn);
    }

    row.appendChild(labelBtn);
    row.appendChild(stepsWrap);
    stepGrid.appendChild(row);
  }
}

function highlightPlayhead(step) {
  if (lastPlayheadStep >= 0) {
    for (const tr of drums.tracks) {
      stepButtons[tr.id]?.[lastPlayheadStep]?.classList.remove('playhead');
    }
  }
  if (step >= 0) {
    for (const tr of drums.tracks) {
      stepButtons[tr.id]?.[step]?.classList.add('playhead');
    }
  }
  lastPlayheadStep = step;
}

engine.onStep((step, time) => {
  const delayMs = Math.max(0, (time - engine.ctx.currentTime) * 1000);
  setTimeout(() => highlightPlayhead(step), delayMs);
});

document.getElementById('randPatternBtn').addEventListener('click', async () => {
  await ensureAudio();
  drums.randomize();
  renderDrumGrid();
});

document.getElementById('clearPatternBtn').addEventListener('click', () => {
  drums.clear();
  renderDrumGrid();
});

const rollBtn = document.getElementById('rollBtn');
const rollSubdivBtn = document.getElementById('rollSubdivBtn');
rollSubdivBtn.addEventListener('click', () => {
  rollSubdiv = rollSubdiv === 32 ? 16 : 32;
  rollSubdivBtn.textContent = `1/${rollSubdiv}`;
});

rollBtn.addEventListener('pointerdown', async (ev) => {
  ev.preventDefault();
  await ensureAudio();
  rollBtn.setPointerCapture(ev.pointerId);
  rollBtn.classList.add('active');
  drums.startRoll(selectedCrushTrack, rollSubdiv);
});

const endRoll = () => {
  rollBtn.classList.remove('active');
  drums.stopRoll();
};
rollBtn.addEventListener('pointerup', endRoll);
rollBtn.addEventListener('pointercancel', endRoll);

document.getElementById('swingSlider').addEventListener('input', (e) => {
  const val = Number(e.target.value);
  document.getElementById('swingVal').textContent = `${val}%`;
  engine.setSwing(val / 100);
});

const sidechainToggle = document.getElementById('sidechainToggle');
sidechainToggle.addEventListener('click', () => {
  engine.sidechainEnabled = !engine.sidechainEnabled;
  sidechainToggle.classList.toggle('active', engine.sidechainEnabled);
});

document.getElementById('sidechainDepth').addEventListener('input', (e) => {
  engine.sidechainDepth = Number(e.target.value) / 100;
});

// Per-track Bitcrusher UI
const trkBits = document.getElementById('trkBits');
const trkRate = document.getElementById('trkRate');
const trkMix = document.getElementById('trkMix');

function updateTrackCrushUI() {
  const tr = drums.tracks.find((t) => t.id === selectedCrushTrack);
  if (!tr) return;
  trkBits.value = tr.bits;
  trkRate.value = tr.rateFactor;
  trkMix.value = Math.round(tr.crushMix * 100);
  const sr = ((engine.ctx?.sampleRate || 48000) / tr.rateFactor / 1000).toFixed(1);
  document.getElementById('trkBitsVal').textContent = tr.bits >= 15.95 ? '16-bit (clean)' : `${tr.bits}-bit`;
  document.getElementById('trkRateVal').textContent = `${sr} kHz`;
  document.getElementById('trkMixVal').textContent = `${Math.round(tr.crushMix * 100)}%`;
}

document.querySelectorAll('#crushTrackTabs .chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    selectedCrushTrack = chip.dataset.track;
    document.querySelectorAll('#crushTrackTabs .chip').forEach((c) => c.classList.toggle('active', c === chip));
    updateTrackCrushUI();
  });
});

function applyTrackCrush() {
  const bits = Number(trkBits.value);
  const rf = Number(trkRate.value);
  const mix = Number(trkMix.value) / 100;
  drums.setTrackCrush(selectedCrushTrack, bits, rf, mix);
  updateTrackCrushUI();
}
trkBits.addEventListener('input', applyTrackCrush);
trkRate.addEventListener('input', applyTrackCrush);
trkMix.addEventListener('input', applyTrackCrush);

/* ==================== TAB 2: GUITAR / LOOPER ==================== */
const guitarBoard = document.getElementById('guitarBoard');

function renderGuitarBoard() {
  guitarBoard.innerHTML = '';
  const strings = engine.tuning.strings;
  // Render top-to-bottom high string to low string (like guitar tab)
  for (let i = strings.length - 1; i >= 0; i--) {
    const s = strings[i];
    const row = document.createElement('div');
    row.className = 'g-string';
    row.style.setProperty('--str-w', `${1.2 + (5 - i) * 0.45}px`);

    const label = document.createElement('span');
    label.className = 'g-label';
    label.textContent = s.name;
    row.appendChild(label);

    for (const fret of FRETS) {
      const cell = document.createElement('button');
      cell.className = 'g-cell';
      cell.dataset.str = i;
      cell.dataset.fret = fret;

      const trigger = async (ev) => {
        ev.preventDefault();
        await ensureAudio();
        guitar.pluck(i, fret, 0.92);
        cell.classList.add('hit');
        setTimeout(() => cell.classList.remove('hit'), 160);
      };

      cell.addEventListener('pointerdown', trigger);
      row.appendChild(cell);
    }
    guitarBoard.appendChild(row);
  }
}

document.getElementById('strumDownBtn').addEventListener('click', async () => {
  await ensureAudio();
  const base = engine.ctx.currentTime;
  for (let i = 0; i < 6; i++) guitar.pluck(i, 0, 0.85, base + i * 0.028);
});

document.getElementById('strumUpBtn').addEventListener('click', async () => {
  await ensureAudio();
  const base = engine.ctx.currentTime;
  for (let i = 5; i >= 0; i--) guitar.pluck(i, 0, 0.82, base + (5 - i) * 0.026);
});

document.getElementById('guitarBright').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  guitar.brightness = v / 100;
  document.getElementById('guitarBrightVal').textContent = `${v}%`;
});

const loopRecBtn = document.getElementById('loopRecBtn');
const loopStatus = document.getElementById('loopStatus');
const loopProgressBar = document.getElementById('loopProgressBar');

loopRecBtn.addEventListener('click', async () => {
  await ensureAudio();
  guitar.toggleLoopRecord();
});

document.getElementById('loopClearBtn').addEventListener('click', () => {
  guitar.clearLoop();
});

guitar.onStateChange = (st) => {
  loopRecBtn.classList.toggle('recording', st.state === 'recording' || st.state === 'countin');
  if (st.state === 'countin') {
    const beat = Math.ceil(st.countInRemaining / 4);
    loopStatus.textContent = `COUNT-IN ${beat}`;
    loopRecBtn.textContent = 'CANCEL';
    loopProgressBar.style.width = `${((16 - st.countInRemaining) / 16) * 100}%`;
    loopProgressBar.style.background = '#2dd4bf';
  } else if (st.state === 'recording') {
    loopStatus.textContent = `REC (${st.eventCount})`;
    loopRecBtn.textContent = 'STOP REC';
    loopProgressBar.style.width = `${(st.recordStep / st.loopSteps) * 100}%`;
    loopProgressBar.style.background = '#ef4444';
  } else if (st.state === 'playing') {
    loopStatus.textContent = `LOOPING (${st.eventCount})`;
    loopRecBtn.textContent = 'RE-RECORD';
    loopProgressBar.style.width = `${(st.playStep / st.loopSteps) * 100}%`;
    loopProgressBar.style.background = '#f59e0b';
  } else {
    loopStatus.textContent = 'IDLE';
    loopRecBtn.textContent = 'REC (1-BAR COUNT-IN)';
    loopProgressBar.style.width = '0%';
  }
};

/* ==================== TAB 3: VOX / TRACT ==================== */
const micToggleBtn = document.getElementById('micToggleBtn');
micToggleBtn.addEventListener('click', async () => {
  await ensureAudio();
  if (!mic.active) {
    try {
      await mic.start();
      micToggleBtn.classList.add('active');
      micToggleBtn.textContent = 'MIC ON';
    } catch (_) {
      micToggleBtn.textContent = 'NO MIC';
    }
  } else {
    mic.stop();
    micToggleBtn.classList.remove('active');
    micToggleBtn.textContent = 'MIC OFF';
  }
});

const autotuneToggle = document.getElementById('autotuneToggle');
autotuneToggle.addEventListener('click', () => {
  mic.autotuneEnabled = !mic.autotuneEnabled;
  autotuneToggle.classList.toggle('active', mic.autotuneEnabled);
});

const vocoderToggle = document.getElementById('vocoderToggle');
vocoderToggle.addEventListener('click', async () => {
  await ensureAudio();
  mic.setVocoderMode(!mic.vocoderMode);
  vocoderToggle.classList.toggle('active', mic.vocoderMode);
});

const echoCancelToggle = document.getElementById('echoCancelToggle');
echoCancelToggle.addEventListener('click', async () => {
  const next = !mic.echoCancellation;
  echoCancelToggle.classList.toggle('active', next);
  echoCancelToggle.textContent = `ECHO CANCEL: ${next ? 'ON' : 'OFF'}`;
  await mic.setEchoCancellation(next);
});

document.getElementById('retuneSlider').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  mic.retuneSpeed = v / 100;
  document.getElementById('retuneVal').textContent = `${v}%`;
});

document.getElementById('formantSlider').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  mic.applyFormantShift(v / 100);
  document.getElementById('formantVal').textContent = v > 0 ? `+${v}` : `${v}`;
});

document.getElementById('gateSlider').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  mic.gateThreshold = v / 1000;
  document.getElementById('gateVal').textContent = `${v}`;
  document.getElementById('gateMarker').style.left = `${Math.min(95, (v / 150) * 100)}%`;
});

document.getElementById('harmRoot').addEventListener('input', (e) => (mic.harmonyMix.root = e.target.value / 100));
document.getElementById('harmThird').addEventListener('input', (e) => (mic.harmonyMix.third = e.target.value / 100));
document.getElementById('harmFifth').addEventListener('input', (e) => (mic.harmonyMix.fifth = e.target.value / 100));
document.getElementById('harmOct').addEventListener('input', (e) => (mic.harmonyMix.octave = e.target.value / 100));

// 2D Vocal Tract Canvas
const tractCanvas = document.getElementById('tractCanvas');
const tractCtx = tractCanvas.getContext('2d');
let tractPointerId = null;

function getCanvasNorm(canvas, ev) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)),
  };
}

tractCanvas.addEventListener('pointerdown', async (ev) => {
  ev.preventDefault();
  await ensureAudio();
  tractPointerId = ev.pointerId;
  tractCanvas.setPointerCapture(ev.pointerId);
  const { x, y } = getCanvasNorm(tractCanvas, ev);
  tract.startTouch(x, y);
  drawTractCanvas();
});

tractCanvas.addEventListener('pointermove', (ev) => {
  if (tractPointerId !== ev.pointerId) return;
  const { x, y } = getCanvasNorm(tractCanvas, ev);
  tract.moveTouch(x, y);
  drawTractCanvas();
});

const endTract = (ev) => {
  if (tractPointerId !== ev.pointerId) return;
  tractPointerId = null;
  tract.endTouch();
  drawTractCanvas();
};
tractCanvas.addEventListener('pointerup', endTract);
tractCanvas.addEventListener('pointercancel', endTract);

const tractChordToggle = document.getElementById('tractChordToggle');
tractChordToggle.addEventListener('click', async () => {
  await ensureAudio();
  tract.setChordMode(!tract.chordMode);
  tractChordToggle.classList.toggle('active', tract.chordMode);
});

const tractLatchToggle = document.getElementById('tractLatchToggle');
tractLatchToggle.addEventListener('click', async () => {
  await ensureAudio();
  tract.setDroneLatch(!tract.droneLatch);
  tractLatchToggle.classList.toggle('active', tract.droneLatch);
  drawTractCanvas();
});

function drawTractCanvas() {
  const w = tractCanvas.width;
  const h = tractCanvas.height;
  tractCtx.fillStyle = '#0d0e11';
  tractCtx.fillRect(0, 0, w, h);

  // Subtle anatomical vocal-tract tube curve silhouette
  const cx = tract.x * w;
  const cy = tract.y * h;

  tractCtx.strokeStyle = '#252934';
  tractCtx.lineWidth = 28;
  tractCtx.lineCap = 'round';
  tractCtx.beginPath();
  tractCtx.moveTo(w * 0.15, h * 0.88);
  tractCtx.quadraticCurveTo(cx, cy * 0.82, w * 0.88, h * 0.34);
  tractCtx.stroke();

  tractCtx.strokeStyle = tract.active || tract.droneLatch ? 'rgba(45, 212, 191, 0.35)' : '#1a1d24';
  tractCtx.lineWidth = 14;
  tractCtx.beginPath();
  tractCtx.moveTo(w * 0.15, h * 0.88);
  tractCtx.quadraticCurveTo(cx, cy * 0.82, w * 0.88, h * 0.34);
  tractCtx.stroke();

  // Vowel formant anchor labels
  tractCtx.font = 'bold 14px ui-monospace, monospace';
  tractCtx.textAlign = 'center';
  tractCtx.textBaseline = 'middle';
  for (const v of tract.vowels) {
    const vx = v.x * w;
    const vy = v.y * h;
    const active = tract.currentVowel === v.label;
    tractCtx.fillStyle = active ? '#2dd4bf' : '#555b69';
    tractCtx.fillText(v.label.toUpperCase(), vx, vy);
  }

  // Active tongue/constriction handle
  tractCtx.beginPath();
  tractCtx.arc(cx, cy, tract.active || tract.droneLatch ? 13 : 9, 0, Math.PI * 2);
  tractCtx.fillStyle = tract.active || tract.droneLatch ? '#2dd4bf' : '#f59e0b';
  tractCtx.fill();
  tractCtx.strokeStyle = '#0d0e11';
  tractCtx.lineWidth = 2.5;
  tractCtx.stroke();
}

/* ==================== TAB 4: MIX / FX ==================== */
document.querySelectorAll('.v-fader').forEach((fader) => {
  fader.addEventListener('input', async (e) => {
    await ensureAudio();
    engine.setChannelLevel(e.target.dataset.ch, Number(e.target.value) / 100);
  });
});

// Shepard Tone Riser
document.getElementById('riserSlider').addEventListener('input', async (e) => {
  await ensureAudio();
  const v = Number(e.target.value);
  riser.setTension(v / 100);
  document.getElementById('riserVal').textContent = `${v}%`;
});

const binauralToggle = document.getElementById('binauralToggle');
binauralToggle.addEventListener('click', () => {
  riser.setBinaural(!riser.binaural);
  binauralToggle.classList.toggle('active', riser.binaural);
});

// Master Bitcrusher
const masterBits = document.getElementById('masterBits');
const masterRate = document.getElementById('masterRate');
const masterCrushMix = document.getElementById('masterCrushMix');

function updateMasterCrushLabels() {
  const b = Number(masterBits.value);
  const rf = Number(masterRate.value);
  const m = Number(masterCrushMix.value);
  const sr = ((engine.ctx?.sampleRate || 48000) / rf / 1000).toFixed(1);
  document.getElementById('masterBitsVal').textContent = b >= 15.95 ? '16-bit' : `${b}-bit`;
  document.getElementById('masterRateVal').textContent = `${sr} kHz`;
  document.getElementById('masterCrushMixVal').textContent = `${m}%`;
  const tag = document.getElementById('masterCrushTag');
  const active = m > 0 && (b < 15.95 || rf > 1);
  tag.textContent = active ? 'CRUSHING' : 'BYPASS';
  tag.style.color = active ? '#f59e0b' : '#8b909c';
}

function applyMasterCrush() {
  updateMasterCrushLabels();
  engine.setMasterCrush(Number(masterBits.value), Number(masterRate.value), Number(masterCrushMix.value) / 100);
}
masterBits.addEventListener('input', applyMasterCrush);
masterRate.addEventListener('input', applyMasterCrush);
masterCrushMix.addEventListener('input', applyMasterCrush);

// XY Glitch Pad
const glitchCanvas = document.getElementById('glitchCanvas');
const glitchCtx = glitchCanvas.getContext('2d');
const glitchReadout = document.getElementById('glitchReadout');
let glitchPtr = null;

function updateGlitchFromEv(ev, active) {
  const { x, y } = getCanvasNorm(glitchCanvas, ev);
  engine.setGlitch(active, x, y);
  const slice = x > 0.66 ? '1/32' : x > 0.33 ? '1/16' : '1/8';
  glitchReadout.textContent = active ? `STUTTER ${slice} · DROP ${Math.round(y * 100)}%` : 'HOLD TO GLITCH';
  drawGlitchPad(active, x, y);
}

glitchCanvas.addEventListener('pointerdown', async (ev) => {
  ev.preventDefault();
  await ensureAudio();
  glitchPtr = ev.pointerId;
  glitchCanvas.setPointerCapture(ev.pointerId);
  updateGlitchFromEv(ev, true);
});
glitchCanvas.addEventListener('pointermove', (ev) => {
  if (glitchPtr !== ev.pointerId) return;
  updateGlitchFromEv(ev, true);
});
const endGlitch = (ev) => {
  if (glitchPtr !== ev.pointerId) return;
  glitchPtr = null;
  engine.setGlitch(false, engine.glitchX, 0);
  glitchReadout.textContent = 'HOLD TO GLITCH';
  drawGlitchPad(false, engine.glitchX, 0);
};
glitchCanvas.addEventListener('pointerup', endGlitch);
glitchCanvas.addEventListener('pointercancel', endGlitch);

function drawGlitchPad(active, x = 0.5, y = 0) {
  const w = glitchCanvas.width;
  const h = glitchCanvas.height;
  glitchCtx.fillStyle = '#0d0e11';
  glitchCtx.fillRect(0, 0, w, h);

  // Stutter division guide lines
  glitchCtx.strokeStyle = '#252830';
  glitchCtx.lineWidth = 1;
  [1 / 3, 2 / 3].forEach((f) => {
    glitchCtx.beginPath();
    glitchCtx.moveTo(w * f, 0);
    glitchCtx.lineTo(w * f, h);
    glitchCtx.stroke();
  });

  glitchCtx.font = 'bold 11px ui-monospace, monospace';
  glitchCtx.fillStyle = '#626875';
  glitchCtx.textAlign = 'center';
  glitchCtx.fillText('1/8', w * (1 / 6), 18);
  glitchCtx.fillText('1/16', w * 0.5, 18);
  glitchCtx.fillText('1/32', w * (5 / 6), 18);
  glitchCtx.fillText('↓ TAPE STOP ↓', w * 0.5, h - 10);

  if (active) {
    const px = x * w;
    const py = y * h;
    glitchCtx.strokeStyle = '#ef4444';
    glitchCtx.lineWidth = 1.5;
    glitchCtx.beginPath();
    glitchCtx.moveTo(px, 0);
    glitchCtx.lineTo(px, h);
    glitchCtx.moveTo(0, py);
    glitchCtx.lineTo(w, py);
    glitchCtx.stroke();

    glitchCtx.beginPath();
    glitchCtx.arc(px, py, 12, 0, Math.PI * 2);
    glitchCtx.fillStyle = '#ef4444';
    glitchCtx.fill();
  }
}

// WAV Recorder & Exporter
const wavDepthBtn = document.getElementById('wavDepthBtn');
const wavRecBtn = document.getElementById('wavRecBtn');
const wavTimer = document.getElementById('wavTimer');
const wavStatus = document.getElementById('wavStatus');

wavDepthBtn.addEventListener('click', () => {
  wavBitDepth = wavBitDepth === 24 ? 32 : wavBitDepth === 32 ? 16 : 24;
  wavDepthBtn.textContent = wavBitDepth === 32 ? '32-BIT FLOAT' : `${wavBitDepth}-BIT PCM`;
});

recorder.onDuration = (sec) => {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  wavTimer.textContent = `${m}:${s}`;
};

wavRecBtn.addEventListener('click', async () => {
  await ensureAudio();
  if (!recorder.recording) {
    recorder.start();
    wavRecBtn.classList.add('recording');
    wavRecBtn.textContent = '■ STOP & SAVE WAV';
    wavStatus.textContent = `Recording uncompressed ${wavBitDepth}-bit WAV...`;
    wavStatus.style.color = '#ef4444';
  } else {
    const res = recorder.stopAndBuildWav(wavBitDepth);
    wavRecBtn.classList.remove('recording');
    wavRecBtn.textContent = '● RECORD WAV';
    if (res) {
      recorder.exportWav(res);
      wavStatus.textContent = `Exported ${res.filename} (${res.durationSec.toFixed(1)}s @ ${res.sampleRate}Hz)`;
      wavStatus.style.color = '#2dd4bf';
    }
  }
});

/* ==================== VISUAL LOOP ==================== */
const scopeCanvas = document.getElementById('scopeCanvas');
const scopeCtx = scopeCanvas.getContext('2d');
let scopeBuf = null;

function startVisualLoop() {
  if (!engine.analyser) return;
  scopeBuf = new Float32Array(engine.analyser.fftSize);

  const frame = () => {
    // Mini oscilloscope on Mix/FX
    engine.analyser.getFloatTimeDomainData(scopeBuf);
    const sw = scopeCanvas.width;
    const sh = scopeCanvas.height;
    scopeCtx.fillStyle = '#0d0e11';
    scopeCtx.fillRect(0, 0, sw, sh);
    scopeCtx.strokeStyle = '#2dd4bf';
    scopeCtx.lineWidth = 1.5;
    scopeCtx.beginPath();
    const step = Math.floor(scopeBuf.length / sw);
    for (let x = 0; x < sw; x++) {
      const y = (0.5 - scopeBuf[x * step] * 0.45) * sh;
      if (x === 0) scopeCtx.moveTo(x, y);
      else scopeCtx.lineTo(x, y);
    }
    scopeCtx.stroke();

    // Mic live pitch & level readout
    document.getElementById('detNote').textContent = mic.detectedNote;
    document.getElementById('snapNote').textContent = mic.targetNote;
    const pct = Math.min(100, mic.inputLevel * 650);
    document.getElementById('micLevelBar').style.width = `${pct}%`;

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// Initial render
renderDrumGrid();
renderGuitarBoard();
drawTractCanvas();
drawGlitchPad(false);
