import Phaser from 'phaser';
import { FONT } from './font';
import { CAR_PAINTS, PALETTE } from './palette';
import { ParkedCars, paintKey } from './ParkedCars';
import type { Crowd, CrowdHazard } from './People';
import type { CyclistTraffic } from './Cyclists';
import { prop, type TiledMap, type TrackMap } from './TrackMap';
import type { TramTraffic } from './Trams';

/** How many cars are kept around the camera by day and at night. */
const DAY_COUNT = 10;
const NIGHT_COUNT = 4;
const ACTIVE_RADIUS = 520;
const DESPAWN_RADIUS = 700;

// Driving (px/s; ~2 px/s is 1 km/h on the HUD). Cruise speed range by road class.
const CRUISE: Record<string, [number, number]> = {
  secondary: [70, 85],
  secondary_link: [55, 65],
  tertiary: [62, 75],
  unclassified: [50, 62],
  residential: [50, 62],
  living_street: [28, 34],
};
const DEFAULT_CRUISE: [number, number] = [50, 62];
const ACCEL = 45;
const BRAKE = 170;
/** Speed through a sharp / a gentle turn, and the turning angles (radians) that count as such. */
const SHARP_TURN_SPEED = 22;
const GENTLE_TURN_SPEED = 38;
const SHARP_TURN = 0.9;
const GENTLE_TURN = 0.3;
/** Within this many px of the end of a segment the next turn limits the speed. */
const TURN_REACH = 28;
/** How far ahead (px) a car looks for things to stop for, and for a red light. */
const LOOKAHEAD = 48;
const SIGNAL_LOOKAHEAD = 62;
/** A car stops this many px short of what is ahead (its own nose is ~8 px from its centre). */
const STOP_GAP = 14;
/** Cars ease onto their lane point at up to this multiple of their speed, which rounds off corners. */
const STEER = 1.5;
/** Half the car's length and width (px) as a solid box; same as a parked car's. */
const HALF_LEN = 7.5;
const HALF_WID = 5.5;
const SCALE = 1.2;
const SPRITE_ANGLE_STEPS = 32;
/** Seconds a car waits for the player before it honks, and between honks. */
const HONK_AFTER = 2;
const HONK_COOLDOWN = 5;
/** A car that waited this many seconds for another car gives up and drives through it for a while. */
const PATIENCE = 6;
const GHOST_TIME = 3;
/** Streets cars don't drive on. */
const NO_CARS = new Set(['pedestrian', 'footway', 'steps', 'path', 'cycleway']);

type Pt = { x: number; y: number };

interface Street {
  pts: Pt[];
  /** Half the road width (px). */
  half: number;
  /** 1: one-way in drawing order, -1: one-way against it, 0: both ways. */
  oneway: number;
  roundabout: boolean;
  cruise: [number, number];
}

/** A step along a street: from vertex `from` to the adjacent `to`. */
interface Step {
  s: number;
  from: number;
  to: number;
}

interface Vehicle extends Step {
  id: number;
  /** px along the segment from `from` to `to`. */
  t: number;
  /** The segment taken after this one, chosen when this one starts. */
  next?: Step;
  x: number;
  y: number;
  heading: number;
  v: number;
  cruise: number;
  /** Seconds spent waiting for another car; and seconds left of driving through other cars. */
  stuck: number;
  ghost: number;
  /** Seconds the player has been in the way, and seconds until the next honk. */
  blocked: number;
  honk: number;
  braking: boolean;
  dead: boolean;
  sprite: Phaser.GameObjects.Image;
  shadow: Phaser.GameObjects.Image;
}

/** Where night lighting should put a car's lamps. */
export interface CarLights {
  x: number;
  y: number;
  angle: number;
  braking: boolean;
}

const key = (p: Pt) => `${Math.round(p.x)},${Math.round(p.y)}`;

/**
 * NPC cars driving the street network on the right-hand side. They follow one-way streets and roundabouts, turn at junctions, slow
 * for turns, queue behind each other, and stop for red lights, trams, cyclists, people on zebra crossings and the player (honking
 * if the player blocks them). At a crossing the car with the lower id goes first, and a car that waits too long for another drives
 * through it, so nobody deadlocks. Solid for the player (`solidAt`).
 */
export class CarTraffic {
  readonly cars: Vehicle[] = [];
  private readonly streets: Street[] = [];
  private readonly links = new Map<string, Step[]>();
  private seed = 31;
  private nextId = 1;
  private filled = false;
  /** Set by the scene: called when a car honks, to make the sound. */
  onHonk?: (x: number, y: number) => void;

