
/** SurfaceField fills concave gaps narrower than 2 × this (px) between road shapes (a morphological closing). Here so scripts can use it without Phaser. */
export const CLOSE_RADIUS = 7;

/**
 * Vector road shapes (bike lanes and roads at an angle to the tile grid): polylines with a width, rendered by
 * VectorOverlay and tested here for containment, so physics, markings and the editor can ask "is this pixel on one?".
 */
export interface ShapeSource {
  kind: string;
  /** Half the stroke width, px. */
  half: number;
  bridge?: boolean;
  /** A bike lane drawn on top of the road it lies in (squeezed against a building). */
  raised?: boolean;
  flatStart?: boolean;
  flatEnd?: boolean;
  /** Outward normals of the flat ends where they are not square to the stroke. */
  startNormal?: { x: number; y: number };
  endNormal?: { x: number; y: number };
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
  /** Drawn over the roads it lies in, not under them. */
  raised?: boolean;
  /** Half-planes cutting the stroke square at a flat end: points with (p - (x, y)) · (nx, ny) > 0 are outside. */
  clips?: { x: number; y: number; nx: number; ny: number }[];
}

const CELL = 128;
/** Which kind wins where shapes overlap. */
const RANK = (kind: string) => (kind === 'asphalt' ? 6 : kind === 'cobble' ? 5 : kind === 'lane' ? 4 : kind === 'gravel' ? 3 : kind === 'footway' || kind === 'steps' || kind === 'boardwalk' ? 2 : 1);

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

/** A square or car park: one or more rings (outer boundary plus holes, even-odd) of one kind, absolute map px. */
export interface AreaSource {
  kind: string;
  rings: { x: number; y: number }[][];
}

export interface Area {
  kind: string;
  /** Flat x0, y0, x1, y1 per edge. */
  edges: number[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Even-odd scanline fill of the area inside the window [x0, x0 + w) × [y0, y0 + h): calls `set(x, y)` (window-relative) for every pixel centre inside. */
export function fillArea(area: Area, x0: number, y0: number, w: number, h: number, set: (x: number, y: number) => void) {
  const rows = [Math.max(0, Math.floor(area.minY - y0)), Math.min(h - 1, Math.ceil(area.maxY - y0))];
  const edges: number[] = [];
  for (let i = 0; i < area.edges.length; i += 4) {
    const lo = Math.min(area.edges[i + 1], area.edges[i + 3]);
    const hi = Math.max(area.edges[i + 1], area.edges[i + 3]);
    if (hi >= y0 && lo <= y0 + h) edges.push(area.edges[i], area.edges[i + 1], area.edges[i + 2], area.edges[i + 3]);
  }
  for (let y = rows[0]; y <= rows[1]; y++) {
    const py = y0 + y + 0.5;
    const xs: number[] = [];
    for (let i = 0; i < edges.length; i += 4) {
      const [ax, ay, bx, by] = [edges[i], edges[i + 1], edges[i + 2], edges[i + 3]];
      if (ay > py !== by > py) xs.push(ax + ((py - ay) * (bx - ax)) / (by - ay));
    }
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.ceil(xs[k] - 0.5 - x0));
      const xb = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5 - x0));
      for (let x = xa; x <= xb; x++) set(x, y);
    }
  }
}

export class ShapeIndex {
  readonly segments: Segment[] = [];
  readonly islands: Island[];
  readonly areas: Area[] = [];
  private readonly buckets = new Map<string, number[]>();
  private readonly areaBuckets = new Map<string, number[]>();

