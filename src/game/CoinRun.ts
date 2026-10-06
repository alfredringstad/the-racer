import Phaser from 'phaser';
import type { Car } from './Car';
import { FONT, fontSafe } from './font';
import { PALETTE } from './palette';
import { latLonToPx } from './spawns';
import { TILE_SIZE, type Surface } from './tiles';
import type { TiledMap, TrackMap } from './TrackMap';

/**
 * Coin Run, the first mini game: drive onto the start/finish pad by Strykbrädan, then collect the
 * coins that appear around Industrilandskapet before the clock runs out. Bring them all back to the
 * pad for a time bonus.
 */

/** The pad, just west of Strykbrädan's southern end (lat/lon, so it survives regenerating the map). */
const GATE = { lat: 58.588834, lon: 16.180683 };
const GATE_RADIUS = 16; // px from the pad centre that counts as being on it
const GATE_REARM = 56; // px you have to leave the pad by before it can start another run
const GATE_SIZE = 24; // drawn pad, px

const COINS = 20;
const COIN_POINTS = 10;
const RUN_SECONDS = 90;
const FINISH_BONUS = 50;
const BONUS_PER_SECOND = 2;

const PICKUP_RADIUS = 17;
/** Open tiles required on every side of a coin, so it sits well clear of walls and water. */
const COIN_CLEARANCE = 2;
/** Coins land on tiles reachable from the pad within this many px (as the crow flies). */
const SPREAD_RADIUS = 900;
const MIN_COIN_GAP = 90;
const MIN_GATE_GAP = 60;
const COIN_SURFACES: readonly Surface[] = ['asphalt', 'cobble', 'gravel', 'paving'];
/** Spin frames of the coin sprite: apparent widths in px. */
const COIN_FRAMES = [8, 6, 2, 6];
const COIN_SIZE = 8;

type State = 'idle' | 'running';

interface CoinSprite {
  sprite: Phaser.GameObjects.Image;
  phase: number;
}

export class CoinRun {
  private readonly gate: { x: number; y: number };
  private state: State = 'idle';
  private armed = true;
  private timeLeft = 0;
  private collected = 0;
  private coins: CoinSprite[] = [];
  private readonly pad: Phaser.GameObjects.Image;
  private readonly label: Phaser.GameObjects.BitmapText;
  private readonly hudBox: Phaser.GameObjects.Image;
  private readonly hudText: Phaser.GameObjects.BitmapText;
  private readonly banner: Phaser.GameObjects.BitmapText;
  private readonly arrow: Phaser.GameObjects.Graphics;

  constructor(
    private readonly scene: Phaser.Scene,
    private readonly track: TrackMap,
    map: TiledMap,
    private readonly car: Car,
  ) {
    CoinRun.makeTextures(scene);
    this.gate = latLonToPx(map, GATE.lat, GATE.lon);

    this.pad = scene.add.image(this.gate.x, this.gate.y, 'coin-pad').setDepth(1);
    this.label = scene.add
      .bitmapText(this.gate.x, this.gate.y - 20, FONT.key, fontSafe('COIN RUN'))
      .setTint(PALETTE.uiAccent)
      .setOrigin(0.5)
      .setDepth(21);

    const { width, height } = scene.scale;
    this.hudBox = scene.add.image(width / 2, 0, 'px').setOrigin(0.5, 0).setTint(PALETTE.uiBg).setAlpha(0.75).setScrollFactor(0).setDepth(99);
    this.hudText = scene.add.bitmapText(width / 2, 2, FONT.key, '').setTint(PALETTE.uiAccent).setOrigin(0.5, 0).setCenterAlign().setScrollFactor(0).setDepth(100);
    this.banner = scene.add.bitmapText(width / 2, Math.round(height * 0.75), FONT.key, '').setTint(PALETTE.uiText).setOrigin(0.5).setCenterAlign().setScrollFactor(0).setDepth(100).setAlpha(0);
    this.arrow = scene.add.graphics().setDepth(50);
    this.refreshHud();
  }