  constructor(
    private readonly scene: Phaser.Scene,
    map: TiledMap,
    private readonly crowd?: Crowd,
    private readonly trams?: TramTraffic,
    private readonly track?: TrackMap,
    private readonly cyclists?: CyclistTraffic,
  ) {
    for (const o of map.layers.find((l) => l.name === 'streets')?.objects ?? []) {
      if (o.type !== 'street' || !o.polyline || o.polyline.length < 2) continue;
      const highway = prop<string>(o.properties, 'highway') ?? '';
      if (NO_CARS.has(highway)) continue;
      this.streets.push({
        pts: o.polyline.map((p) => ({ x: o.x + p.x, y: o.y + p.y })),
        half: (prop<number>(o.properties, 'widthPx') ?? 64) / 2,
        oneway: prop<number>(o.properties, 'oneway') ?? 0,
        roundabout: !!prop<boolean>(o.properties, 'roundabout'),
        cruise: CRUISE[highway] ?? DEFAULT_CRUISE,
      });
    }
    // Junctions: streets meeting at the same vertex (OSM ways share their junction nodes).
    const at = new Map<string, { s: number; i: number }[]>();
    this.streets.forEach((st, s) => st.pts.forEach((p, i) => at.set(key(p), [...(at.get(key(p)) ?? []), { s, i }])));
    for (const nodes of at.values())
      if (nodes.length > 1)
        for (const n of nodes) {
          const out: Step[] = [];
          for (const m of nodes) {
            if (m.s === n.s) continue;
            const len = this.streets[m.s].pts.length;
            if (m.i + 1 < len) out.push({ s: m.s, from: m.i, to: m.i + 1 });
            if (m.i - 1 >= 0) out.push({ s: m.s, from: m.i, to: m.i - 1 });
          }
          this.links.set(`${n.s}:${n.i}`, out);
        }
    ParkedCars.ensureTextures(scene);
  }

