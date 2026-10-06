import Phaser from 'phaser';
import type { Car } from './Car';
import { FONT, fontSafe } from './font';
import { PALETTE } from './palette';
import type { PointLight } from './Lighting';
import { TILE_SIZE, type Surface } from './tiles';
import type { TrackMap } from './TrackMap';

/**
 * Power-ups: bobbing bubbles that turn up on streets around the player, never in view, and
 * are replaced as you drive on. Driving through one starts a timed effect on the car. The effects
 * only set multipliers/flags on `Car` (mods, shielded, ghost, lightBoost) once per frame, so they
 * stack with each other and with the vehicle's own tuning.
 */

type PowerUpId = 'turbo' | 'winter' | 'shield' | 'beams' | 'ghost';

interface PowerUpDef {
  id: PowerUpId;
  label: string;
  /** Bubble colour and the colour of the icon on it. */
  color: number;
  ink: number;
  /** Seconds the effect lasts (a shield lasts until it's used, or this long). */
  seconds: number;
  /** Relative spawn chance. */
  weight: number;
  /** Only worth spawning after dark. */
  nightOnly?: boolean;
  /** 7x7 icon, '#' = ink. */
  icon: string[];
  apply(car: Car): void;
}

const DEFS: readonly PowerUpDef[] = [
  {
    id: 'turbo', label: 'TURBO', color: PALETTE.gold, ink: PALETTE.ink, seconds: 6, weight: 4,
    icon: ['....##.', '...##..', '..##...', '.#####.', '...##..', '..##...', '.##....'],
    apply: (car) => {
      car.mods.accel *= 1.8;
      car.mods.maxSpeed *= 1.35;
    },
  },
  {
    id: 'winter', label: 'VINTERDÄCK', color: PALETTE.waterLight, ink: PALETTE.ink, seconds: 20, weight: 4,
    icon: ['...#...', '#..#..#', '.#.#.#.', '#######', '.#.#.#.', '#..#..#', '...#...'],
    apply: (car) => {
      car.mods.grip *= 1.5;
    },
  },
  {
    id: 'shield', label: 'SKYDD', color: PALETTE.signBlue, ink: PALETTE.uiText, seconds: 40, weight: 2,
    icon: ['#######', '#######', '#######', '#######', '.#####.', '..###..', '...#...'],
    apply: (car) => {
      car.shielded = true;
    },
  },
  {
    id: 'beams', label: 'STRÅLKASTARE', color: PALETTE.plasterLight, ink: PALETTE.ink, seconds: 30, weight: 3, nightOnly: true,
    icon: ['.##..#.', '#..#..#', '#..#.#.', '#..#...', '#..#.#.', '#..#..#', '.##..#.'],
    apply: (car) => {
      car.lightBoost = 1.8;
    },
  },
  {
    id: 'ghost', label: 'SPÖKE', color: PALETTE.uiText, ink: PALETTE.ink, seconds: 8, weight: 1.5,
    icon: ['.#####.', '#######', '#.##.##', '#######', '#######', '#######', '#.#.#.#'],
    apply: (car) => {
      car.ghost = true;
    },
  },
];
const DEF_BY_ID = Object.fromEntries(DEFS.map((d) => [d.id, d])) as Record<PowerUpId, PowerUpDef>;

const BUBBLE = 14;
const MAX_PICKUPS = 6;
const SPAWN_EVERY = 1.2; // seconds between attempts while below the maximum
/** New pickups land in this ring around the car: outside the view (half-diagonal 240 px). */
const SPAWN_MIN = 270;
const SPAWN_MAX = 650;
const INITIAL_MIN = 70; // the first few may start nearer, so there's something to find at once
const DESPAWN_DIST = 950;
const LIFETIME = 90; // seconds
const MIN_GAP = 90;
const PICKUP_RADIUS = 13;
const SPAWN_SURFACES: readonly Surface[] = ['asphalt', 'cobble', 'gravel', 'paving'];
const HUD_BAR = 28;
const HUD_ROW = 15;

