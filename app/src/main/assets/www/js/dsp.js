export const ISO_BANDS = [25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000];

export const EQ_PRESETS = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  bass: [7, 6.5, 6, 4.5, 3, 1.5, 0, -0.5, 0, 0.5, 1, 1.5, 1.5, 1, 1],
  vocal: [-2, -2, -1.5, 0, 1, 2, 3.5, 4.5, 4, 3, 2, 1, 0, -1, -1.5],
  rock: [5, 4.5, 3.5, 2, 0.5, -1, -1.5, 0, 1.5, 3, 4, 4.5, 5, 4, 3.5],
  electronic: [6, 5.5, 4, 2, 0, -1.5, -1, 0.5, 2, 3, 4, 4.5, 5, 5.5, 5],
  clarity: [-3, -1, 1, 2.5, 0.5, -1.5, -1, 0.5, 2, 3.5, 4, 3.5, 4.5, 5, 5.5],
};

export class WaveDspEngine {
  constructor(audioEl) {
    this.audioEl = audioEl;
    this.ctx = null;
    this.source = null;
    this.filters = [];
    this.panner = null;
    this.masterGain = null;
    this.analyser = null;
    this.delay = null;
    this.delayGain = null;
    this.spatialMode = "off"; // off | 8d | 3d
    this.remixMode = "normal"; // normal | slowed | nightcore
    this.spatialTimer = null;
    this.phase = 0;
    this.gains = [...EQ_PRESETS.flat];
    this.preset = "flat";
    this.balance = 0;
    this.ready = false;
  }

  ensureInit() {
    if (this.ready) {
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
      this.source = this.ctx.createMediaElementSource(this.audioEl);

      // 15-band ISO equalizer
      this.filters = ISO_BANDS.map((freq, idx) => {
        const f = this.ctx.createBiquadFilter();
        f.type = idx === 0 ? "lowshelf" : idx === ISO_BANDS.length - 1 ? "highshelf" : "peaking";
        f.frequency.value = freq;
        f.Q.value = 1.4;
        f.gain.value = this.gains[idx] || 0;
        return f;
      });

      this.panner = this.ctx.createStereoPanner();
      this.panner.pan.value = this.balance;

      this.delay = this.ctx.createDelay(1.0);
      this.delay.delayTime.value = 0.22;
      this.delayGain = this.ctx.createGain();
      this.delayGain.gain.value = 0;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 1.0;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 64;

      let prev = this.source;
      for (const f of this.filters) {
        prev.connect(f);
        prev = f;
      }
      prev.connect(this.panner);
      this.panner.connect(this.masterGain);
      // Soft reverb/echo path for Slowed+Reverb & 3D
      this.panner.connect(this.delay);
      this.delay.connect(this.delayGain);
      this.delayGain.connect(this.masterGain);

      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
      this.ready = true;
    } catch (_) {
      this.ready = false;
    }
  }

  setBand(index, db) {
    this.gains[index] = Number(db);
    if (this.filters[index]) this.filters[index].gain.value = this.gains[index];
  }

  applyPreset(name) {
    const vals = EQ_PRESETS[name] || EQ_PRESETS.flat;
    this.preset = name;
    vals.forEach((v, i) => this.setBand(i, v));
  }

  setBalance(val) {
    this.balance = Math.max(-1, Math.min(1, Number(val)));
    if (this.panner && this.spatialMode === "off") this.panner.pan.value = this.balance;
  }

  setSpatial(mode) {
    this.spatialMode = mode;
    if (this.spatialTimer) { clearInterval(this.spatialTimer); this.spatialTimer = null; }
    if (this.delayGain) this.delayGain.gain.value = mode === "3d" ? 0.14 : this.remixMode === "slowed" ? 0.22 : 0;
    if (mode === "off") {
      if (this.panner) this.panner.pan.value = this.balance;
      return;
    }
    const step = mode === "3d" ? 0.08 : 0.05;
    this.spatialTimer = setInterval(() => {
      if (!this.panner) return;
      this.phase += step;
      this.panner.pan.value = Math.sin(this.phase) * 0.92;
      if (mode === "3d" && this.filters[12]) {
        this.filters[12].gain.value = (this.gains[12] || 0) + Math.cos(this.phase * 0.7) * 2.5;
      }
    }, 60);
  }

  setRemix(mode) {
    this.remixMode = mode;
    if (mode === "slowed") {
      this.audioEl.playbackRate = 0.85;
      if (this.delayGain) this.delayGain.gain.value = 0.22;
    } else if (mode === "nightcore") {
      this.audioEl.playbackRate = 1.25;
      if (this.delayGain) this.delayGain.gain.value = 0.06;
    } else {
      this.audioEl.playbackRate = 1.0;
      if (this.delayGain) this.delayGain.gain.value = this.spatialMode === "3d" ? 0.14 : 0;
    }
  }

  fadeTo(value, ms = 1200) {
    if (!this.masterGain || !this.ctx) {
      this.audioEl.volume = Math.max(0, Math.min(1, value));
      return;
    }
    const now = this.ctx.currentTime;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.linearRampToValueAtTime(Math.max(0.001, value), now + ms / 1000);
  }

  drawVisualizer(canvas) {
    if (!canvas || !this.analyser) return;
    const ctx = canvas.getContext("2d");
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(data);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const barW = canvas.width / data.length;
    for (let i = 0; i < data.length; i++) {
      const h = (data[i] / 255) * canvas.height;
      ctx.fillStyle = i % 2 === 0 ? "#8b5cf6" : "#06b6d4";
      ctx.fillRect(i * barW + 1, canvas.height - h, Math.max(2, barW - 3), h);
    }
  }

  signalPathReport() {
    return {
      sampleRate: this.ctx ? `${this.ctx.sampleRate} Hz` : "Default",
      state: this.ctx ? this.ctx.state : "HTMLAudio",
      eqPreset: this.preset,
      spatial: this.spatialMode,
      remix: this.remixMode,
      speed: `${this.audioEl.playbackRate.toFixed(2)}x`,
      bandsActive: this.gains.filter((g) => Math.abs(g) > 0.1).length,
    };
  }
}
