import Phaser from 'phaser';
import { PALETTE, hex } from './palette';
import { prop, type TiledMap } from './TrackMap';

type Pt = { x: number; y: number };

interface Barrier {
  kind: string;
  /** One point for bollards, blocks and point gates; the polyline otherwise. */
  points: Pt[];
  bounds: Phaser.Geom.Rectangle;
}

/**
 * Half-width (px) of the solid band along a line, or the radius around a point, by kind. Gates are drawn but open: nothing blocks.
 * A vehicle at top speed moves less than a band's width per frame, so the point probes don't tunnel through (except on lag spikes).
 */
const SOLID_RADIUS: Record<string, number> = { fence: 2.5, wall: 2.5, retaining_wall: 2.5, hedge: 3, guard_rail: 2.5, bollard: 3, block: 4 };
/** Cell size of the lookup grid, px. */
const CELL = 32;
const DEPTH = 0.4;
const PAD = 8;

export interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  r: number;
}

/** Thick segments (a point is a zero-length one) in a grid of CELL px cells; `hit` says whether a point lies within one. */
export class SegmentGrid {
  private readonly cells = new Map<number, Seg[]>();

  add(seg: Seg) {
    const { ax, ay, bx, by, r } = seg;
    for (let cy = Math.floor((Math.min(ay, by) - r) / CELL); cy <= Math.floor((Math.max(ay, by) + r) / CELL); cy++)
      for (let cx = Math.floor((Math.min(ax, bx) - r) / CELL); cx <= Math.floor((Math.max(ax, bx) + r) / CELL); cx++) {
        const k = cy * 100000 + cx;
        (this.cells.get(k) ?? this.cells.set(k, []).get(k)!).push(seg);
      }
  }

  get size() {
    return this.cells.size;
  }

  hit(x: number, y: number): boolean {
    const segs = this.cells.get(Math.floor(y / CELL) * 100000 + Math.floor(x / CELL));
    if (!segs) return false;
    for (const s of segs) {
      const dx = s.bx - s.ax;
      const dy = s.by - s.ay;
      const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (y - s.ay) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(x - (s.ax + t * dx), y - (s.ay + t * dy)) <= s.r) return true;
    }
    return false;
  }
}

/**
 * Fences, walls, hedges, rails, bollards and blocks from the map's `barriers` layer (OSM `barrier=*`, cut to open ground by fetch-map).
 * Drawn per chunk into a canvas; thin lines are solid for every mover through `solidAt` (TrackMap.isSolidAt). Gates are drawn, not solid.
 */
export class Barriers {
  private readonly barriers: Barrier[] = [];
  private readonly solid = new SegmentGrid();

  constructor(map: TiledMap) {
    for (const o of map.layers.find((l) => l.name === 'barriers')?.objects ?? []) {
      const kind = prop<string>(o.properties, 'kind');
      if (!kind) continue;
      const points = o.polyline ? o.polyline.map((p) => ({ x: o.x + p.x, y: o.y + p.y })) : [{ x: o.x, y: o.y }];
      const xs = points.map((p) => p.x);
      const ys = points.map((p) => p.y);
      this.barriers.push({ kind, points, bounds: new Phaser.Geom.Rectangle(Math.min(...xs) - PAD, Math.min(...ys) - PAD, Math.max(...xs) - Math.min(...xs) + PAD * 2, Math.max(...ys) - Math.min(...ys) + PAD * 2) });
      const r = SOLID_RADIUS[kind];
      if (r === undefined) continue;
      for (let i = 0; i < Math.max(1, points.length - 1); i++) {
        const [a, b] = [points[i], points[Math.min(i + 1, points.length - 1)]];
        this.solid.add({ ax: a.x, ay: a.y, bx: b.x, by: b.y, r });
      }
    }
  }

  get any() {
    return this.solid.size > 0;
  }

  /** Whether a point is within a barrier's solid band. */
  solidAt(x: number, y: number): boolean {
    return this.solid.hit(x, y);
  }