interface Pickup {
  def: PowerUpDef;
  x: number;
  y: number;
  age: number;
  phase: number;
  sprite: Phaser.GameObjects.Image;
}

interface HudRow {
  icon: Phaser.GameObjects.Image;
  bar: Phaser.GameObjects.Image;
  label: Phaser.GameObjects.BitmapText;
}

export class PowerUps {
  private pickups: Pickup[] = [];
  /** Seconds left per active effect. */
  private readonly active = new Map<PowerUpId, number>();
  private spawnTimer = 0;
  private readonly rows = new Map<PowerUpId, HudRow>();

  constructor(
    private readonly scene: Phaser.Scene,
    private readonly track: TrackMap,
    private readonly car: Car,
  ) {
    for (const d of DEFS) PowerUps.makeTexture(scene, d);
    const { height } = scene.scale;
    DEFS.forEach((d, i) => {
      const y = height - 12 - HUD_ROW * (i + 1);
      const icon = scene.add.image(2, y, `pu-${d.id}`).setOrigin(0).setScrollFactor(0).setDepth(100);
      const bar = scene.add.image(BUBBLE + 4, y + 10, 'px').setOrigin(0).setTint(d.color).setScrollFactor(0).setDepth(100);
      const label = scene.add.bitmapText(BUBBLE + 4, y + 1, FONT.key, fontSafe(d.label)).setTint(PALETTE.uiText).setScrollFactor(0).setDepth(100);
      for (const o of [icon, bar, label]) o.setVisible(false);
      this.rows.set(d.id, { icon, bar, label });
    });
    for (let i = 0; i < 4; i++) this.spawn(INITIAL_MIN, SPAWN_MAX, false);
  }

  /** Lights for the night pass: every pickup glows in its colour. */
  get lights(): PointLight[] {
    return this.pickups.map((p) => ({ x: p.x, y: p.y, color: p.def.color }));
  }

  /** Placeholder art, drawn in code: a round bubble with a 7x7 icon. */
  private static makeTexture(scene: Phaser.Scene, d: PowerUpDef) {
    const key = `pu-${d.id}`;
    if (scene.textures.exists(key)) return;
    const hex = (c: number) => '#' + c.toString(16).padStart(6, '0');
    const tex = scene.textures.createCanvas(key, BUBBLE, BUBBLE)!;
    const ctx = tex.context;
    const r = BUBBLE / 2;
    for (let y = 0; y < BUBBLE; y++)
      for (let x = 0; x < BUBBLE; x++) {
        const dist = Math.hypot(x + 0.5 - r, y + 0.5 - r);
        if (dist > r) continue;
        ctx.fillStyle = hex(dist > r - 1 ? PALETTE.ink : d.color);
        ctx.fillRect(x, y, 1, 1);
      }
    ctx.fillStyle = hex(d.ink);
    const off = (BUBBLE - 7) / 2;
    d.icon.forEach((row, y) => [...row].forEach((c, x) => c === '#' && ctx.fillRect(off + x, off + y, 1, 1)));
    tex.refresh();
  }

