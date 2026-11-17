/**
 * AudioFX — audio backdrop for the dispatch center.
 * Everything is synthesized via WebAudio, no external files.
 * Sound is enabled only after the first user gesture (browser policy).
 */

import CONFIG from '../config.js';

export class AudioFX {
  constructor() {
    this.ctx = null;
    this.enabled = CONFIG.ui.audio;
    this.master = null;
    this.ambient = null;
  }

  unlock() {
    if (this.ctx || !this.enabled) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.18;
    this.master.connect(this.ctx.destination);
  }

  setEnabled(on) {
    this.enabled = on;
    if (this.master) this.master.gain.value = on ? 0.18 : 0;
    if (!on) this.stopAmbient();
    else if (this.ctx) this.startAmbient();
  }

  /** Short tone. */
  beep({ freq = 880, dur = 0.06, type = 'square', gain = 0.5, slide = 0 } = {}) {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  click() {
    this.beep({ freq: 1750, dur: 0.028, type: 'square', gain: 0.28 });
  }
  select() {
    this.beep({ freq: 640, dur: 0.07, slide: 520, type: 'sawtooth', gain: 0.32 });
  }
  lock() {
    this.beep({ freq: 420, dur: 0.09, slide: 700, type: 'square', gain: 0.36 });
    setTimeout(() => this.beep({ freq: 1180, dur: 0.07, type: 'square', gain: 0.26 }), 90);
  }
  alert() {
    this.beep({ freq: 300, dur: 0.16, slide: -120, type: 'sawtooth', gain: 0.4 });
    setTimeout(() => this.beep({ freq: 300, dur: 0.16, slide: -120, type: 'sawtooth', gain: 0.4 }), 190);
  }
  ok() {
    this.beep({ freq: 760, dur: 0.05, gain: 0.22 });
    setTimeout(() => this.beep({ freq: 1140, dur: 0.08, gain: 0.22 }), 55);
  }
  boot() {
    [220, 330, 440, 660].forEach((f, i) =>
      setTimeout(() => this.beep({ freq: f, dur: 0.12, type: 'triangle', gain: 0.2 }), i * 110),
    );
  }

  /** Quiet "server room" background noise. */
  startAmbient() {
    if (!this.ctx || this.ambient || !this.enabled) return;
    const buffer = this.ctx.createBuffer(1, this.ctx.sampleRate * 2, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02; // brownish noise
      data[i] = last * 3.2;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    const g = this.ctx.createGain();
    g.gain.value = 0.1;
    src.connect(filter).connect(g).connect(this.master);
    src.start();
    this.ambient = { src, g };
  }

  stopAmbient() {
    if (!this.ambient) return;
    try {
      this.ambient.src.stop();
    } catch {
      /* may have already ended */
    }
    this.ambient = null;
  }
}

export const audio = new AudioFX();
export default audio;
