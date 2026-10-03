import type { Vec } from './geo';

const MAX_ANGLE = Math.tan((3 * Math.PI) / 180); // segments this close to an axis count as axis-aligned
const MAX_DRIFT = 1; // tiles a chain may wander sideways and still be treated as one straight street

const key = (p: Vec) => `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)}`;

/**
 * OSM centrelines of straight streets wander a few decimetres, and the road width is rasterised against the tile grid, so
 * the carriageway steps one tile sideways where the wobble crosses a rounding threshold, which shows up as a diagonal
 * kerb next to a junction. This pulls every chain of near-axis-aligned segments (connected end to end, across ways) onto
 * one common line, so they rasterise consistently. Lines are returned in the same order, with the same point counts.
 */
export function straightenLines(lines: Vec[][]): Vec[][] {
  type Seg = { axis: 0 | 1; a: string; b: string; len: number };
  const segs: Seg[] = [];
  const coord = new Map<string, Vec>();
  for (const line of lines)
    for (let i = 1; i < line.length; i++) {
      const [p, q] = [line[i - 1], line[i]];
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      const axis = Math.abs(dy) <= MAX_ANGLE * Math.abs(dx) ? 1 : Math.abs(dx) <= MAX_ANGLE * Math.abs(dy) ? 0 : -1;
      if (axis < 0) continue;
      coord.set(key(p), p);
      coord.set(key(q), q);
      segs.push({ axis: axis as 0 | 1, a: key(p), b: key(q), len });
    }
  // Union-find over segment end points, one forest per axis. `axis` is the coordinate that gets snapped (y for horizontal).
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while ((parent.get(r) ?? r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  for (const s of segs) {
    parent.set(s.axis + s.a, parent.get(s.axis + s.a) ?? s.axis + s.a);
    parent.set(s.axis + s.b, parent.get(s.axis + s.b) ?? s.axis + s.b);
    parent.set(find(s.axis + s.a), find(s.axis + s.b));
  }
  const groups = new Map<string, { pts: Set<string>; sum: number; w: number; lo: number; hi: number }>();
  for (const s of segs) {
    const root = find(s.axis + s.a);
    const g = groups.get(root) ?? { pts: new Set(), sum: 0, w: 0, lo: Infinity, hi: -Infinity };
    groups.set(root, g);
    for (const k of [s.a, s.b]) {
      const v = coord.get(k)![s.axis];
      g.pts.add(k);
      g.lo = Math.min(g.lo, v);
      g.hi = Math.max(g.hi, v);
    }
    const mid = (coord.get(s.a)![s.axis] + coord.get(s.b)![s.axis]) / 2;
    g.sum += mid * s.len;
    g.w += s.len;
  }
  const snapped = new Map<string, number>(); // axis + point key → snapped coordinate
  for (const [root, g] of groups) {
    if (g.hi - g.lo > MAX_DRIFT) continue;
    const axis = root[0];
    for (const k of g.pts) snapped.set(axis + k, g.sum / g.w);
  }
  return lines.map((line) =>
    line.map((p) => {
      const k = key(p);
      return [snapped.get('0' + k) ?? p[0], snapped.get('1' + k) ?? p[1]] as Vec;
    }),
  );
}