  update(time: number, delta: number, night: boolean) {
    const { car } = this;
    const dt = Math.min(delta / 1000, 1 / 20);

    // Effects: a used-up shield ends early; then every effect is re-applied from scratch.
    if (car.shieldPopped) {
      car.shieldPopped = false;
      this.active.delete('shield');
      this.pop('SKYDD ANVÄNT', PALETTE.signBlue);
    }
    car.mods = { accel: 1, maxSpeed: 1, grip: 1 };
    car.shielded = false;
    car.ghost = false;
    car.lightBoost = 1;
    for (const [id, left] of this.active) {
      if (left - dt <= 0) {
        this.active.delete(id);
        this.pop(`${DEF_BY_ID[id].label} SLUT`, PALETTE.uiText);
        continue;
      }
      this.active.set(id, left - dt);
      DEF_BY_ID[id].apply(car);
    }

    this.updatePickups(time, dt);
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0 && this.pickups.length < MAX_PICKUPS) {
      this.spawnTimer = SPAWN_EVERY;
      this.spawn(SPAWN_MIN, SPAWN_MAX, night);
    }
    this.updateHud(time);
  }

  private updatePickups(time: number, dt: number) {
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const p = this.pickups[i];
      p.age += dt;
      const d = Math.hypot(this.car.x - p.x, this.car.y - p.y);
      p.sprite.setY(Math.round(p.y - 2 + Math.sin(time / 260 + p.phase) * 1.5));
      if (d < PICKUP_RADIUS && this.car.down <= 0) {
        this.collect(p);
        this.pickups.splice(i, 1);
      } else if (d > DESPAWN_DIST || p.age > LIFETIME) {
        p.sprite.destroy();
        this.pickups.splice(i, 1);
      }
    }
  }

  private collect(p: Pickup) {
    this.active.set(p.def.id, p.def.seconds);
    this.pop(p.def.label, p.def.color);
    this.scene.tweens.add({ targets: p.sprite, scale: 1.8, alpha: 0, duration: 160, onComplete: () => p.sprite.destroy() });
  }

  private pop(text: string, color: number) {
    const t = this.scene.add.bitmapText(this.car.x, this.car.y - 14, FONT.key, fontSafe(text)).setTint(color).setOrigin(0.5).setDepth(30);
    this.scene.tweens.add({ targets: t, y: t.y - 14, alpha: 0, delay: 300, duration: 700, onComplete: () => t.destroy() });
  }

  /** Puts one pickup on a free street tile between `min` and `max` px from the car, if one turns up. */
  private spawn(min: number, max: number, night: boolean) {
    const pool = DEFS.filter((d) => !d.nightOnly || night);
    let roll = Math.random() * pool.reduce((sum, d) => sum + d.weight, 0);
    const def = pool.find((d) => (roll -= d.weight) < 0) ?? pool[0];
    for (let attempt = 0; attempt < 12; attempt++) {
      const a = Math.random() * Math.PI * 2;
      const r = min + Math.random() * (max - min);
      const x = Math.floor((this.car.x + Math.cos(a) * r) / TILE_SIZE) * TILE_SIZE + TILE_SIZE / 2;
      const y = Math.floor((this.car.y + Math.sin(a) * r) / TILE_SIZE) * TILE_SIZE + TILE_SIZE / 2;
      if (x < 0 || y < 0 || x >= this.track.widthPx || y >= this.track.heightPx) continue;
      if (!SPAWN_SURFACES.includes(this.track.surfaceAt(x, y))) continue;
      // Room around it, so it isn't tucked against a wall the car can't reach.
      const h = TILE_SIZE / 2;
      if ([[-h, -h], [h, -h], [-h, h], [h, h]].some(([dx, dy]) => this.track.isSolidAt(x + dx, y + dy))) continue;
      if (this.pickups.some((p) => Math.hypot(p.x - x, p.y - y) < MIN_GAP)) continue;
      const sprite = this.scene.add.image(x, y, `pu-${def.id}`).setDepth(9);
      this.pickups.push({ def, x, y, age: 0, phase: Math.random() * Math.PI * 2, sprite });
      return;
    }
  }

  /** Bottom-left list of running effects, each with a bar that blinks in its last two seconds. */
  private updateHud(time: number) {
    let slot = 0;
    const { height } = this.scene.scale;
    for (const d of DEFS) {
      const row = this.rows.get(d.id)!;
      const left = this.active.get(d.id);
      const on = left !== undefined;
      for (const o of [row.icon, row.bar, row.label]) o.setVisible(on);
      if (!on) continue;
      const y = height - 12 - HUD_ROW * (slot + 1);
      slot++;
      row.icon.setY(y);
      row.label.setY(y + 1);
      row.bar.setY(y + 10).setDisplaySize(Math.max(1, Math.round((HUD_BAR * left) / d.seconds)), 2);
      if (left < 2) {
        const blink = Math.floor(time / 120) % 2 === 0;
        row.icon.setAlpha(blink ? 1 : 0.35);
        row.bar.setAlpha(blink ? 1 : 0.35);
      } else {
        row.icon.setAlpha(1);
        row.bar.setAlpha(1);
      }
    }
  }
}