  constructor(shapes: ShapeSource[], islands: { x: number; y: number }[][] = [], areas: AreaSource[] = []) {
    for (const a of areas) {
      const edges: number[] = [];
      for (const ring of a.rings) for (let i = 0; i < ring.length; i++) edges.push(ring[i].x, ring[i].y, ring[(i + 1) % ring.length].x, ring[(i + 1) % ring.length].y);
      const all = a.rings.flat();
      if (!all.length) continue;
      const area: Area = { kind: a.kind, edges, minX: Math.min(...all.map((p) => p.x)), minY: Math.min(...all.map((p) => p.y)), maxX: Math.max(...all.map((p) => p.x)), maxY: Math.max(...all.map((p) => p.y)) };
      const id = this.areas.push(area) - 1;
      for (let cy = Math.floor(area.minY / CELL); cy <= Math.floor(area.maxY / CELL); cy++)
        for (let cx = Math.floor(area.minX / CELL); cx <= Math.floor(area.maxX / CELL); cx++) {
          const k = `${cx},${cy}`;
          if (!this.areaBuckets.has(k)) this.areaBuckets.set(k, []);
          this.areaBuckets.get(k)!.push(id);
        }
    }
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
      if (sh.flatStart && pts.length > 1) clips.push(sh.startNormal ? { x: pts[0].x, y: pts[0].y, nx: sh.startNormal.x, ny: sh.startNormal.y } : out(pts[1], pts[0]));
      if (sh.flatEnd && pts.length > 1) clips.push(sh.endNormal ? { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y, nx: sh.endNormal.x, ny: sh.endNormal.y } : out(pts[pts.length - 2], pts[pts.length - 1]));
      for (let i = 1; i < sh.points.length; i++) {
        const seg: Segment = { ax: sh.points[i - 1].x, ay: sh.points[i - 1].y, bx: sh.points[i].x, by: sh.points[i].y, half: sh.half, kind: sh.kind };
        // An end's clip is a half-plane, so it only belongs on segments that reach that end (their round caps are what pokes over it); on a path that loops back it would cut the far side off.
        const own = clips.filter((c) => segmentDist({ ...seg, clips: undefined }, c.x, c.y) <= sh.half + 1);
        if (own.length) seg.clips = own;
        if (sh.bridge) seg.bridge = true;
        if (sh.raised) seg.raised = true;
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
    return this.segments.length > 0 || this.areas.length > 0;
  }

  /** Areas whose bounding boxes touch the rectangle. */
  nearAreas(x0: number, y0: number, x1: number, y1: number): Area[] {
    const out = new Set<number>();
    for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++)
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) for (const i of this.areaBuckets.get(`${cx},${cy}`) ?? []) out.add(i);
    return [...out].map((i) => this.areas[i]).filter((a) => a.maxX >= x0 && a.minX <= x1 && a.maxY >= y0 && a.minY <= y1);
  }

  /** Kind of the square or car park covering the point (asphalt wins over cobble), if any. */
  private areaKindAt(x: number, y: number): string | undefined {
    let best: string | undefined;
    for (const i of this.areaBuckets.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? []) {
      const a = this.areas[i];
      if (x < a.minX || x > a.maxX || y < a.minY || y > a.maxY) continue;
      let inside = false;
      for (let k = 0; k < a.edges.length; k += 4) {
        const [ax, ay, bx, by] = [a.edges[k], a.edges[k + 1], a.edges[k + 2], a.edges[k + 3]];
        if (ay > y !== by > y && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) inside = !inside;
      }
      if (!inside) continue;
      if (a.kind === 'asphalt') return a.kind;
      best = a.kind;
    }
    return best;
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

  /** Kind of the shape covering the point, if any; where several do, asphalt wins over cobble over lane over walkway. Islands are not covered. */
  kindAt(x: number, y: number): string | undefined {
    if (this.islands.length && this.inIsland(x, y)) return undefined;
    let best: string | undefined;
    for (const i of this.buckets.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? []) {
      const s = this.segments[i];
      if (segmentDist(s, x, y) > s.half) continue;
      if (s.kind === 'asphalt') return s.kind;
      if (!best || RANK(s.kind) > RANK(best)) best = s.kind;
    }
    if (this.areas.length && best !== 'asphalt') {
      const a = this.areaKindAt(x, y);
      if (a && (!best || RANK(a) > RANK(best))) return a;
    }
    return best;
  }

  /** Is the point on a cobbled carriageway (a street, not a square)? */
  cobbleRoadAt(x: number, y: number): boolean {
    for (const i of this.buckets.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? []) {
      const s = this.segments[i];
      if (s.kind === 'cobble' && segmentDist(s, x, y) <= s.half) return true;
    }
    return false;
  }

  /** Kind of the oblique bridge deck at the point (asphalt/cobble road, lane or walkway), if the point is on one. */
  bridgeKindAt(x: number, y: number): string | undefined {
    if (this.islands.length && this.inIsland(x, y)) return undefined;
    let best: string | undefined;
    for (const i of this.buckets.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? []) {
      const s = this.segments[i];
      if (s.bridge && segmentDist(s, x, y) <= s.half && (!best || RANK(s.kind) > RANK(best))) best = s.kind;
    }
    return best;
  }

  /** Whether the point is within `core` px of a bike lane's centreline: a path that squeezes between water and a wall stays drivable. */
  laneCoreAt(x: number, y: number, core = 10): boolean {
    for (const i of this.buckets.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? []) {
      const s = this.segments[i];
      if (s.kind === 'lane' && segmentDist(s, x, y) <= Math.min(s.half, core)) return true;
    }
    return false;
  }

  /** Whether the point is on the deck of an oblique bridge. */
  bridgeAt(x: number, y: number): boolean {
    return this.bridgeKindAt(x, y) !== undefined;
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
        raised: !!prop('raised'),
        flatStart: !!prop('flatStart'),
        flatEnd: !!prop('flatEnd'),
        startNormal: prop('startNx') !== undefined ? { x: prop('startNx') as number, y: prop('startNy') as number } : undefined,
        endNormal: prop('endNx') !== undefined ? { x: prop('endNx') as number, y: prop('endNy') as number } : undefined,
      });
    }
  return out;
}

/** Splitter island polygons from a Tiled map's `islands` object layer. */
export function islandsOfMap(map: { layers: { name: string; objects?: { x: number; y: number; polygon?: { x: number; y: number }[] }[] }[] }): { x: number; y: number }[][] {
  return (map.layers.find((l) => l.name === 'islands')?.objects ?? []).filter((o) => o.polygon).map((o) => o.polygon!.map((p) => ({ x: o.x + p.x, y: o.y + p.y })));
}

/** Squares and car parks from a Tiled map's `squareshapes` layer (rings of one `group` form one area). */
export function areasOfMap(map: { layers: { name: string; objects?: { x: number; y: number; type: string; polygon?: { x: number; y: number }[]; properties?: { name: string; value: unknown }[] }[] }[] }): AreaSource[] {
  const groups = new Map<string, AreaSource>();
  for (const o of map.layers.find((l) => l.name === 'squareshapes')?.objects ?? []) {
    if (!o.polygon || o.polygon.length < 3) continue;
    const key = `${o.type}:${(o.properties?.find((p) => p.name === 'group')?.value as string | undefined) ?? o.x + ',' + o.y}`;
    if (!groups.has(key)) groups.set(key, { kind: o.type, rings: [] });
    groups.get(key)!.rings.push(o.polygon.map((p) => ({ x: o.x + p.x, y: o.y + p.y })));
  }
  return [...groups.values()];
}
