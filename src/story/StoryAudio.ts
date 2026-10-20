import type Phaser from 'phaser';

const STORAGE_KEY = 'racer-muted'; // the same switch as GameAudio (M)
const MASTER = 0.5;

/**
 * Story one-shots, synthesised on Phaser's AudioContext like GameAudio (no sound files): the ear-ringing of the opening and the
 * phone ring. Runs on its own while GameAudio (engine and road) is switched off. M mutes.
 */
export class StoryAudio {
  private readonly ctx?: AudioContext;
  private readonly master?: GainNode;
  private muted = false;
  private ringTimer?: number;
  private buzzNodes: { gain: GainNode; oscs: OscillatorNode[] } | undefined;

  constructor(scene: Phaser.Scene) {
    const manager = scene.sound as Phaser.Sound.BaseSoundManager & { context?: AudioContext };
    if (!manager.context) return;
    this.ctx = manager.context;
    try {
      this.muted = localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      // Storage can be blocked; sound is simply on.
    }
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : MASTER;
    this.master.connect(this.ctx.destination);
  }

  toggleMute() {
    this.muted = !this.muted;
    try {
      localStorage.setItem(STORAGE_KEY, this.muted ? '1' : '0');
    } catch {
      // Not remembered, still works.
    }
    if (this.master) this.master.gain.value = this.muted ? 0 : MASTER;
  }

  /** A high, thin ringing in both ears that starts at once and fades away over `seconds` (tinnitus). */
  buzz(seconds: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    this.stopBuzz();
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.1, now + 0.4);
    gain.gain.setValueAtTime(0.1, now + seconds * 0.35);
    gain.gain.linearRampToValueAtTime(0, now + seconds);
    gain.connect(this.master);
    // Two close frequencies beat against each other, which is what makes it sound like it wobbles.
    const oscs = [3650, 3710].map((f) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f;
      o.connect(gain);
      o.start(now);
      o.stop(now + seconds + 0.1);
      return o;
    });
    this.buzzNodes = { gain, oscs };
  }

  stopBuzz() {
    const b = this.buzzNodes;
    if (!b || !this.ctx) return;
    b.gain.gain.cancelScheduledValues(this.ctx.currentTime);
    b.gain.gain.setValueAtTime(b.gain.gain.value, this.ctx.currentTime);
    b.gain.gain.linearRampToValueAtTime(0, this.ctx.currentTime + 0.2);
    this.buzzNodes = undefined;
  }

  /** A phone ringing: two short double-beeps, then a pause, until `stopRing`. */
  ring() {
    this.stopRing();
    const burst = () => {
      for (const t of [0, 0.18, 0.7, 0.88]) this.beep(t < 0.5 ? 880 : 988, 0.1, t);
    };
    burst();
    this.ringTimer = window.setInterval(burst, 1900);
  }

  stopRing() {
    if (this.ringTimer !== undefined) window.clearInterval(this.ringTimer);
    this.ringTimer = undefined;
  }

  /** A dog barking: a short gruff sweep down, twice if you ask for it. */
  bark(times = 1) {
    for (let i = 0; i < times; i++) this.woof(i * 0.32);
  }

  private woof(delay: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(560, t0);
    osc.frequency.exponentialRampToValueAtTime(260, t0 + 0.16);
    filter.type = 'bandpass';
    filter.frequency.value = 900;
    filter.Q.value = 1.2;
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(0.16, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.2);
    osc.connect(filter).connect(gain).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + 0.22);
  }

  /** The two chirps of a car key fob locking or unlocking. */
  keyBeep() {
    this.beep(2100, 0.07, 0);
    this.beep(2100, 0.07, 0.14);
  }

  /** A delivery ticked off the list: a short two-note rise. */
  delivered() {
    this.beep(880, 0.08, 0);
    this.beep(1320, 0.12, 0.09);
  }

  /** The click and low blip of the other end hanging up. */
  hangUp() {
    this.beep(420, 0.12, 0);
  }

  private beep(freq: number, seconds: number, delay = 0) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(0.07, t0 + 0.01);
    gain.gain.setValueAtTime(0.07, t0 + seconds - 0.02);
    gain.gain.linearRampToValueAtTime(0, t0 + seconds);
    osc.connect(gain).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + seconds + 0.02);
  }

  destroy() {
    this.stopRing();
    this.stopBuzz();
  }
}
