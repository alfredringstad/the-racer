import Phaser from 'phaser';
import { FONT } from './font';
import { CAR_MODELS, ensureCarTextures, paintKey, pickWeighted, type CarModel } from './npc-cars';
import { NodeSnapper } from './nodes';
import { PALETTE } from './palette';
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
/** A car stops this many px short of what is ahead, measured from its nose. */
const STOP_GAP = 6;
/** Cars ease onto their lane point at up to this multiple of their speed, which rounds off corners. */
const STEER = 1.5;
const SPRITE_ANGLE_STEPS = 32;
/** Seconds a car waits for the player before it honks, and between honks. */
const HONK_AFTER = 2;
const HONK_COOLDOWN = 5;
/** A car that waited this many seconds for another car gives up and drives through it for a while. */
const PATIENCE = 6;
const GHOST_TIME = 3;
// Being hit: the player's momentum is shared by mass (the NPC car's is 1), the car slides and spins, and rejoins the road once it stops.
const RESTITUTION = 0.35;
/** Relative speed (px/s) below which a touch only pushes the cars apart. */
const GENTLE_HIT = 6;
const SLIDE_FRICTION = 2.2;
const SPIN_FRICTION = 3;
const SPIN_GAIN = 0.035;
const MAX_SPIN = 6;
const WALL_BOUNCE = 0.3;
/** A destination is picked this far (px) from where the car plans from; farther ones are tried if none is reachable. */
const GOAL_MIN = 500;
const GOAL_MAX = 2600;
/** Random nodes looked at (a distance check each) to find up to GOAL_TRIES in the band. */
const GOAL_SAMPLES = 60;
/** Goals tried before a car gives up planning and wanders (random turns) until the next junction. */
const GOAL_TRIES = 6;
/** A car at a dead end can turn round; a turn sharper than this (dot product of directions) is not a planned move. */
const NO_REVERSE = -0.7;
/** A knocked car that has been still this many seconds rejoins the street within REJOIN_REACH px. */
const REST_TIME = 1.2;
const REJOIN_REACH = 90;
/** Mass of the player's vehicle against the hatchback (the NPC cars' masses are in npc-cars.ts). */
const MASS: Record<string, number> = { car: 1, firmbil: 1.7, ev: 1.2, bus: 3, epa: 0.8, scooter: 0.35, bike: 0.25 };
/** Streets cars don't drive on. */
const NO_CARS = new Set(['pedestrian', 'footway', 'steps', 'path', 'cycleway']);

type Pt = { x: number; y: number };

/** What a car needs from the player's vehicle to be hit by it. */
type Pusher = CrowdHazard & { impact?: number; spec: CrowdHazard['spec'] & { id?: string } };

/** Overlap of two oriented boxes by the separating axis test: the push (unit normal from a to b, depth) that separates them, or undefined. */
function boxOverlap(a: Pt & { h: number; hl: number; hw: number }, b: Pt & { h: number; hl: number; hw: number }) {
  const axes = [a.h, a.h + Math.PI / 2, b.h, b.h + Math.PI / 2].map((h) => ({ x: Math.cos(h), y: Math.sin(h) }));
  const reach = (box: typeof a, ax: Pt) => Math.abs(Math.cos(box.h) * ax.x + Math.sin(box.h) * ax.y) * box.hl + Math.abs(-Math.sin(box.h) * ax.x + Math.cos(box.h) * ax.y) * box.hw;
  let best: { nx: number; ny: number; depth: number } | undefined;
  for (const ax of axes) {
    const dist = (b.x - a.x) * ax.x + (b.y - a.y) * ax.y;
    const depth = reach(a, ax) + reach(b, ax) - Math.abs(dist);
    if (depth <= 0) return undefined;
    if (!best || depth < best.depth) best = { nx: Math.sign(dist || 1) * ax.x, ny: Math.sign(dist || 1) * ax.y, depth };
  }
  return best;
}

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
  /** The planned route: `plan[0]` is the segment after the current one. Empty when the car has no destination (it then picks turns at random). */
  plan: Step[];
  /** The junction node the car is heading for, or -1. */
  goal: number;
  x: number;
  y: number;
  heading: number;
  v: number;
  cruise: number;
  model: CarModel;
  /** Seconds spent waiting for another car; and seconds left of driving through other cars. */
  stuck: number;
  ghost: number;
  /** Seconds the player has been in the way, and seconds until the next honk. */
  blocked: number;
  honk: number;
  braking: boolean;
  dead: boolean;
  /** Knocked by the player: sliding with velocity (vx, vy) and spin `w` (rad/s) instead of driving; `rest` is seconds spent still. */
  hit: boolean;
  vx: number;
  vy: number;
  w: number;
  rest: number;
  sprite: Phaser.GameObjects.Image;
  shadow: Phaser.GameObjects.Image;
}

