import Phaser from 'phaser';
import type { Car } from './Car';
import type { DriveInput } from './input';

/** Engine voice by vehicle id: pitch range (Hz) from idle to top speed, tone, and loudness. Vehicles not listed have no engine. */
const ENGINES: Record<string, { low: number; high: number; wave: OscillatorType; sub: OscillatorType; cutoff: number; gain: number }> = {
  car: { low: 52, high: 165, wave: 'sawtooth', sub: 'square', cutoff: 500, gain: 0.05 },
  ev: { low: 220, high: 760, wave: 'sine', sub: 'triangle', cutoff: 2400, gain: 0.03 },
  bus: { low: 36, high: 105, wave: 'sawtooth', sub: 'square', cutoff: 320, gain: 0.07 },
  epa: { low: 70, high: 210, wave: 'sawtooth', sub: 'square', cutoff: 560, gain: 0.045 },
  scooter: { low: 140, high: 420, wave: 'sawtooth', sub: 'triangle', cutoff: 1300, gain: 0.03 },
  boat: { low: 34, high: 80, wave: 'sawtooth', sub: 'square', cutoff: 260, gain: 0.05 },
};

/** Road noise by surface label: filter type and frequency, and how loud it gets at speed. */
const ROAD: Record<string, { type: BiquadFilterType; freq: number; level: number }> = {
  ASPHALT: { type: 'lowpass', freq: 650, level: 0.05 },
  COBBLESTONE: { type: 'lowpass', freq: 380, level: 0.13 },
  'TRAM RAILS': { type: 'lowpass', freq: 300, level: 0.12 },
  GRAVEL: { type: 'bandpass', freq: 1700, level: 0.12 },
  SIDEWALK: { type: 'lowpass', freq: 500, level: 0.06 },
  GRASS: { type: 'lowpass', freq: 420, level: 0.08 },
  'MOTALA STRÖM': { type: 'lowpass', freq: 900, level: 0.1 },
};

const MASTER = 0.6;
const FULL_SPEED = 190;
const STORAGE_KEY = 'racer-muted';
/** Lateral speed (px/s) above which the tyres squeal. */
const SQUEAL_SLIP = 40;

/**
 * Synthesised sound, no files: an engine voice that follows speed and throttle, road noise that changes with the surface, tyre
 * squeal, thuds for crashes and curbs, the tram bell, NPC horns (quieter with distance) and a faint city bed. It runs on Phaser's
 * own AudioContext (which Phaser unlocks on the first key press). M mutes; the choice is remembered.
 */
export class GameAudio {
  private readonly ctx?: AudioContext;
  private readonly master?: GainNode;
  private readonly noise?: AudioBuffer;
  private muted = false;
  private engine?: { osc: OscillatorNode; sub: OscillatorNode; filter: BiquadFilterNode; gain: GainNode; cfg: (typeof ENGINES)[string] };
  private road?: { filter: BiquadFilterNode; gain: GainNode };
  private squeal?: { filter: BiquadFilterNode; gain: GainNode };
  private bellTimer = 0;
  private thudTimer = 0;
  private readonly sources: AudioScheduledSourceNode[] = [];

  constructor(scene: Phaser.Scene, car: Car) {
    const manager = scene.sound as Phaser.Sound.BaseSoundManager & { context?: AudioContext };
    if (!manager.context) return;
    const ctx = (this.ctx = manager.context);
    try {
      this.muted = localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      // Storage can be blocked; sound is simply on.
    }
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : MASTER;
    this.master.connect(ctx.destination);
    this.noise = this.makeNoise();

    // Engine.
    const cfg = ENGINES[car.spec.id];
    if (cfg) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = cfg.cutoff;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const osc = ctx.createOscillator();
      osc.type = cfg.wave;
      const sub = ctx.createOscillator();
      sub.type = cfg.sub;
      osc.connect(filter);
      sub.connect(filter);
      filter.connect(gain).connect(this.master);
      osc.start();
      sub.start();
      this.sources.push(osc, sub);
      this.engine = { osc, sub, filter, gain, cfg };
    }
    // Road noise, tyre squeal and the city bed all play from the same noise loop.
    this.road = this.noiseVoice('lowpass', 650);
    this.squeal = this.noiseVoice('bandpass', 1900, 5);
    const bed = this.noiseVoice('lowpass', 240);
    bed.gain.gain.value = 0.025;

