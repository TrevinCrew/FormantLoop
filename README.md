# FormantLoop

Pocket Android music jam studio built with **uncompressed 32-bit float linear PCM Web Audio API** wrapped in a minimal native Kotlin Android WebView shell (`WebViewAssetLoader` HTTPS origin so `AudioWorklet`, ES modules, and `getUserMedia` run offline at low latency).

## Download APK

Grab the compiled Android APK directly from this repository:
- [`builds/FormantLoop-debug.apk`](builds/FormantLoop-debug.apk)

## Audio Pipeline Integrity

- Internal Web Audio processing runs at **native sample rate (48 kHz target), 32-bit float linear PCM**.
- **No lossy codecs, no Opus/MP3 downsampling, and no forced dynamic range compression**. Only a gentle `-0.8 dBFS` peak safety ceiling guards against digital clipping on live speakers/headphones.
- **Bitcrushing & sample-rate reduction** are true-bypassed by default and only applied where you intentionally turn them on (per drum track or master bus).
- **One-tap WAV export** records raw stereo linear PCM (`24-bit PCM`, `32-bit IEEE Float`, or `16-bit PCM`) and saves straight to `Downloads/FormantLoop/` on Android via `MediaStore`.

## Features (4 Bottom Tabs)

1. **Drums (`16-Step Bitcrushed Beatmaker`)**
   - 4 pure Web Audio synthesized voices (Kick, Snare, Closed Hat, Open Hat/Perc) — zero external sample packs.
   - Touch-friendly 16-step grid, BPM control, swing slider, weighted musical randomizer, and hold-to-roll fill button (`1/16` / `1/32`).
   - Per-track bitcrusher (`16-bit` down to `2-bit`) and sample-rate reducer (`48 kHz` down to `2 kHz`).
   - Optional kick sidechain ducking pulse for the vocal tract and Shepard tone riser.

2. **Guitar / Loop (`Midwest Emo Karplus-Strong & 4-Bar Looper`)**
   - 6 touch strings tuned to the active tuning (`FACGCE`, `DAEAC#E`, `F Major`, `D Major`) using raw float32 Karplus-Strong plucked-string synthesis.
   - Fret zones (`0, 2, 4, 5, 7, 9, 12`), strum up/down controls, and pluck brightness.
   - 4-bar clock-synced loop recorder with a 1-bar metronome count-in.

3. **Vox / Tract (`Live Mic Engine + 2D Vocal Tract`)**
   - Low-latency `getUserMedia` capture with toggleable Echo Cancellation (off by default) and adjustable RMS noise gate.
   - Real-time autocorrelation pitch detector locked to the active scale with a Retune Speed slider (natural → hard robotic snap).
   - Parallel choral harmonizer (root, diatonic 3rd, 5th, octave) + formant shift (deep baritone → airy choir).
   - 16-band bandpass **Vocoder** mode modulated by your voice over the guitar/vocal-tract carrier bus.
   - Compact 2D touch vocal tract canvas modeling real-time vowel formants (`u, o, a, e, i`) on a glottal sawtooth/triangle carrier (solo talkbox or harmonizer pad + latch drone).

4. **Mix / FX (`Faders, Shepard Riser, Glitch Pad, WAV Export`)**
   - Vertical channel faders for Drums, Guitar, Mic/Vox, Vocal Tract, and Riser.
   - **Shepard Tone / Binaural Riser**: 6 octave-spaced oscillators sweeping infinitely upward with optional stereo binaural detune for headphones.
   - **Master XY Glitch Pad**: X-axis triggers BPM-synced live buffer stutter (`1/8`, `1/16`, `1/32`), Y-axis triggers tape-stop pitch drop.
   - **Master Bitcrusher** and one-tap **Uncompressed WAV Recorder/Exporter**.

## Build From Source

Requires JDK 17+, Android SDK 35, and Gradle 8.8+:

```bash
cd android
gradle assembleDebug
cp app/build/outputs/apk/debug/app-debug.apk ../builds/FormantLoop-debug.apk
```

The Gradle `syncWwwAssets` task automatically copies `www/` into `android/app/src/main/assets/www/` before compiling.

## Architecture

```
www/
  index.html              # 4-tab mobile portrait shell
  css/style.css           # Tactile hardware dark UI
  js/
    scales.js             # FACGCE, DAEAC#E, F Major, D Major + snapping helpers
    worklets/
      bitcrusher.js       # AudioWorkletProcessor (true bypass by default)
      glitch.js           # AudioWorkletProcessor (ring-buffer stutter + tape-stop)
    audio/
      engine.js           # Master AudioContext, lookahead BPM clock, mixer, sidechain
      drums.js            # Synthesized 16-step drum machine + per-track crush + roll
      guitar.js           # 6-string Karplus-Strong synth + 4-bar clock-synced looper
      mic.js              # getUserMedia + gate + autocorrelation autotune + harmonizer + 16-band vocoder
      vocalTract.js       # 2D formant synthesizer (solo / chord pad)
      riser.js            # 6-oscillator Shepard tone + binaural detune
      wavRecorder.js      # Uncompressed RIFF WAV exporter (AndroidBridge + browser fallback)
    ui/app.js             # UI wiring & canvas visualizers
android/                  # Minimal Kotlin WebViewAssetLoader wrapper
builds/FormantLoop-debug.apk
```
