/**
 * Vector road shapes (bike lanes and roads at an angle to the tile grid): polylines with a width, rendered by
 * VectorOverlay and tested here for containment, so physics, markings and the editor can ask "is this pixel on one?".
 */
export interface ShapeSource {
  kind: string;
  /** Half the stroke width, px. */
  half: number;
  bridge?: boolean;
  flatStart?: boolean;
  flatEnd?: boolean;
  /** Absolute map-pixel points. */
  points: { x: number; y: number }[];
}

export interface Segment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  half: number;
  kind: string;
  /** An oblique bridge: its deck is drawn over water. */
  bridge?: boolean;
  /** Half-planes cutting the stroke square at a flat end: points with (p - (x, y)) · (nx, ny) > 0 are outside. */
  clips?: { x: number; y: number; nx: number; ny: number }[];
}

const CELL = 128;

export function segmentDist(s: Segment, x: number, y: number) {
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  if (s.clips) for (const c of s.clips) if ((x - c.x) * c.nx + (y - c.y) * c.ny > 0) return Infinity;
  const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (y - s.ay) * dy) / (dx * dx + dy * dy || 1e-9)));
  return Math.hypot(x - s.ax - t * dx, y - s.ay - t * dy);
}

/** A splitter island: a small polygon carved out of the road shapes (map px). */
export interface Island {
  points: { x: number; y: number }[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function pointInPolygon(pts: { x: number; y: number }[], x: number, y: number) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++)
    if (pts[i].y > y !== pts[j].y > y && x < ((pts[j].x - pts[i].x) * (y - pts[i].y)) / (pts[j].y - pts[i].y) + pts[i].x) inside = !inside;
  return inside;
}

export class ShapeIndex {
  readonly segments: Segment[] = [];
  readonly islands: Island[];
  private readonly buckets = new Map<string, number[]>();

  constructor(shapes: ShapeSource[], islands: { x: number; y: number }[][] = []) {
    this.islands = islands.map((points) => ({
      points,
      minX: Math.min(...points.map((p) => p.x)),
      minY: Math.min(...points.map((p) => p.y)),
      maxX: Math.max(...points.map((p) => p.x)),
      maxY: Math.max(...points.map((p) => p.y)),
    }));
    for (const sh of shapes) {
      const pts = sh.points;
      const clips: { x: number; y: number; nx: number; ny: number }[] = [];
      const out = (a: { x: number; y: number }, b: { x: number; y: number }) => {
        const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        return { x: b.x, y: b.y, nx: (b.x - a.x) / l, ny: (b.y - a.y) / l };
      };
      if (sh.flatStart && pts.length > 1) clips.push(out(pts[1], pts[0]));
      if (sh.flatEnd && pts.length > 1) clips.push(out(pts[pts.length - 2], pts[pts.length - 1]));
      for (let i = 1; i < sh.points.length; i++) {
        const seg: Segment = { ax: sh.points[i - 1].x, ay: sh.points[i - 1].y, bx: sh.points[i].x, by: sh.points[i].y, half: sh.half, kind: sh.kind };
        if (clips.length) seg.clips = clips;
        if (sh.bridge) seg.bridge = true;
        const id = this.segments.push(seg) - 1;
        for (let cy = Math.floor((Math.min(seg.ay, seg.by) - seg.half) / CELL); cy <= Math.floor((Math.max(seg.ay, seg.by) + seg.half) / CELL); cy++)
          for (let cx = Math.floor((Math.min(seg.ax, seg.bx) - seg.half) / CELL); cx <= Math.floor((Math.max(seg.ax, seg.bx) + seg.half) / CELL); cx++) {
            const k = `${cx},${cy}`;
            if (!this.buckets.has(k)) this.buckets.set(k, []);
            this.buckets.get(k)!.push(id);
          }
      }
    }
  }

  get any() {
    return this.segments.length > 0;
  }

  /** Segments whose bucket cells touch the rectangle (a superset of those that reach it). */
  near(x0: number, y0: number, x1: number, y1: number): Set<number> {
    const ids = new Set<number>();
    for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++)
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) for (const i of this.buckets.get(`${cx},${cy}`) ?? []) ids.add(i);
    return ids;
  }

  /** Whether the point is on a splitter island (paving, not road). */
  inIsland(x: number, y: number) {
    for (const i of this.islands) if (x >= i.minX && x <= i.maxX && y >= i.minY && y <= i.maxY && pointInPolygon(i.points, x, y)) return true;
    return false;
  }

  /** Kind of the shape covering the point, if any; where several do, asphalt wins over cobble over lane. Islands are not covered. */
  kindAt(x: number, y: number): string | undefined {
    if (this.islands.length && this.inIsland(x, y)) return undefined;
    let best: string | undefined;
    for (const i of this.buckets.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? []) {
      const s = this.segments[i];
      if (segmentDist(s, x, y) > s.half) continue;
      if (s.kind === 'asphalt') return s.kind;
      if (!best || (best === 'lane' && s.kind === 'cobble')) best = s.kind;
    }
    return best;
  }

  /** Whether the point is on the deck of an oblique bridge. */
  bridgeAt(x: number, y: number): boolean {
    if (this.islands.length && this.inIsland(x, y)) return false;
    for (const i of this.buckets.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? []) {
      const s = this.segments[i];
      if (s.bridge && segmentDist(s, x, y) <= s.half) return true;
    }
    return false;
  }

  contains(x: number, y: number) {
    return this.kindAt(x, y) !== undefined;
  }
}

/** Shapes from a Tiled map's `lanes` (kind `lane`) and `roadshapes` (kind from the `kind` property) object layers. */
export function shapesOfMap(map: { layers: { name: string; objects?: { x: number; y: number; polyline?: { x: number; y: number }[]; properties?: { name: string; value: unknown }[] }[] }[] }): ShapeSource[] {
  const out: ShapeSource[] = [];
  for (const [layer, fixedKind] of [['lanes', 'lane'], ['roadshapes', undefined]] as const)
    for (const o of map.layers.find((l) => l.name === layer)?.objects ?? []) {
      if (!o.polyline) continue;
      const prop = (n: string) => o.properties?.find((p) => p.name === n)?.value;
      out.push({
        kind: fixedKind ?? (prop('kind') as string | undefined) ?? 'asphalt',
        half: ((prop('widthPx') as number | undefined) ?? 32) / 2,
        points: o.polyline.map((p) => ({ x: o.x + p.x, y: o.y + p.y })),
        bridge: !!prop('bridge'),
        flatStart: !!prop('flatStart'),
        flatEnd: !!prop('flatEnd'),
      });
    }
  return out;
}

/** Splitter island polygons from a Tiled map's `islands` object layer. */
export function islandsOfMap(map: { layers: { name: string; objects?: { x: number; y: number; polygon?: { x: number; y: number }[] }[] }[] }): { x: number; y: number }[][] {
  return (map.layers.find((l) => l.name === 'islands')?.objects ?? []).filter((o) => o.polygon).map((o) => o.polygon!.map((p) => ({ x: o.x + p.x, y: o.y + p.y })));
}