  /** Placeholder art, drawn in code: a spinning coin (4 frames) and a checkered start/finish pad. */
  private static makeTextures(scene: Phaser.Scene) {
    if (!scene.textures.exists('coin')) {
      const tex = scene.textures.createCanvas('coin', COIN_SIZE * COIN_FRAMES.length, COIN_SIZE)!;
      const ctx = tex.context;
      const hex = (c: number) => '#' + c.toString(16).padStart(6, '0');
      COIN_FRAMES.forEach((w, i) => {
        tex.add(i, 0, i * COIN_SIZE, 0, COIN_SIZE, COIN_SIZE);
        for (let y = 0; y < COIN_SIZE; y++)
          for (let x = 0; x < COIN_SIZE; x++) {
            const dx = (x + 0.5 - COIN_SIZE / 2) / (w / 2);
            const dy = (y + 0.5 - COIN_SIZE / 2) / (COIN_SIZE / 2);
            const d = dx * dx + dy * dy;
            if (d > 1) continue;
            ctx.fillStyle = hex(d > 0.55 ? PALETTE.tramYellowDark : x < COIN_SIZE / 2 && y < COIN_SIZE / 2 ? PALETTE.plasterLight : PALETTE.gold);
            ctx.fillRect(i * COIN_SIZE + x, y, 1, 1);
          }
      });
      tex.refresh();
    }
    if (!scene.textures.exists('coin-pad')) {
      const tex = scene.textures.createCanvas('coin-pad', GATE_SIZE, GATE_SIZE)!;
      const cell = GATE_SIZE / 3;
      for (let y = 0; y < 3; y++)
        for (let x = 0; x < 3; x++) {
          tex.context.fillStyle = (x + y) % 2 ? '#' + PALETTE.paint.toString(16) : '#' + PALETTE.ink.toString(16);
          tex.context.fillRect(x * cell, y * cell, cell, cell);
        }
      tex.refresh();
    }
  }

  update(time: number, delta: number) {
    const { car, gate } = this;
    const dGate = Math.hypot(car.x - gate.x, car.y - gate.y);
    this.pad.setAlpha(0.65 + 0.25 * Math.sin(time / 220));
    this.label.setVisible(this.state === 'idle');

    if (this.state === 'idle') {
      if (dGate > GATE_REARM) this.armed = true;
      else if (this.armed && dGate < GATE_RADIUS) this.start();
    } else {
      this.timeLeft -= delta / 1000;
      this.updateCoins(time);
      if (this.collected === this.coins.length && dGate < GATE_RADIUS) this.finish();
      else if (this.timeLeft <= 0) this.timeUp();
    }

    this.drawArrow(dGate);
    this.refreshHud();
  }

  private get score() {
    return (this.scene.registry.get('score') as number | undefined) ?? 0;
  }

  private addScore(n: number) {
    this.scene.registry.set('score', this.score + n);
  }

  private start() {
    this.state = 'running';
    this.timeLeft = RUN_SECONDS;
    this.collected = 0;
    this.spawnCoins();
    this.say(`GO! GRAB ${this.coins.length} COINS`);
  }

  private finish() {
    const bonus = FINISH_BONUS + Math.ceil(this.timeLeft) * BONUS_PER_SECOND;
    this.addScore(bonus);
    this.say(`ALL COINS! +${bonus} BONUS`, PALETTE.uiAccent);
    this.end();
  }

  private timeUp() {
    this.say(`TIME UP! ${this.collected}/${this.coins.length} COINS`);
    this.end();
  }

  private end() {
    for (const c of this.coins) c.sprite.destroy();
    this.coins = [];
    this.state = 'idle';
    this.armed = false;
  }

  private updateCoins(time: number) {
    for (let i = this.coins.length - 1; i >= 0; i--) {
      const c = this.coins[i];
      if (!c.sprite.active) continue;
      c.sprite.setFrame(Math.floor(time / 110 + c.phase) % COIN_FRAMES.length);
      if (Math.hypot(this.car.x - c.sprite.x, this.car.y - c.sprite.y) < PICKUP_RADIUS) this.pickUp(c);
    }
  }

  private pickUp(c: CoinSprite) {
    c.sprite.active = false; // keep it in the list (the count needs it), but out of play
    this.collected++;
    this.addScore(COIN_POINTS);
    const pop = this.scene.add.bitmapText(c.sprite.x, c.sprite.y - 6, FONT.key, `+${COIN_POINTS}`).setTint(PALETTE.uiAccent).setOrigin(0.5).setDepth(30);
    this.scene.tweens.add({ targets: pop, y: pop.y - 14, alpha: 0, duration: 700, onComplete: () => pop.destroy() });
    this.scene.tweens.add({ targets: c.sprite, scale: 1.8, alpha: 0, duration: 160, onComplete: () => c.sprite.destroy() });
  }

  /** The remaining coins, as positions. */
  private remaining() {
    return this.coins.filter((c) => c.sprite.active).map((c) => c.sprite);
  }

