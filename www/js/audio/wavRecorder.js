/**
 * Uncompressed Linear PCM WAV Recorder / Exporter.
 * Captures raw stereo 32-bit float samples from the master bus and writes a
 * clean RIFF WAVE file (16-bit PCM default or 32-bit IEEE float selectable).
 * No lossy codecs used anywhere.
 */
export class WavRecorder {
  constructor(engine) {
    this.engine = engine;
    this.recording = false;
    this.leftChunks = [];
    this.rightChunks = [];
    this.totalSamples = 0;
    this.processor = null;
    this.onDuration = null;
    this.timer = null;
    this.startTime = 0;
  }

  start() {
    if (!this.engine.initialized || this.recording) return;
    const ctx = this.engine.ctx;
    this.leftChunks = [];
    this.rightChunks = [];
    this.totalSamples = 0;
    this.recording = true;
    this.startTime = performance.now();

    this.processor = ctx.createScriptProcessor(4096, 2, 2);
    this.processor.onaudioprocess = (ev) => {
      if (!this.recording) return;
      const inL = ev.inputBuffer.getChannelData(0);
      const inR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : inL;
      this.leftChunks.push(new Float32Array(inL));
      this.rightChunks.push(new Float32Array(inR));
      this.totalSamples += inL.length;
      // Keep outputs silent so we don't double the monitor signal
      ev.outputBuffer.getChannelData(0).fill(0);
      ev.outputBuffer.getChannelData(1).fill(0);
    };

    this.engine.recordTap.connect(this.processor);
    this.processor.connect(ctx.destination);

    this.timer = setInterval(() => {
      if (this.onDuration && this.recording) {
        this.onDuration((performance.now() - this.startTime) / 1000);
      }
    }, 100);
  }

  stopAndBuildWav(bitDepth = 24) {
    if (!this.recording) return null;
    this.recording = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.processor) {
      try {
        this.engine.recordTap.disconnect(this.processor);
        this.processor.disconnect();
      } catch (_) {}
      this.processor = null;
    }

    const sampleRate = this.engine.ctx.sampleRate;
    const wavBuffer = this.encodeWav(this.leftChunks, this.rightChunks, this.totalSamples, sampleRate, bitDepth);
    const filename = `FormantLoop_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.wav`;
    return { buffer: wavBuffer, filename, durationSec: this.totalSamples / sampleRate, sampleRate };
  }

  encodeWav(leftChunks, rightChunks, totalSamples, sampleRate, bitDepth = 24) {
    const numChannels = 2;
    const bytesPerSample = bitDepth === 32 ? 4 : bitDepth === 24 ? 3 : 2;
    const audioFormat = bitDepth === 32 ? 3 : 1; // 3 = IEEE float, 1 = PCM
    const blockAlign = numChannels * bytesPerSample;
    const byteRate = sampleRate * blockAlign;
    const dataSize = totalSamples * blockAlign;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, audioFormat, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitDepth, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let c = 0; c < leftChunks.length; c++) {
      const L = leftChunks[c];
      const R = rightChunks[c];
      for (let i = 0; i < L.length; i++) {
        const sL = Math.max(-1, Math.min(1, L[i]));
        const sR = Math.max(-1, Math.min(1, R[i]));
        if (bitDepth === 32) {
          view.setFloat32(offset, sL, true);
          view.setFloat32(offset + 4, sR, true);
          offset += 8;
        } else if (bitDepth === 24) {
          const iL = Math.round(sL < 0 ? sL * 0x800000 : sL * 0x7fffff);
          const iR = Math.round(sR < 0 ? sR * 0x800000 : sR * 0x7fffff);
          view.setUint8(offset, iL & 0xff);
          view.setUint8(offset + 1, (iL >> 8) & 0xff);
          view.setUint8(offset + 2, (iL >> 16) & 0xff);
          view.setUint8(offset + 3, iR & 0xff);
          view.setUint8(offset + 4, (iR >> 8) & 0xff);
          view.setUint8(offset + 5, (iR >> 16) & 0xff);
          offset += 6;
        } else {
          view.setInt16(offset, Math.round(sL < 0 ? sL * 0x8000 : sL * 0x7fff), true);
          view.setInt16(offset + 2, Math.round(sR < 0 ? sR * 0x8000 : sR * 0x7fff), true);
          offset += 4;
        }
      }
    }
    return buffer;
  }

  /**
   * Saves the WAV buffer using AndroidBridge (MediaStore Downloads) when running
   * inside the Android APK, or falls back to a browser blob download.
   */
  exportWav(result) {
    if (!result) return false;
    const { buffer, filename } = result;

    if (window.AndroidBridge && typeof window.AndroidBridge.saveWavBase64 === 'function') {
      const bytes = new Uint8Array(buffer);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      const b64 = btoa(binary);
      window.AndroidBridge.saveWavBase64(filename, b64);
      return true;
    }

    const blob = new Blob([buffer], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return true;
  }
}