  private rand() {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  private allowed(s: number, from: number, to: number) {
    const ow = this.streets[s].oneway;
    return ow === 0 || Math.sign(to - from) === ow;
  }

  private dirOf(st: Step): Pt {
    const p = this.streets[st.s].pts;
    const dx = p[st.to].x - p[st.from].x;
    const dy = p[st.to].y - p[st.from].y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  }

  private segLen(st: Step) {
    const p = this.streets[st.s].pts;
    return Math.hypot(p[st.to].x - p[st.from].x, p[st.to].y - p[st.from].y);
  }

  /** Where a car aims for: on the right-hand side of the street's centreline (on the centreline of a one-way street). */
  private lanePoint(c: Vehicle): Pt & { dx: number; dy: number } {
    const st = this.streets[c.s];
    const a = st.pts[c.from];
    const d = this.dirOf(c);
    const off = st.oneway !== 0 ? 0 : Math.max(8, st.half * 0.5);
    // Right of travel on screen (y down) is (-dy, dx).
    return { x: a.x + d.x * c.t - d.y * off, y: a.y + d.y * c.t + d.x * off, dx: d.x, dy: d.y };
  }

  /** The segment to take after `cur`: straight on, or onto a street at the junction at its end. Undefined at a one-way dead end. */
  private choose(cur: Step): Step | undefined {
    const st = this.streets[cur.s];
    const ahead = cur.to + (cur.to - cur.from);
    const options: Step[] = [];
    if (ahead >= 0 && ahead < st.pts.length) options.push({ s: cur.s, from: cur.to, to: ahead });
    options.push(...(this.links.get(`${cur.s}:${cur.to}`) ?? []));
    const dir = this.dirOf(cur);
    // Don't double straight back on the street we came along; and keep to the rules of the road.
    const legal = options.filter((o) => {
      const d = this.dirOf(o);
      return d.x * dir.x + d.y * dir.y > -0.7 && this.allowed(o.s, o.from, o.to);
    });
    if (!legal.length) {
      // A dead end: turn around if the street allows it.
      return this.allowed(cur.s, cur.to, cur.from) ? { s: cur.s, from: cur.to, to: cur.from } : undefined;
    }
    const straight = legal.find((o) => o.s === cur.s);
    return straight && this.rand() < 0.6 ? straight : legal[Math.floor(this.rand() * legal.length)];
  }

  private spawn(cx: number, cy: number, minR: number, maxR: number, player: CrowdHazard) {
    const near: { s: number; i: number }[] = [];
    this.streets.forEach((st, s) =>
      st.pts.forEach((p, i) => {
        const d = Math.hypot(p.x - cx, p.y - cy);
        if (i + 1 < st.pts.length && d >= minR && d <= maxR) near.push({ s, i });
      }),
    );
    for (let k = 0; k < 6 && near.length; k++) {
      const { s, i } = near[Math.floor(this.rand() * near.length)];
      const ow = this.streets[s].oneway;
      const forward = ow === 0 ? this.rand() < 0.5 : ow > 0;
      const step: Step = { s, from: forward ? i : i + 1, to: forward ? i + 1 : i };
      const c = { ...step, id: this.nextId++, t: this.rand() * this.segLen(step) } as Vehicle;
      const lp = this.lanePoint(c);
      // Not on top of anyone.
      if (this.cars.some((o) => Math.hypot(o.x - lp.x, o.y - lp.y) < 26) || Math.hypot(player.x - lp.x, player.y - lp.y) < 30) continue;
      if (this.track?.isSolidAt(lp.x, lp.y)) continue;
      const [lo, hi] = this.streets[s].cruise;
      const paint = Math.floor(this.rand() * CAR_PAINTS.length);
      c.next = this.choose(c);
      c.x = lp.x;
      c.y = lp.y;
      c.heading = Math.atan2(lp.dy, lp.dx);
      c.cruise = lo + this.rand() * (hi - lo);
      c.v = c.cruise * 0.7;
      c.stuck = c.ghost = c.blocked = 0;
      c.honk = 0;
      c.braking = false;
      c.dead = false;
      c.shadow = this.scene.add.image(0, 0, paintKey(0)).setScale(SCALE).setTintMode(Phaser.TintModes.FILL).setTint(PALETTE.ink).setAlpha(0.35).setDepth(9);
      c.sprite = this.scene.add.image(0, 0, paintKey(paint)).setScale(SCALE).setDepth(9.5);
      this.cars.push(c);
      return;
    }
  }

  private remove(i: number) {
    this.cars[i].sprite.destroy();
    this.cars[i].shadow.destroy();
    this.cars.splice(i, 1);
  }

  private say(c: Vehicle, text: string) {
    const t = this.scene.add.bitmapText(Math.round(c.x), Math.round(c.y) - 10, FONT.key, text).setOrigin(0.5, 1).setTint(PALETTE.ink).setDepth(12);
    this.scene.tweens.add({ targets: t, y: t.y - 6, alpha: 0, delay: 450, duration: 650, onComplete: () => t.destroy() });
  }

  /** True if (x, y) is inside a car (with `pad` px extra), for the player and for cyclists. */
  solidAt(x: number, y: number, pad = 0): boolean {
    for (const c of this.cars) {
      const dx = x - c.x;
      const dy = y - c.y;
      if (Math.abs(dx) > 14 || Math.abs(dy) > 14) continue;
      const cos = Math.cos(c.heading);
      const sin = Math.sin(c.heading);
      if (Math.abs(dx * cos + dy * sin) <= HALF_LEN + pad && Math.abs(-dx * sin + dy * cos) <= HALF_WID + pad) return true;
    }
    return false;
  }

  /** A car near (x, y) heading roughly the way `heading` points: a rider there should queue behind it. */
  queueAt(x: number, y: number, heading: number, r = 8): boolean {
    return this.cars.some((c) => Math.cos(c.heading - heading) > 0.5 && Math.hypot(c.x - x, c.y - y) < r + HALF_LEN * 0.5);
  }

  /** Distance to the nearest thing ahead worth stopping for (Infinity if clear), and whether it's the player or another car. */
  private clearance(c: Vehicle, player: CrowdHazard): { d: number; player: boolean; car: boolean } {
    const fx = Math.cos(c.heading);
    const fy = Math.sin(c.heading);
    const pc = Math.cos(player.heading);
    const ps = Math.sin(player.heading);
    for (let d = 8; d <= LOOKAHEAD; d += 4) {
      const x = c.x + fx * d;
      const y = c.y + fy * d;
      const rx = x - player.x;
      const ry = y - player.y;
      if (!player.spec.onWater && Math.abs(rx * pc + ry * ps) < player.spec.halfLength + 2 && Math.abs(-rx * ps + ry * pc) < player.spec.halfWidth + 2)
        return { d, player: true, car: false };
      if (this.trams?.solidAt(x, y, 4)) return { d, player: false, car: false };
      if (!c.ghost) {
        // Queue behind cars going our way; at a crossing the car with the lower id goes first.
        const other = this.cars.find((o) => o !== c && !o.dead && Math.hypot(o.x - x, o.y - y) < 9 && (Math.cos(o.heading - c.heading) > 0.5 || o.id < c.id));
        if (other) return { d, player: false, car: true };
      }
      if (this.cyclists?.riders.some((r) => Math.hypot(r.x - x, r.y - y) < 8)) return { d, player: false, car: false };
      if (this.crowd?.people.some((p) => (p.state === 'cross' || p.state === 'down') && Math.hypot(p.x - x, p.y - 3 - y) < 7)) return { d, player: false, car: false };
    }
    const light = this.track?.stopSignalAhead(c.x, c.y, fx, fy, this.scene.time.now, SIGNAL_LOOKAHEAD);
    if (light !== undefined) return { d: light, player: false, car: false };
    return { d: Infinity, player: false, car: false };
  }

  update(dtMs: number, view: Phaser.Geom.Rectangle, player: CrowdHazard, night = 0) {
    const dt = Math.min(dtMs / 1000, 1 / 20);
    const cx = view.centerX;
    const cy = view.centerY;
    const offscreen = Math.hypot(view.width, view.height) / 2 + 20;
    const target = Math.round(DAY_COUNT + (NIGHT_COUNT - DAY_COUNT) * night);
    const first = !this.filled && view.contains(player.x, player.y);
    if (first) this.filled = true;
    if (!this.filled) return;
    for (let n = 0; n < (first ? target : 1) && this.cars.length < target; n++) this.spawn(cx, cy, first ? 40 : offscreen, ACTIVE_RADIUS, player);

    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      const far = Math.hypot(c.x - cx, c.y - cy) > DESPAWN_RADIUS || (this.cars.length > target + 1 && Math.hypot(c.x - cx, c.y - cy) > offscreen);
      if ((far || c.dead) && !view.contains(c.x, c.y)) {
        this.remove(i);
        continue;
      }
      this.drive(c, dt, player);
      this.draw(c);
    }
  }

