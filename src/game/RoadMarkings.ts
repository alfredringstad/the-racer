import Phaser from 'phaser';
import { PALETTE, hex } from './palette';
import { roadPixel } from './tiles';
import { ShapeIndex, areasOfMap, islandsOfMap, shapesOfMap } from './ShapeIndex';
import { prop, type TiledMap } from './TrackMap';
import { drawDashed, drawLine, fillPolygon, thickSegment, type Plot, type Pt } from './polyline';

type Mark =
  | { kind: 'line'; points: Pt[]; dash: number; gap: number; style: string }
  | { kind: 'stop'; points: Pt[]; width: number }
  | { kind: 'giveway'; points: Pt[]; towards: Pt }
  | { kind: 'zebra'; points: Pt[]; depth: number }
  | { kind: 'arrow'; at: Pt; angle: number; turn: string }
  | { kind: 'slots'; points: Pt[]; depth: number; pitch: number };

/** Paint is slightly see-through so the road texture shows through like worn paint. */
const PAINT_ALPHA = 0.85;
const ZEBRA_STRIPE = 4; // px stripe and gap (≈ 0.55 m)
const TOOTH_SPACING = 7;

/**
 * Painted road markings from the map's `markings` object layer, drawn as crisp pixels into a
 * canvas per map chunk (like the tram rails), so they follow diagonal and curved roads.
 */
export class RoadMarkings {
  private readonly marks: { mark: Mark; bounds: Phaser.Geom.Rectangle }[] = [];
  private readonly onRoad: (x: number, y: number) => boolean;
  private readonly shapes: ShapeIndex;

  constructor(map: TiledMap) {
    const ground = map.layers.find((l) => l.name === 'ground')?.data ?? [];
    const idAt = (c: number, r: number) => (c < 0 || r < 0 || c >= map.width || r >= map.height ? undefined : ground[r * map.width + c] - 1);
    this.shapes = new ShapeIndex(shapesOfMap(map).filter((sh) => sh.kind !== 'lane' && sh.kind !== 'walkway' && sh.kind !== 'gravel' && sh.kind !== 'footway' && sh.kind !== 'steps' && sh.kind !== 'boardwalk'), islandsOfMap(map), areasOfMap(map));
    const shapes = this.shapes;
    this.onRoad = (x, y) => roadPixel(idAt, x, y) || shapes.contains(x, y);
    for (const o of map.layers.find((l) => l.name === 'markings')?.objects ?? []) {
      const pts = (o.polyline ?? []).map((p) => ({ x: o.x + p.x, y: o.y + p.y }));
      let mark: Mark | undefined;
      if (o.type === 'line' && pts.length > 1)
        mark = { kind: 'line', points: pts, dash: prop<number>(o.properties, 'dash') ?? 0, gap: prop<number>(o.properties, 'gap') ?? 0, style: prop<string>(o.properties, 'style') ?? 'lane' };
      else if (o.type === 'stop' && pts.length > 1) mark = { kind: 'stop', points: pts, width: prop<number>(o.properties, 'width') ?? 3 };
      else if (o.type === 'giveway' && pts.length > 1)
        mark = { kind: 'giveway', points: pts, towards: { x: prop<number>(o.properties, 'towardsX') ?? 0, y: prop<number>(o.properties, 'towardsY') ?? -1 } };
      else if (o.type === 'zebra' && pts.length > 1) mark = { kind: 'zebra', points: pts, depth: prop<number>(o.properties, 'depth') ?? 20 };
      else if (o.type === 'slots' && pts.length > 1)
        mark = { kind: 'slots', points: pts, depth: prop<number>(o.properties, 'depth') ?? 21, pitch: prop<number>(o.properties, 'pitch') ?? 14 };
      else if (o.type === 'arrow')
        mark = { kind: 'arrow', at: { x: o.x, y: o.y }, angle: Phaser.Math.DegToRad((o as { rotation?: number }).rotation ?? 0), turn: prop<string>(o.properties, 'turn') ?? 'through' };
      if (!mark) continue;
      const all = mark.kind === 'arrow' ? [mark.at] : mark.points;
      const pad = mark.kind === 'arrow' ? 20 : mark.kind === 'zebra' || mark.kind === 'slots' ? Math.abs(mark.depth) : 6;
      const xs = all.map((p) => p.x);
      const ys = all.map((p) => p.y);
      const bounds = new Phaser.Geom.Rectangle(Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + pad * 2, Math.max(...ys) - Math.min(...ys) + pad * 2);
      this.marks.push({ mark, bounds });
    }
  }

