/**
 * Musical scales, note helpers, and Midwest emo open tunings for FormantLoop.
 * Default tuning: FACGCE (F Major 9 / open F) and DAEAC#E (D Major / open D),
 * plus standard F Major and D Major scales.
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const TUNINGS = {
  FACGCE: {
    id: 'FACGCE',
    label: 'FACGCE',
    subtitle: 'Midwest Emo · F Maj9',
    rootPc: 5, // F
    scaleIntervals: [0, 2, 4, 5, 7, 9, 11], // F Major: F G A Bb C D E
    scaleName: 'F Major',
    // Low to high string MIDI numbers: F2 A2 C3 G3 C4 E4
    strings: [
      { name: 'F2', midi: 41 },
      { name: 'A2', midi: 45 },
      { name: 'C3', midi: 48 },
      { name: 'G3', midi: 55 },
      { name: 'C4', midi: 60 },
      { name: 'E4', midi: 64 },
    ],
  },
  DAEACsE: {
    id: 'DAEACsE',
    label: 'DAEAC#E',
    subtitle: 'Midwest Emo · D Maj9',
    rootPc: 2, // D
    scaleIntervals: [0, 2, 4, 5, 7, 9, 11], // D Major: D E F# G A B C#
    scaleName: 'D Major',
    // Low to high string MIDI numbers: D2 A2 E3 A3 C#4 E4
    strings: [
      { name: 'D2', midi: 38 },
      { name: 'A2', midi: 45 },
      { name: 'E3', midi: 52 },
      { name: 'A3', midi: 57 },
      { name: 'C#4', midi: 61 },
      { name: 'E4', midi: 64 },
    ],
  },
  F_MAJOR: {
    id: 'F_MAJOR',
    label: 'F Major',
    subtitle: 'Standard · F Ionian',
    rootPc: 5,
    scaleIntervals: [0, 2, 4, 5, 7, 9, 11],
    scaleName: 'F Major',
    // Standard tuning starting on low F-friendly drop or standard EADGBE
    strings: [
      { name: 'E2', midi: 40 },
      { name: 'A2', midi: 45 },
      { name: 'D3', midi: 50 },
      { name: 'G3', midi: 55 },
      { name: 'B3', midi: 59 },
      { name: 'E4', midi: 64 },
    ],
  },
  D_MAJOR: {
    id: 'D_MAJOR',
    label: 'D Major',
    subtitle: 'Standard · D Ionian',
    rootPc: 2,
    scaleIntervals: [0, 2, 4, 5, 7, 9, 11],
    scaleName: 'D Major',
    strings: [
      { name: 'E2', midi: 40 },
      { name: 'A2', midi: 45 },
      { name: 'D3', midi: 50 },
      { name: 'G3', midi: 55 },
      { name: 'B3', midi: 59 },
      { name: 'E4', midi: 64 },
    ],
  },
};

export const TUNING_ORDER = ['FACGCE', 'DAEACsE', 'F_MAJOR', 'D_MAJOR'];

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function freqToMidi(freq) {
  if (!freq || freq <= 0) return 60;
  return 69 + 12 * Math.log2(freq / 440);
}

export function midiToName(midi) {
  const m = Math.round(midi);
  const note = NOTE_NAMES[((m % 12) + 12) % 12];
  const octave = Math.floor(m / 12) - 1;
  return `${note}${octave}`;
}

/**
 * Quantizes a MIDI note (possibly fractional) to the nearest scale degree
 * of the active tuning's key/scale.
 */
export function snapMidiToScale(midi, tuning) {
  const { rootPc, scaleIntervals } = tuning;
  const baseOct = Math.floor((midi - rootPc) / 12);
  let bestMidi = Math.round(midi);
  let bestDist = Infinity;

  for (let oct = baseOct - 1; oct <= baseOct + 1; oct++) {
    for (let i = 0; i < scaleIntervals.length; i++) {
      const candidate = rootPc + oct * 12 + scaleIntervals[i];
      const dist = Math.abs(candidate - midi);
      if (dist < bestDist) {
        bestDist = dist;
        bestMidi = candidate;
      }
    }
  }
  return bestMidi;
}

export function snapFreqToScale(freq, tuning) {
  return midiToFreq(snapMidiToScale(freqToMidi(freq), tuning));
}

/**
 * Builds a scale-degree shifted frequency (e.g., +2 = diatonic 3rd, +4 = diatonic 5th).
 */
export function transposeDiatonic(midi, degreeOffset, tuning) {
  const { rootPc, scaleIntervals } = tuning;
  const snapped = snapMidiToScale(midi, tuning);
  const rel = snapped - rootPc;
  const oct = Math.floor(rel / 12);
  const pc = ((rel % 12) + 12) % 12;
  let idx = scaleIntervals.indexOf(pc);
  if (idx === -1) idx = 0;
  const total = oct * scaleIntervals.length + idx + degreeOffset;
  const newOct = Math.floor(total / scaleIntervals.length);
  const newIdx = ((total % scaleIntervals.length) + scaleIntervals.length) % scaleIntervals.length;
  return rootPc + newOct * 12 + scaleIntervals[newIdx];
}
