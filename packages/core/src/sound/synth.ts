/** Built-in sounds (proposal §5.6): synthesized with Web Audio, no samples. */

export class Synth {
  ctx: AudioContext;
  private master: GainNode;
  private noise: AudioBuffer;
  private active = new Set<AudioScheduledSourceNode>();

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.5;
    const comp = this.ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(this.ctx.destination);
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  resume() {
    return this.ctx.resume();
  }

  stopAll() {
    for (const s of this.active) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    this.active.clear();
  }

  private track<T extends AudioScheduledSourceNode>(s: T): T {
    this.active.add(s);
    s.onended = () => this.active.delete(s);
    return s;
  }

  /** Melodic voice: two detuned oscillators through a low-pass filter. */
  note(pitch: number, vel: number, when: number, dur: number, low = false) {
    const c = this.ctx;
    const f = 440 * Math.pow(2, (pitch - 69) / 12);
    const g = c.createGain();
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(12000, f * (low ? 6 : 8));
    lp.Q.value = 0.7;
    const peak = (vel / 127) * (low ? 0.35 : 0.22);
    const end = when + Math.max(0.05, dur);
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(peak, when + 0.008);
    g.gain.setTargetAtTime(peak * 0.7, when + 0.01, 0.15);
    g.gain.setValueAtTime(peak * 0.7, end);
    g.gain.linearRampToValueAtTime(0, end + 0.08);
    lp.connect(g).connect(this.master);
    for (const [type, detune] of [
      [low ? 'sawtooth' : 'triangle', 0],
      ['sawtooth', 7],
    ] as const) {
      const o = this.track(c.createOscillator());
      o.type = type;
      o.frequency.value = f;
      o.detune.value = detune;
      const og = c.createGain();
      og.gain.value = detune ? 0.25 : 1;
      o.connect(og).connect(lp);
      o.start(when);
      o.stop(end + 0.1);
    }
  }

  /** Drum voice by GM note number. */
  drum(pitch: number, vel: number, when: number) {
    const v = vel / 127;
    if (pitch === 35 || pitch === 36) return this.kick(when, v);
    if (pitch === 38 || pitch === 40) return this.snare(when, v);
    if (pitch === 37) return this.noiseHit(when, v * 0.6, 'bandpass', 3000, 0.04);
    if (pitch === 39) {
      for (const d of [0, 0.012, 0.024]) this.noiseHit(when + d, v * 0.6, 'bandpass', 1500, 0.06);
      return;
    }
    if (pitch === 42 || pitch === 44) return this.noiseHit(when, v * 0.45, 'highpass', 8000, 0.05);
    if (pitch === 46) return this.noiseHit(when, v * 0.45, 'highpass', 7000, 0.3);
    if (pitch === 49 || pitch === 57) return this.noiseHit(when, v * 0.5, 'highpass', 5000, 1.2);
    if (pitch === 51 || pitch === 59) return this.noiseHit(when, v * 0.35, 'bandpass', 6000, 0.6);
    if ([41, 43, 45, 47, 48, 50].includes(pitch)) return this.tom(when, v, 70 + (pitch - 41) * 12);
    return this.noiseHit(when, v * 0.4, 'bandpass', 2000, 0.1);
  }

  private kick(when: number, v: number) {
    const c = this.ctx;
    const o = this.track(c.createOscillator());
    const g = c.createGain();
    o.frequency.setValueAtTime(150, when);
    o.frequency.exponentialRampToValueAtTime(45, when + 0.12);
    g.gain.setValueAtTime(v, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.35);
    o.connect(g).connect(this.master);
    o.start(when);
    o.stop(when + 0.4);
  }

  private tom(when: number, v: number, f: number) {
    const c = this.ctx;
    const o = this.track(c.createOscillator());
    const g = c.createGain();
    o.frequency.setValueAtTime(f * 1.6, when);
    o.frequency.exponentialRampToValueAtTime(f, when + 0.1);
    g.gain.setValueAtTime(v * 0.7, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.4);
    o.connect(g).connect(this.master);
    o.start(when);
    o.stop(when + 0.45);
  }

  private snare(when: number, v: number) {
    this.noiseHit(when, v * 0.5, 'highpass', 1500, 0.18);
    const c = this.ctx;
    const o = this.track(c.createOscillator());
    const g = c.createGain();
    o.frequency.setValueAtTime(220, when);
    o.frequency.exponentialRampToValueAtTime(160, when + 0.08);
    g.gain.setValueAtTime(v * 0.4, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.12);
    o.connect(g).connect(this.master);
    o.start(when);
    o.stop(when + 0.15);
  }

  private noiseHit(when: number, v: number, type: BiquadFilterType, freq: number, decay: number) {
    const c = this.ctx;
    const s = this.track(c.createBufferSource());
    s.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = c.createGain();
    g.gain.setValueAtTime(v, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + decay);
    s.connect(f).connect(g).connect(this.master);
    s.start(when, Math.random() * 0.5);
    s.stop(when + decay + 0.05);
  }

  click(when: number, accent: boolean) {
    const c = this.ctx;
    const o = this.track(c.createOscillator());
    const g = c.createGain();
    o.frequency.value = accent ? 1800 : 1200;
    g.gain.setValueAtTime(0.4, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
    o.connect(g).connect(this.master);
    o.start(when);
    o.stop(when + 0.06);
  }
}