/** Where night lighting should put a car's lamps. */
export interface CarLights {
  x: number;
  y: number;
  angle: number;
  /** Half the car's length and width, to put the lamps at its corners. */
  hl: number;
  hw: number;
  braking: boolean;
}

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
  /** Node id of each street vertex (`vnode[street][index]`), and the node positions. */
  private readonly vnode: number[][] = [];
  private nodePos: Pt[] = [];
  /** Every directed segment, its id by `s:from:to`, and the segments that may follow it. Planning runs over these. */
  private edges: Step[] = [];
  private readonly edgeId = new Map<string, number>();
  private out: number[][] = [];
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
      if (NO_CARS.has(highway) || prop<boolean>(o.properties, 'noCars')) continue;
      this.streets.push({
        pts: o.polyline.map((p) => ({ x: o.x + p.x, y: o.y + p.y })),
        half: (prop<number>(o.properties, 'widthPx') ?? 64) / 2,
        oneway: prop<number>(o.properties, 'oneway') ?? 0,
        roundabout: !!prop<boolean>(o.properties, 'roundabout'),
        cruise: CRUISE[highway] ?? DEFAULT_CRUISE,
      });
    }
    // Junctions: streets meeting at the same vertex (OSM ways share their junction nodes; `NodeSnapper` also merges ones a pixel off).
    const snapper = new NodeSnapper();
    const at = new Map<number, { s: number; i: number }[]>();
    this.streets.forEach((st, s) => {
      this.vnode.push(st.pts.map((p, i) => {
        const n = snapper.id(p);
        at.set(n, [...(at.get(n) ?? []), { s, i }]);
        return n;
      }));
    });
    this.nodePos = snapper.pos;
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
    this.buildEdges();
    ensureCarTextures(scene);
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

  /** The segments a car may take after `cur`: straight on or onto another street at the junction, not back the way it came, one-ways respected. */
  private successors(cur: Step): Step[] {
    const st = this.streets[cur.s];
    const ahead = cur.to + (cur.to - cur.from);
    const options: Step[] = [];
    if (ahead >= 0 && ahead < st.pts.length) options.push({ s: cur.s, from: cur.to, to: ahead });
    options.push(...(this.links.get(`${cur.s}:${cur.to}`) ?? []));
    const dir = this.dirOf(cur);
    return options.filter((o) => {
      const d = this.dirOf(o);
      return d.x * dir.x + d.y * dir.y > NO_REVERSE && this.allowed(o.s, o.from, o.to);
    });
  }

  private buildEdges() {
    this.streets.forEach((st, s) => {
      for (let i = 0; i + 1 < st.pts.length; i++)
        for (const [from, to] of [[i, i + 1], [i + 1, i]]) {
          if (!this.allowed(s, from, to)) continue;
          this.edgeId.set(`${s}:${from}:${to}`, this.edges.length);
          this.edges.push({ s, from, to });
        }
    });
    this.out = this.edges.map((e) => this.successors(e).map((o) => this.edgeId.get(`${o.s}:${o.from}:${o.to}`)!));
  }

  private endNode(e: Step) {
    return this.vnode[e.s][e.to];
  }

  /**
   * The cheapest route from the end of `cur` to junction `goal` (A* over segments, so one-ways, roundabouts and the no-U-turn rule hold),
   * as the segments after `cur`. The last one must have a way on, so the car doesn't arrive at a dead end. Undefined if there is none.
   */
  private route(cur: Step, goal: number): Step[] | undefined {
    const start = this.edgeId.get(`${cur.s}:${cur.from}:${cur.to}`);
    if (start === undefined) return undefined;
    const g = this.nodePos[goal];
    const h = (e: number) => Math.hypot(this.nodePos[this.endNode(this.edges[e])].x - g.x, this.nodePos[this.endNode(this.edges[e])].y - g.y);
    const cost = new Map<number, number>([[start, 0]]);
    const prev = new Map<number, number>();
    const heap: [number, number][] = [[h(start), start]];
    const push = (f: number, e: number) => {
      heap.push([f, e]);
      let i = heap.length - 1;
      while (i > 0) {
        const par = (i - 1) >> 1;
        if (heap[par][0] <= heap[i][0]) break;
        [heap[par], heap[i]] = [heap[i], heap[par]];
        i = par;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1;
          const r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    const done = new Set<number>();
    while (heap.length) {
      const [, e] = pop();
      if (done.has(e)) continue;
      done.add(e);
      if (e !== start && this.endNode(this.edges[e]) === goal && this.out[e].length) {
        const path: Step[] = [];
        for (let k: number | undefined = e; k !== undefined && k !== start; k = prev.get(k)) path.push(this.edges[k]);
        return path.reverse();
      }
      const base = cost.get(e)!;
      for (const o of this.out[e]) {
        const c = base + this.segLen(this.edges[o]);
        if (c < (cost.get(o) ?? Infinity)) {
          cost.set(o, c);
          prev.set(o, e);
          push(c + h(o), o);
        }
      }
    }
    return undefined;
  }

  /** Gives `c` a destination some way off and the route to it, after its current segment. Leaves the plan empty if nothing is reachable. */
  private setGoal(c: Vehicle) {
    c.plan = [];
    c.goal = -1;
    const here = this.nodePos[this.endNode(c)];
    for (let k = 0, routed = 0; k < GOAL_SAMPLES && routed < GOAL_TRIES; k++) {
      const goal = Math.floor(this.rand() * this.nodePos.length);
      const d = Math.hypot(this.nodePos[goal].x - here.x, this.nodePos[goal].y - here.y);
      if (d < GOAL_MIN || d > GOAL_MAX) continue;
      routed++;
      const path = this.route(c, goal);
      if (path) {
        c.plan = path;
        c.goal = goal;
        return;
      }
    }
  }

  /** The segment to take after `cur`: the next of the car's route (planning a new one on arrival), else a random legal turn. Undefined at a one-way dead end. */
  private choose(c: Vehicle): Step | undefined {
    const from = this.endNode(c);
    if (!c.plan.length || this.vnode[c.plan[0].s][c.plan[0].from] !== from) this.setGoal(c);
    if (c.plan.length) return c.plan.shift();
    const legal = this.successors(c);
    if (!legal.length) {
      // A dead end: turn around if the street allows it.
      return this.allowed(c.s, c.to, c.from) ? { s: c.s, from: c.to, to: c.from } : undefined;
    }
    const straight = legal.find((o) => o.s === c.s);
    return straight && this.rand() < 0.6 ? straight : legal[Math.floor(this.rand() * legal.length)];
  }

  private spawn(cx: number, cy: number, minR: number, maxR: number, player: CrowdHazard, seen?: Phaser.Geom.Rectangle) {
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
      const model = pickWeighted(CAR_MODELS, this.rand());
      const c = { ...step, id: this.nextId++, t: this.rand() * this.segLen(step), model, plan: [] as Step[], goal: -1 } as Vehicle;
      const lp = this.lanePoint(c);
      // Not on top of anyone.
      if (this.cars.some((o) => Math.hypot(o.x - lp.x, o.y - lp.y) < 30) || Math.hypot(player.x - lp.x, player.y - lp.y) < 30) continue;
      if (this.track?.isSolidAt(lp.x, lp.y)) continue;
      if (seen?.contains(lp.x, lp.y)) continue; // the point along the segment can be on screen even when its node is not
      const [lo, hi] = this.streets[s].cruise;
      const paint = model.paints[Math.floor(this.rand() * model.paints.length)];
      c.next = this.choose(c);
      c.x = lp.x;
      c.y = lp.y;
      c.heading = Math.atan2(lp.dy, lp.dx);
      c.cruise = (lo + this.rand() * (hi - lo)) * model.speed;
      c.v = c.cruise * 0.7;
      c.stuck = c.ghost = c.blocked = 0;
      c.honk = 0;
      c.braking = false;
      c.dead = false;
      c.hit = false;
      c.vx = c.vy = c.w = c.rest = 0;
      c.shadow = this.scene.add.image(0, 0, paintKey(model, paint)).setScale(model.scale).setTintMode(Phaser.TintModes.FILL).setTint(PALETTE.ink).setAlpha(0.35).setDepth(9);
      c.sprite = this.scene.add.image(0, 0, paintKey(model, paint)).setScale(model.scale).setDepth(9.5);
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

  /** A car near (x, y) heading roughly the way `heading` points: a rider there should queue behind it. */
  queueAt(x: number, y: number, heading: number, r = 8): boolean {
    return this.cars.some((c) => Math.cos(c.heading - heading) > 0.5 && Math.hypot(c.x - x, c.y - y) < r + c.model.halfLen * 0.5);
  }

  /** Distance to the nearest thing ahead worth stopping for (Infinity if clear), and whether it's the player or another car. */
  private clearance(c: Vehicle, player: CrowdHazard): { d: number; player: boolean; car: boolean } {
    const fx = Math.cos(c.heading);
    const fy = Math.sin(c.heading);
    const pc = Math.cos(player.heading);
    const ps = Math.sin(player.heading);
    for (let d = c.model.halfLen + 1; d <= LOOKAHEAD + c.model.halfLen; d += 4) {
      const x = c.x + fx * d;
      const y = c.y + fy * d;
      const rx = x - player.x;
      const ry = y - player.y;
      if (!player.spec.onWater && Math.abs(rx * pc + ry * ps) < player.spec.halfLength + 2 && Math.abs(-rx * ps + ry * pc) < player.spec.halfWidth + 2)
        return { d, player: true, car: false };
      if (this.trams?.solidAt(x, y, 4)) return { d, player: false, car: false };
      if (!c.ghost) {
        // Queue behind cars going our way; at a crossing the car with the lower id goes first.
        const other = this.cars.find((o) => o !== c && !o.dead && Math.hypot(o.x - x, o.y - y) < o.model.halfLen + 1.5 && (o.hit || Math.cos(o.heading - c.heading) > 0.5 || o.id < c.id));
        if (other) return { d, player: false, car: true };
      }
      if (this.cyclists?.riders.some((r) => Math.hypot(r.x - x, r.y - y) < 8)) return { d, player: false, car: false };
      if (this.crowd?.people.some((p) => (p.state === 'cross' || p.state === 'down') && Math.hypot(p.x - x, p.y - 3 - y) < 7)) return { d, player: false, car: false };
    }
    const light = this.track?.stopSignalAhead(c.x, c.y, fx, fy, this.scene.time.now, SIGNAL_LOOKAHEAD);
    if (light !== undefined) return { d: light, player: false, car: false };
    return { d: Infinity, player: false, car: false };
  }

  update(dtMs: number, view: Phaser.Geom.Rectangle, player: Pusher, night = 0) {
    const dt = Math.min(dtMs / 1000, 1 / 20);
    const cx = view.centerX;
    const cy = view.centerY;
    const offscreen = Math.hypot(view.width, view.height) / 2 + 20;
    const target = Math.round(DAY_COUNT + (NIGHT_COUNT - DAY_COUNT) * night);
    const first = !this.filled && view.contains(player.x, player.y);
    if (first) this.filled = true;
    if (!this.filled) return;
    for (let n = 0; n < (first ? target : 1) && this.cars.length < target; n++) this.spawn(cx, cy, first ? 40 : offscreen, ACTIVE_RADIUS, player, first ? undefined : Phaser.Geom.Rectangle.Inflate(Phaser.Geom.Rectangle.Clone(view), 48, 48));

    for (let i = 0; i < this.cars.length; i++) for (let j = i + 1; j < this.cars.length; j++) this.collideCars(this.cars[i], this.cars[j]);
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      const far = Math.hypot(c.x - cx, c.y - cy) > DESPAWN_RADIUS || (this.cars.length > target + 1 && Math.hypot(c.x - cx, c.y - cy) > offscreen);
      if ((far || c.dead) && !view.contains(c.x, c.y)) {
        this.remove(i);
        continue;
      }
      this.collide(c, player);
      if (c.hit) this.slide(c, dt);
      else this.drive(c, dt, player);
      this.draw(c);
    }
  }

  /** Is any corner (or the middle) of the car on something solid: wall, water, tree, furniture, parked car? */
  private blocked(c: Vehicle): boolean {
    if (!this.track) return false;
    const cos = Math.cos(c.heading);
    const sin = Math.sin(c.heading);
    for (const [fx, fy] of [[0, 0], [c.model.halfLen, c.model.halfWid], [c.model.halfLen, -c.model.halfWid], [-c.model.halfLen, c.model.halfWid], [-c.model.halfLen, -c.model.halfWid]])
      if (this.track.isSolidAt(c.x + fx * cos - fy * sin, c.y + fx * sin + fy * cos)) return true;
    return false;
  }

  /** A car starts sliding, and honks if it hasn't just done so. */
  private knock(c: Vehicle) {
    if (c.hit) return;
    c.hit = true;
    c.braking = true;
    if (c.honk <= 0) {
      c.honk = HONK_COOLDOWN;
      this.say(c, 'TUUT!');
      this.onHonk?.(c.x, c.y);
    }
  }

  private velocityOf(c: Vehicle): Pt {
    return c.hit ? { x: c.vx, y: c.vy } : { x: Math.cos(c.heading) * c.v, y: Math.sin(c.heading) * c.v };
  }

  /** Two cars touching when one of them is sliding: push them apart by weight and share the momentum, so a knocked car shoves the one it hits. */
  private collideCars(a: Vehicle, b: Vehicle) {
    if (a.dead || b.dead || (!a.hit && !b.hit)) return;
    if (Math.hypot(a.x - b.x, a.y - b.y) > a.model.halfLen + b.model.halfLen) return;
    const hit = boxOverlap({ x: a.x, y: a.y, h: a.heading, hl: a.model.halfLen, hw: a.model.halfWid }, { x: b.x, y: b.y, h: b.heading, hl: b.model.halfLen, hw: b.model.halfWid });
    if (!hit) return;
    const { nx, ny, depth } = hit;
    const ma = a.model.mass;
    const mb = b.model.mass;
    // The lighter car gives way more; a car that can't move (wall behind it) stays and the other takes the overlap.
    for (const [c, k, sign] of [[a, mb / (ma + mb), -1], [b, ma / (ma + mb), 1]] as const) {
      const ox = c.x;
      const oy = c.y;
      c.x += nx * depth * k * sign;
      c.y += ny * depth * k * sign;
      if (this.blocked(c)) {
        c.x = ox;
        c.y = oy;
      }
    }
    const va = this.velocityOf(a);
    const vb = this.velocityOf(b);
    const rel = (vb.x - va.x) * nx + (vb.y - va.y) * ny;
    if (rel >= 0) return;
    const j = (-(1 + RESTITUTION) * rel) / (1 / ma + 1 / mb);
    // Each car is knocked unless it was only brushed (and wasn't sliding already).
    for (const [c, v, m, sign, other] of [[a, va, ma, -1, b], [b, vb, mb, 1, a]] as const) {
      if (!c.hit && -rel < GENTLE_HIT) continue;
      this.knock(c);
      c.vx = v.x + (sign * j * nx) / m;
      c.vy = v.y + (sign * j * ny) / m;
      const rx = (other.x - c.x) * 0.5;
      const ry = (other.y - c.y) * 0.5;
      // Torque of the force on c at the contact point (the force on a is -j·n, on b +j·n).
      c.w = Phaser.Math.Clamp(c.w + ((rx * sign * j * ny - ry * sign * j * nx) * SPIN_GAIN) / m, -MAX_SPIN, MAX_SPIN);
      c.rest = 0;
    }
  }

  /** The player's vehicle against a car: push the car out of the way, and when it was hit hard enough share the momentum (the car is knocked). */
  private collide(c: Vehicle, p: Pusher) {
    if (p.spec.onWater || c.dead) return;
    const hit = boxOverlap({ x: p.x, y: p.y, h: p.heading, hl: p.spec.halfLength, hw: p.spec.halfWidth }, { x: c.x, y: c.y, h: c.heading, hl: c.model.halfLen, hw: c.model.halfWid });
    if (!hit) return;
    const { nx, ny, depth } = hit;
    const cvx = c.hit ? c.vx : Math.cos(c.heading) * c.v;
    const cvy = c.hit ? c.vy : Math.sin(c.heading) * c.v;
    const rel = (cvx - p.vx) * nx + (cvy - p.vy) * ny;
    // Push the car clear; if it has nowhere to go (a wall behind it), the player gives way instead.
    const ox = c.x;
    const oy = c.y;
    c.x += nx * depth;
    c.y += ny * depth;
    if (this.blocked(c)) {
      c.x = ox;
      c.y = oy;
      p.x -= nx * depth;
      p.y -= ny * depth;
    }
    if (rel >= 0 || (rel > -GENTLE_HIT && !c.hit)) return;
    const mass = MASS[p.spec.id ?? 'car'] ?? 1;
    const j = (-(1 + RESTITUTION) * rel) / (1 / mass + 1 / c.model.mass);
    this.knock(c);
    c.vx = cvx + (j * nx) / c.model.mass;
    c.vy = cvy + (j * ny) / c.model.mass;
    p.vx -= (j * nx) / mass;
    p.vy -= (j * ny) / mass;
    // A hit off the middle of the car spins it.
    const rx = (p.x - c.x) * 0.5;
    const ry = (p.y - c.y) * 0.5;
    c.w = Phaser.Math.Clamp(c.w + ((rx * j * ny - ry * j * nx) * SPIN_GAIN) / c.model.mass, -MAX_SPIN, MAX_SPIN);
    c.rest = 0;
    if (p.impact !== undefined) p.impact = Math.max(p.impact, -rel);
  }

  /** A knocked car coasting to a stop, bouncing off whatever it hits; then it rejoins the road. */
  private slide(c: Vehicle, dt: number) {
    c.vx *= Math.exp(-SLIDE_FRICTION * dt);
    c.vy *= Math.exp(-SLIDE_FRICTION * dt);
    c.w *= Math.exp(-SPIN_FRICTION * dt);
    const ox = c.x;
    const oy = c.y;
    const oh = c.heading;
    c.x += c.vx * dt;
    if (this.blocked(c)) {
      c.x = ox;
      c.vx *= -WALL_BOUNCE;
    }
    c.y += c.vy * dt;
    if (this.blocked(c)) {
      c.y = oy;
      c.vy *= -WALL_BOUNCE;
    }
    c.heading += c.w * dt;
    if (this.blocked(c)) {
      c.heading = oh;
      c.w *= -WALL_BOUNCE;
    }
    const still = Math.hypot(c.vx, c.vy) < 4 && Math.abs(c.w) < 0.5;
    c.rest = still ? c.rest + dt : 0;
    if (c.rest > REST_TIME) this.rejoin(c);
  }

  /** Back onto the nearest street, facing the way it points most along (and may be driven); a car that ended up too far from any street is removed. */
  private rejoin(c: Vehicle) {
    let best: { s: number; i: number; t: number; d: number } | undefined;
    this.streets.forEach((st, s) => {
      for (let i = 0; i + 1 < st.pts.length; i++) {
        const a = st.pts[i];
        const b = st.pts[i + 1];
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const t = Phaser.Math.Clamp(((c.x - a.x) * (b.x - a.x) + (c.y - a.y) * (b.y - a.y)) / len, 0, len);
        const d = Math.hypot(a.x + ((b.x - a.x) * t) / len - c.x, a.y + ((b.y - a.y) * t) / len - c.y);
        if (!best || d < best.d) best = { s, i, t, d };
      }
    });
    if (!best || best.d > REJOIN_REACH) {
      c.dead = true;
      c.hit = false;
      return;
    }
    const along = (from: number, to: number) => {
      const p = this.streets[best!.s].pts;
      return ((p[to].x - p[from].x) * Math.cos(c.heading) + (p[to].y - p[from].y) * Math.sin(c.heading)) / (Math.hypot(p[to].x - p[from].x, p[to].y - p[from].y) || 1);
    };
    const dirs = [{ from: best.i, to: best.i + 1 }, { from: best.i + 1, to: best.i }].filter((d) => this.allowed(best!.s, d.from, d.to));
    if (!dirs.length) {
      c.dead = true;
      c.hit = false;
      return;
    }
    const pick = dirs.sort((a, b) => along(b.from, b.to) - along(a.from, a.to))[0];
    c.s = best.s;
    c.from = pick.from;
    c.to = pick.to;
    c.t = pick.from === best.i ? best.t : this.segLen(c) - best.t;
    c.plan = [];
    c.next = this.choose(c);
    c.hit = false;
    c.v = 0;
    c.vx = c.vy = c.w = c.rest = c.stuck = 0;
    c.ghost = GHOST_TIME;
  }

  private drive(c: Vehicle, dt: number, player: CrowdHazard) {
    if (c.dead) {
      c.v = 0;
      c.braking = true;
      return;
    }
    c.honk -= dt;
    c.ghost = Math.max(0, c.ghost - dt);
    const ahead = this.clearance(c, player);
    let vMax = Math.min(c.cruise, Math.max(0, ahead.d - c.model.halfLen - STOP_GAP) * 2.5);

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
    return this.cars.map((c) => ({ x: c.x, y: c.y, angle: c.heading, hl: c.model.halfLen, hw: c.model.halfWid, braking: c.braking }));
  }

  destroy() {
    for (let i = this.cars.length - 1; i >= 0; i--) this.remove(i);
  }
}