    // Phaser unlocks the context on input; this covers contexts it didn't suspend itself.
    const resume = () => void ctx.resume();
    scene.input.keyboard?.once('keydown', resume);
    scene.input.keyboard!.on('keydown-M', () => this.toggleMute());
    scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.destroy());
  }

  private makeNoise() {
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  private noiseVoice(type: BiquadFilterType, freq: number, q = 0.7) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise!;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(this.master!);
    src.start();
    this.sources.push(src);
    return { filter, gain };
  }

  toggleMute() {
    if (!this.master || !this.ctx) return;
    this.muted = !this.muted;
    this.master.gain.setTargetAtTime(this.muted ? 0 : MASTER, this.ctx.currentTime, 0.03);
    try {
      localStorage.setItem(STORAGE_KEY, this.muted ? '1' : '0');
    } catch {
      // Not remembered, still muted for this session.
    }
  }

  /** A short noise burst through a low-pass filter: a thud. */
  private thud(level: number, freq: number, seconds: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise!;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + seconds);
    src.connect(filter).connect(gain).connect(this.master!);
    src.start(t, Math.random());
    src.stop(t + seconds + 0.05);
  }

  private tone(freq: number, seconds: number, level: number, type: OscillatorType = 'sine', delay = 0, volume = 1) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(level * volume, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0005, t + seconds);
    osc.connect(gain).connect(this.master!);
    osc.start(t);
    osc.stop(t + seconds + 0.05);
  }

  /** An NPC car's horn at world position (x, y): louder the closer it is to the player. */
  honk(x: number, y: number, car: Car) {
    if (!this.ctx) return;
    const volume = Phaser.Math.Clamp(1 - Math.hypot(x - car.x, y - car.y) / 320, 0, 1);
    if (volume < 0.05) return;
    this.tone(420, 0.34, 0.05, 'square', 0, volume);
    this.tone(525, 0.34, 0.05, 'square', 0, volume);
  }

  update(dtMs: number, car: Car, input: DriveInput, tramBell: boolean) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const dt = dtMs / 1000;
    const now = ctx.currentTime;
    const speed = Math.abs(car.forwardSpeed);
    const frac = Phaser.Math.Clamp(speed / FULL_SPEED, 0, 1);
    const alive = car.down <= 0;

    if (this.engine) {
      const { osc, sub, filter, gain, cfg } = this.engine;
      const revs = Math.max(frac, input.throttle && alive ? 0.12 : 0);
      const f = cfg.low + (cfg.high - cfg.low) * revs;
      osc.frequency.setTargetAtTime(f, now, 0.08);
      sub.frequency.setTargetAtTime(f * 0.5, now, 0.08);
      filter.frequency.setTargetAtTime(cfg.cutoff * (0.7 + revs * 1.6), now, 0.1);
      const loud = alive ? cfg.gain * (0.45 + (input.throttle ? 0.55 : 0.15) + frac * 0.3) : 0;
      gain.gain.setTargetAtTime(loud, now, 0.1);
    }

    const road = ROAD[car.surface.label] ?? ROAD.ASPHALT;
    const wobble = 0.8 + 0.4 * Math.sin(now * (6 + frac * 30));
    this.road!.filter.type = road.type;
    this.road!.filter.frequency.setTargetAtTime(road.freq * (0.6 + frac * 0.7), now, 0.1);
    this.road!.gain.gain.setTargetAtTime(alive ? road.level * Math.min(1, speed / 110) * (road.level > 0.1 ? wobble : 1) : road.level * 0.3 * Math.min(1, speed / 110), now, 0.06);

    const slip = Math.abs(car.slip);
    const skid = (slip > SQUEAL_SLIP || (input.handbrake && car.speed > 30)) && !car.spec.wake && alive;
    this.squeal!.gain.gain.setTargetAtTime(skid ? Math.min(0.1, 0.03 + (slip - SQUEAL_SLIP) / 900) : 0, now, 0.04);
    this.squeal!.filter.frequency.setTargetAtTime(1500 + Math.min(slip, 120) * 8, now, 0.1);

    this.thudTimer -= dt;
    if (this.thudTimer <= 0) {
      if (car.impact > 15) {
        this.thud(Math.min(0.9, 0.2 + car.impact / 140), 520, 0.28);
        this.thudTimer = 0.2;
      } else if (car.bump > 12) {
        this.thud(0.2, 240, 0.12);
        this.thudTimer = 0.12;
      }
    }

    this.bellTimer -= dt;
    if (tramBell && this.bellTimer <= 0) {
      this.bellTimer = 0.45;
      this.tone(1320, 0.5, 0.08);
      this.tone(1760, 0.4, 0.05, 'sine', 0.01);
    }
  }

  destroy() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        // Already stopped.
      }
    }
    this.sources.length = 0;
    this.master?.disconnect();
  }
}