  get count() {
    return this.marks.length;
  }

  /** Draws the markings crossing a chunk into a canvas texture; undefined if there are none. */
  drawChunk(scene: Phaser.Scene, key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    const area = new Phaser.Geom.Rectangle(x0, y0, w, h);
    const marks = this.marks.filter((m) => Phaser.Geom.Intersects.RectangleToRectangle(m.bounds, area)).map((m) => m.mark);
    if (!marks.length) return undefined;
    const tex = scene.textures.createCanvas(key, w, h)!;
    const ctx = tex.context;
    ctx.globalAlpha = PAINT_ALPHA;
    ctx.fillStyle = hex(PALETTE.paint);
    // Each pixel painted at most once, so overlapping shapes don't build up alpha.
    const painted = new Uint8Array(w * h);
    const plot: Plot = (x, y) => {
      const px = Math.round(x - x0);
      const py = Math.round(y - y0);
      if (px < 0 || py < 0 || px >= w || py >= h || painted[py * w + px]) return;
      painted[py * w + px] = 1;
      ctx.fillRect(px, py, 1, 1);
    };
    // Zebra stripes are clipped to the road, so they never spill onto a sidewalk (diagonal curbs included).
    const onRoad = this.onRoad;
    const roadOnly: Plot = (x, y) => onRoad(Math.round(x - x0) + x0 + 0.5, Math.round(y - y0) + y0 + 0.5) && plot(x, y);
    // Nothing is painted on a splitter island.
    const shapes = this.shapes;
    const offIsland: Plot = (x, y) => !shapes.inIsland(Math.round(x - x0) + x0 + 0.5, Math.round(y - y0) + y0 + 0.5) && plot(x, y);
    const fits = (x: number, y: number) => onRoad(x, y) && !shapes.inIsland(x, y);
    for (const m of marks) drawMark(m, m.kind === 'zebra' ? roadOnly : offIsland, fits);
    tex.refresh();
    return scene.add.image(x0, y0, key).setOrigin(0).setDepth(0.5);
  }
}

/** A row of filled squares (`size` px) along a line, `gap` apart, centred on it (a Swedish bike crossing). A square that doesn't fit on the road (`fits`) is left out. */
function drawSquares(pts: Pt[], size: number, gap: number, plot: Plot, fits: (x: number, y: number) => boolean) {
  const lens: number[] = [0];
  for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const len = lens[lens.length - 1];
  if (len < size) return;
  const n = Math.floor((len + gap) / (size + gap));
  const start = (len - (n * size + (n - 1) * gap)) / 2;
  /** Point and unit direction at arc length s. */
  const at = (s: number) => {
    let i = 1;
    while (i < pts.length - 1 && lens[i] < s) i++;
    const l = lens[i] - lens[i - 1] || 1;
    const u = (s - lens[i - 1]) / l;
    return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * u, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * u, dx: (pts[i].x - pts[i - 1].x) / l, dy: (pts[i].y - pts[i - 1].y) / l };
  };
  for (let i = 0; i < n; i++) {
    const s = start + i * (size + gap);
    const c = at(s + size / 2);
    const hx = c.dx * (size / 2);
    const hy = c.dy * (size / 2);
    const nx = -c.dy * (size / 2);
    const ny = c.dx * (size / 2);
    const corners = [
      { x: c.x - hx - nx, y: c.y - hy - ny },
      { x: c.x + hx - nx, y: c.y + hy - ny },
      { x: c.x + hx + nx, y: c.y + hy + ny },
      { x: c.x - hx + nx, y: c.y - hy + ny },
    ];
    if (![c, ...corners].every((p) => fits(p.x, p.y))) continue;
    fillPolygon(corners, plot);
  }
}