  private drive(c: Vehicle, dt: number, player: CrowdHazard) {
    c.honk -= dt;
    c.ghost = Math.max(0, c.ghost - dt);
    const ahead = this.clearance(c, player);
    let vMax = Math.min(c.cruise, Math.max(0, ahead.d - STOP_GAP) * 2.5);

    // Slow down for a turn coming up.
    const left = this.segLen(c) - c.t;
    if (c.next && left < TURN_REACH) {
      const a = this.dirOf(c);
      const b = this.dirOf(c.next);
      const turn = Math.acos(Phaser.Math.Clamp(a.x * b.x + a.y * b.y, -1, 1));
      vMax = Math.min(vMax, turn > SHARP_TURN ? SHARP_TURN_SPEED : turn > GENTLE_TURN ? GENTLE_TURN_SPEED : c.cruise);
    }

    c.braking = c.v > vMax + 2 || (ahead.d < Infinity && c.v < 6);
    c.v = c.v < vMax ? Math.min(vMax, c.v + ACCEL * dt) : Math.max(vMax, c.v - BRAKE * dt);

    // Honk at a player who is in the way; give up on a car that won't move.
    if (ahead.player && c.v < 2) {
      c.blocked += dt;
      if (c.blocked > HONK_AFTER && c.honk <= 0) {
        c.honk = HONK_COOLDOWN;
        this.say(c, 'TUUT!');
        this.onHonk?.(c.x, c.y);
      }
    } else c.blocked = 0;
    if (ahead.car && c.v < 1) {
      c.stuck += dt;
      if (c.stuck > PATIENCE) {
        c.ghost = GHOST_TIME;
        c.stuck = 0;
      }
    } else c.stuck = 0;

    c.t += c.v * dt;
    for (let n = 0; n < 4 && c.t >= this.segLen(c); n++) {
      c.t -= this.segLen(c);
      if (!c.next) {
        c.dead = true;
        c.t = this.segLen(c);
        break;
      }
      c.s = c.next.s;
      c.from = c.next.from;
      c.to = c.next.to;
      c.next = this.choose(c);
    }
    // Ease towards the lane point, so corners are rounded off instead of jumping.
    const lp = this.lanePoint(c);
    const dx = lp.x - c.x;
    const dy = lp.y - c.y;
    const dist = Math.hypot(dx, dy);
    const step = Math.min(dist, Math.max(c.v, 8) * STEER * dt);
    if (dist > 0.01) {
      c.x += (dx / dist) * step;
      c.y += (dy / dist) * step;
    }
    if (dist > 40) {
      c.x = lp.x;
      c.y = lp.y;
    }
    if (step > 0.05) {
      // Turn the nose gradually, so a car doesn't swivel on the spot.
      const want = Math.atan2(dy, dx);
      c.heading += Phaser.Math.Clamp(Phaser.Math.Angle.Wrap(want - c.heading), -6 * dt, 6 * dt);
    }
  }

  private draw(c: Vehicle) {
    const stepA = (Math.PI * 2) / SPRITE_ANGLE_STEPS;
    const angle = Math.round(c.heading / stepA) * stepA;
    const x = Math.round(c.x);
    const y = Math.round(c.y);
    c.sprite.setPosition(x, y).setRotation(angle);
    c.shadow.setPosition(x + 1, y + 2).setRotation(angle);
  }

  /** Lamp positions for night lighting. */
  get lights(): CarLights[] {
    return this.cars.map((c) => ({ x: c.x, y: c.y, angle: c.heading, braking: c.braking }));
  }

  destroy() {
    for (let i = this.cars.length - 1; i >= 0; i--) this.remove(i);
  }
}
