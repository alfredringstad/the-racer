import type { Pt } from './polyline';

/** A zebra crossing: `a`→`b` spans the road, the stripes run `depth` px along it. Map pixels. */
export interface ZebraLine {
  a: Pt;
  b: Pt;
  depth: number;
}

/** Zebras this close (px) along the road are one crossing drawn twice. */
const BESIDE_PX = 12;
/** ...and may leave this much (px) between their ends across the road (two carriageways side by side). */
const END_GAP_PX = 4;
/** ...and point the same way within this (cosine, about 30°). */
const PARALLEL = 0.85;

/**
 * Whether two zebras are one crossing: near-parallel, overlapping or end to end across the road, and less than `BESIDE_PX` apart along it. A path that crosses
 * a street drawn as several road shapes (a dual carriageway, or a road way that ends at the crossing) gets a zebra per shape; this finds them.
 */
export function sameCrossing(p: ZebraLine, q: ZebraLine): boolean {
  const pl = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y) || 1;
  const ql = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y) || 1;
  const [ux, uy] = [(p.b.x - p.a.x) / pl, (p.b.y - p.a.y) / pl];
  if (Math.abs((ux * (q.b.x - q.a.x) + uy * (q.b.y - q.a.y)) / ql) < PARALLEL) return false;
  const mx = (q.a.x + q.b.x) / 2 - (p.a.x + p.b.x) / 2;
  const my = (q.a.y + q.b.y) / 2 - (p.a.y + p.b.y) / 2;
  const across = Math.abs(mx * ux + my * uy) - (pl + ql) / 2;
  const beside = Math.abs(-mx * uy + my * ux) - (Math.abs(p.depth) + Math.abs(q.depth)) / 2;
  return across < END_GAP_PX && beside < BESIDE_PX;
}

/**
 * One zebra for a group that `sameCrossing` joined: the length-weighted mean direction, centred on the length-weighted mean of their middles (along the road),
 * from the outermost end to the outermost end across it, as deep as the deepest. `group[0]` sets which way a→b points.
 */
export function joinedZebra(group: ZebraLine[]): ZebraLine {
  const first = group[0];
  const fl = Math.hypot(first.b.x - first.a.x, first.b.y - first.a.y) || 1;
  const f = { x: (first.b.x - first.a.x) / fl, y: (first.b.y - first.a.y) / fl };
  let [sx, sy, w, cx, cy] = [0, 0, 0, 0, 0];
  for (const z of group) {
    const [dx, dy] = [z.b.x - z.a.x, z.b.y - z.a.y];
    const l = Math.hypot(dx, dy);
    const sign = dx * f.x + dy * f.y < 0 ? -1 : 1;
    sx += dx * sign;
    sy += dy * sign;
    w += l;
    cx += ((z.a.x + z.b.x) / 2) * l;
    cy += ((z.a.y + z.b.y) / 2) * l;
  }
  const ul = Math.hypot(sx, sy) || 1;
  const u = { x: sx / ul, y: sy / ul };
  const c = { x: cx / (w || 1), y: cy / (w || 1) };
  const ts = group.flatMap((z) => [z.a, z.b]).map((q) => (q.x - c.x) * u.x + (q.y - c.y) * u.y);
  const [t0, t1] = [Math.min(...ts), Math.max(...ts)];
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return {
    a: { x: r1(c.x + u.x * t0), y: r1(c.y + u.y * t0) },
    b: { x: r1(c.x + u.x * t1), y: r1(c.y + u.y * t1) },
    depth: Math.max(...group.map((z) => Math.abs(z.depth))),
  };
}

/** A bike crossing's solid band: its centreline and half its width (map px). */
export interface BikeBand {
  pts: Pt[];
  half: number;
}

/** Share of a zebra's area (sampled every 2 px) that lies on a bike crossing's band. */
export function bikeShare(z: ZebraLine, bands: BikeBand[]): number {
  const len = Math.hypot(z.b.x - z.a.x, z.b.y - z.a.y);
  if (len < 1 || bands.length === 0) return 0;
  const [ux, uy] = [(z.b.x - z.a.x) / len, (z.b.y - z.a.y) / len];
  const near = bands.filter((b) => b.pts.some((p) => Math.hypot(p.x - (z.a.x + z.b.x) / 2, p.y - (z.a.y + z.b.y) / 2) < len + z.depth + b.half + 60));
  if (near.length === 0) return 0;
  const on = (x: number, y: number) =>
    near.some((b) =>
      b.pts.some((p, k) => {
        if (k === 0) return false;
        const q = b.pts[k - 1];
        const [dx, dy] = [p.x - q.x, p.y - q.y];
        const t = Math.max(0, Math.min(1, ((x - q.x) * dx + (y - q.y) * dy) / (dx * dx + dy * dy || 1e-9)));
        return Math.hypot(x - q.x - t * dx, y - q.y - t * dy) < b.half;
      }),
    );
  let [n, hit] = [0, 0];
  for (let t = 0; t <= len; t += 2)
    for (let q = -z.depth / 2; q <= z.depth / 2; q += 2) {
      n++;
      if (on(z.a.x + ux * t - uy * q, z.a.y + uy * t + ux * q)) hit++;
    }
  return hit / n;
}

/** A zebra may cover this share of a bike crossing's band (a corner brushing it) and still stand where it is. */
export const BIKE_SHARE_MAX = 0.05;

/**
 * Where a zebra lying on a bike crossing should go instead: shifted sideways (along the road it crosses) by the smallest step of 2 px, up to `reach`, that leaves
 * it off every band and still passes `ok`. Pedestrians cross beside the cyclists. Undefined when no such spot is in reach; the zebra itself when it is already clear.
 */
export function besideBikes(z: ZebraLine, bands: BikeBand[], reach: number, ok: (z: ZebraLine) => boolean = () => true): ZebraLine | undefined {
  if (bikeShare(z, bands) <= BIKE_SHARE_MAX) return z;
  const len = Math.hypot(z.b.x - z.a.x, z.b.y - z.a.y) || 1;
  const [nx, ny] = [-(z.b.y - z.a.y) / len, (z.b.x - z.a.x) / len];
  for (let d = 2; d <= reach; d += 2)
    for (const s of [d, -d]) {
      const moved = { a: { x: z.a.x + nx * s, y: z.a.y + ny * s }, b: { x: z.b.x + nx * s, y: z.b.y + ny * s }, depth: z.depth };
      if (bikeShare(moved, bands) <= BIKE_SHARE_MAX && ok(moved)) return moved;
    }
  return undefined;
}