  drawChunk(scene: Phaser.Scene, key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    const area = new Phaser.Geom.Rectangle(x0, y0, w, h);
    const here = this.barriers.filter((b) => Phaser.Geom.Intersects.RectangleToRectangle(b.bounds, area));
    if (!here.length) return undefined;
    const tex = scene.textures.createCanvas(key, w, h)!;
    const ctx = tex.context;
    const px = (x: number, y: number, c: number, wd = 1, ht = 1, alpha = 1) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = hex(c);
      ctx.fillRect(Math.round(x - x0), Math.round(y - y0), wd, ht);
    };
    for (const b of here) drawBarrier(b, px);
    ctx.globalAlpha = 1;
    tex.refresh();
    return scene.add.image(x0, y0, key).setOrigin(0).setDepth(DEPTH);
  }
}

type Px = (x: number, y: number, colour: number, w?: number, h?: number, alpha?: number) => void;

/** Visits the pixels along a polyline, one per px of length: (x, y, distance along, unit direction). */
function walk(pts: Pt[], visit: (x: number, y: number, s: number, dx: number, dy: number) => void) {
  let s = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = [pts[i], pts[i + 1]];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const [dx, dy] = len ? [(b.x - a.x) / len, (b.y - a.y) / len] : [1, 0];
    for (let t = 0; t < len; t++) visit(a.x + dx * t, a.y + dy * t, s + t, dx, dy);
    s += len;
  }
}

const noise = (x: number, y: number) => {
  let h = (Math.round(x) * 374761393 + Math.round(y) * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};

function drawBarrier(b: Barrier, px: Px) {
  const P = PALETTE;
  const [p0] = b.points;
  switch (b.kind) {
    case 'wall':
    case 'retaining_wall': {
      const face = b.kind === 'wall' ? P.stoneDark : P.pavingDark;
      walk(b.points, (x, y) => {
        px(x, y + 4, P.shadow, 1, 1, 0.35);
        px(x, y + 1, face, 1, 3);
      });
      walk(b.points, (x, y, _s, dx, dy) => {
        px(x, y, b.kind === 'wall' ? P.paving : P.stone);
        if (Math.abs(dy) > Math.abs(dx)) px(x + 1, y, face); // a wall running north-south shows its east side
      });
      break;
    }
    case 'fence':
      walk(b.points, (x, y, s) => {
        px(x, y, P.shadow);
        px(x, y + 3, P.shadow, 1, 1, 0.5);
        if (Math.floor(s) % 4 === 0) px(x, y, P.ink, 1, 4);
      });
      break;
    case 'guard_rail':
      walk(b.points, (x, y, s) => {
        px(x, y, P.paving);
        px(x, y + 1, P.stoneDark);
        if (Math.floor(s) % 6 === 0) px(x, y + 2, P.ink, 1, 2);
      });
      break;
    case 'hedge':
      walk(b.points, (x, y) => px(x - 1, y, P.lindenDark, 3, 2));
      walk(b.points, (x, y) => px(x - 1, y - 2, noise(x, y) < 0.3 ? P.lindenLight : P.lindenDark, 3, 2));
      break;
    case 'gate':
      if (b.points.length === 1) {
        // A gate on a single node: two posts and the leaf swung open beside one of them.
        px(p0.x - 4, p0.y - 3, P.woodDark, 2, 5);
        px(p0.x + 3, p0.y - 3, P.woodDark, 2, 5);
        px(p0.x - 4, p0.y + 2, P.wood, 1, 4);
      } else {
        walk(b.points, (x, y, s) => Math.floor(s / 2) % 2 === 0 && px(x, y, P.wood));
        for (const e of [b.points[0], b.points[b.points.length - 1]]) px(e.x - 1, e.y - 2, P.woodDark, 2, 4);
      }
      break;
    case 'bollard':
      px(p0.x - 1, p0.y, P.shadow, 3, 1, 0.5);
      px(p0.x - 1, p0.y - 3, P.stone, 3, 3);
      px(p0.x - 1, p0.y - 3, P.uiText, 3, 1);
      break;
    case 'block':
      px(p0.x - 3, p0.y + 1, P.shadow, 7, 1, 0.5);
      px(p0.x - 3, p0.y - 3, P.stone, 6, 4);
      px(p0.x - 3, p0.y - 3, P.paving, 6, 1);
      px(p0.x - 3, p0.y, P.stoneDark, 6, 1);
      break;
  }
}