function drawMark(m: Mark, plot: Plot, fits: (x: number, y: number) => boolean) {
  switch (m.kind) {
    case 'line':
      if (m.style === 'crossing') drawSquares(m.points, m.dash, m.gap, plot, fits);
      else drawDashed(m.points, m.dash, m.gap, plot);
      break;
    case 'stop':
      fillPolygon(thickSegment(m.points[0], m.points[1], m.width), plot);
      break;
    case 'giveway': {
      // Row of triangles ("shark teeth") pointing at the traffic that has to give way.
      const [a, b] = m.points;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      for (let s = TOOTH_SPACING / 2; s < len - 2; s += TOOTH_SPACING) {
        const c = { x: a.x + ux * s, y: a.y + uy * s };
        fillPolygon(
          [
            { x: c.x - ux * 2.5, y: c.y - uy * 2.5 },
            { x: c.x + ux * 2.5, y: c.y + uy * 2.5 },
            { x: c.x + m.towards.x * 5, y: c.y + m.towards.y * 5 },
          ],
          plot,
        );
      }
      break;
    }
    case 'zebra': {
      // Stripes run along the road (perpendicular to a→b), repeated across its width.
      const [a, b] = m.points;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      const nx = -uy * (m.depth / 2);
      const ny = ux * (m.depth / 2);
      for (let s = 1; s + ZEBRA_STRIPE <= len; s += ZEBRA_STRIPE * 2) {
        const p = { x: a.x + ux * s, y: a.y + uy * s };
        const q = { x: p.x + ux * ZEBRA_STRIPE, y: p.y + uy * ZEBRA_STRIPE };
        fillPolygon(
          [
            { x: p.x + nx, y: p.y + ny },
            { x: q.x + nx, y: q.y + ny },
            { x: q.x - nx, y: q.y - ny },
            { x: p.x - nx, y: p.y - ny },
          ],
          plot,
        );
      }
      break;
    }
    case 'slots': {
      // Back line a→b, with a divider every `pitch` px (and at both ends) reaching `depth` px along the normal.
      const [a, b] = m.points;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      const nx = -uy * m.depth;
      const ny = ux * m.depth;
      drawLine(a.x, a.y, b.x, b.y, plot);
      for (let s = 0; s <= len + 0.5; s += m.pitch) drawLine(a.x + ux * s, a.y + uy * s, a.x + ux * s + nx, a.y + uy * s + ny, plot);
      break;
    }
    case 'arrow':
      drawArrow(m.at, m.angle, m.turn, plot);
      break;
  }
}

/** Branch directions in arrow space (x = direction of travel, y = to the driver's right). */
const BRANCH: Record<string, Pt> = {
  through: { x: 1, y: 0 },
  left: { x: 0.25, y: -1 },
  right: { x: 0.25, y: 1 },
  slight_left: { x: 1, y: -0.55 },
  slight_right: { x: 1, y: 0.55 },
  sharp_left: { x: -0.4, y: -1 },
  sharp_right: { x: -0.4, y: 1 },
};

/** Lane arrow: a stem with one branch + arrowhead per turn in `turn` (e.g. "through;right"). */
function drawArrow(at: Pt, angle: number, turn: string, plot: Plot) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const world = (x: number, y: number): Pt => ({ x: at.x + x * c - y * s, y: at.y + x * s + y * c });
  const band = (ax: number, ay: number, bx: number, by: number) => fillPolygon(thickSegment(world(ax, ay), world(bx, by), 2), plot);
  const STEM = 14;
  band(-STEM, 0, 0, 0);
  for (const token of turn.split(';')) {
    const dir = BRANCH[token];
    if (!dir) continue;
    const len = Math.hypot(dir.x, dir.y);
    const ux = dir.x / len;
    const uy = dir.y / len;
    const reach = dir.x === 1 && dir.y === 0 ? 4 : 7;
    const tx = ux * reach;
    const ty = uy * reach;
    band(0, 0, tx, ty);
    // Arrowhead: a triangle 7 px long, 9 px wide at its base.
    fillPolygon([world(tx - uy * 4.5, ty + ux * 4.5), world(tx + ux * 7, ty + uy * 7), world(tx + uy * 4.5, ty - ux * 4.5)], plot);
  }
}