  /** A small gold arrow circling the car, pointing at the nearest coin (or back to the pad). */
  private drawArrow(dGate: number) {
    const g = this.arrow.clear();
    let target: { x: number; y: number } | undefined;
    if (this.state === 'running') {
      const left = this.remaining();
      if (left.length === 0) target = this.gate;
      else target = left.reduce((a, b) => (Math.hypot(a.x - this.car.x, a.y - this.car.y) < Math.hypot(b.x - this.car.x, b.y - this.car.y) ? a : b));
    } else if (dGate > GATE_REARM && dGate < 1200) target = this.gate;
    if (!target) return;
    const a = Math.atan2(target.y - this.car.y, target.x - this.car.x);
    const cx = this.car.x + Math.cos(a) * 30;
    const cy = this.car.y + Math.sin(a) * 30;
    const tip = (r: number, da = 0) => [cx + Math.cos(a + da) * r, cy + Math.sin(a + da) * r] as const;
    const [x0, y0] = tip(5);
    const [x1, y1] = tip(4, 2.5);
    const [x2, y2] = tip(4, -2.5);
    g.fillStyle(PALETTE.ink, 0.8).fillTriangle(...tip(7), ...tip(6, 2.5), ...tip(6, -2.5));
    g.fillStyle(PALETTE.uiAccent, 1).fillTriangle(x0, y0, x1, y1, x2, y2);
  }

  private refreshHud() {
    const text =
      this.state === 'running'
        ? `COINS ${String(this.collected).padStart(2, '0')}/${this.coins.length}  TIME ${String(Math.max(0, Math.ceil(this.timeLeft))).padStart(2, '0')}\nSCORE ${this.score}`
        : `SCORE ${this.score}`;
    this.hudText.setText(fontSafe(text));
    this.hudBox.setDisplaySize(this.hudText.width + 8, this.hudText.height + 5);
  }

  private say(msg: string, color: number = PALETTE.uiText) {
    this.scene.tweens.killTweensOf(this.banner);
    this.banner.setText(fontSafe(msg)).setTint(color).setAlpha(1);
    this.scene.tweens.add({ targets: this.banner, alpha: 0, delay: 2200, duration: 500 });
  }

  /**
   * Scatters coins over open street/square tiles reachable from the pad. Reachability is a flood
   * fill over tiles with room on every side (so coins aren't tucked into a gap the car can't enter);
   * if that finds too few tiles it falls back to plain non-solid tiles.
   */
  private spawnCoins() {
    let tiles: { x: number; y: number }[] = [];
    for (let clearance = COIN_CLEARANCE; clearance >= 0 && tiles.length < COINS * 8; clearance--) tiles = this.reachableTiles(clearance);
    const picks: { x: number; y: number }[] = [];
    for (let gap = MIN_COIN_GAP; picks.length < COINS && gap > 20; gap *= 0.8) {
      for (let i = tiles.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
      }
      for (const t of tiles) {
        if (picks.length >= COINS) break;
        if (Math.hypot(t.x - this.gate.x, t.y - this.gate.y) < MIN_GATE_GAP) continue;
        if (picks.every((p) => Math.hypot(p.x - t.x, p.y - t.y) >= gap)) picks.push(t);
      }
    }
    this.coins = picks.map((p) => ({
      sprite: this.scene.add.image(p.x, p.y, 'coin', 0).setDepth(9),
      phase: Math.random() * COIN_FRAMES.length,
    }));
  }

  /** Centres (px) of street/square tiles connected to the pad, with `clearance` open tiles on every side. */
  private reachableTiles(clearance: number): { x: number; y: number }[] {
    const { width, height } = this.track;
    const free = (c: number, r: number, clearance: number) => {
      for (let dr = -clearance; dr <= clearance; dr++)
        for (let dc = -clearance; dc <= clearance; dc++) {
          const cc = c + dc;
          const rr = r + dr;
          if (cc < 0 || rr < 0 || cc >= width || rr >= height || this.track.isSolidAt(cc * TILE_SIZE + 8, rr * TILE_SIZE + 8)) return false;
        }
      return true;
    };
    const c0 = Math.floor(this.gate.x / TILE_SIZE);
    const r0 = Math.floor(this.gate.y / TILE_SIZE);
    const seen = new Set<number>([r0 * width + c0]);
    const queue = [[c0, r0]];
    const out: { x: number; y: number }[] = [];
    for (let i = 0; i < queue.length; i++) {
      const [c, r] = queue[i];
      const x = c * TILE_SIZE + 8;
      const y = r * TILE_SIZE + 8;
      if (COIN_SURFACES.includes(this.track.surfaceAt(x, y)) && free(c, r, clearance)) out.push({ x, y });
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const cc = c + dc;
        const rr = r + dr;
        const key = rr * width + cc;
        if (cc < 0 || rr < 0 || cc >= width || rr >= height || seen.has(key)) continue;
        if (Math.hypot(cc * TILE_SIZE + 8 - this.gate.x, rr * TILE_SIZE + 8 - this.gate.y) > SPREAD_RADIUS) continue;
        seen.add(key);
        if (free(cc, rr, 0)) queue.push([cc, rr]);
      }
    }
    return out;
  }
}
