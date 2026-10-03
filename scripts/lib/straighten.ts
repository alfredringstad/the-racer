import type { Vec } from './geo';

const MAX_ANGLE = Math.tan((3 * Math.PI) / 180); // segments this close to an axis count as axis-aligned
const MAX_DRIFT = 1; // tiles a chain may wander sideways and still be treated as one straight street
const MAX_DRIFT_BETWEEN_JUNCTIONS = 2; // the same, for a stretch between two junctions (it moves at most half this)

const key = (p: Vec) => `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)}`;

type Seg = { axis: 0 | 1; li: number; i: number; a: string; b: string; len: number; ca: number; cb: number };

/**
 * OSM centrelines of straight streets wander a few decimetres, and the road width is rasterised against the tile grid, so
 * the carriageway steps one tile sideways where the wobble crosses a rounding threshold, which shows up as a diagonal
 * kerb next to a junction. This pulls every chain of near-axis-aligned segments (connected end to end, across ways) onto
 * one common line, so they rasterise consistently. A street that drifts more than a tile overall is straightened piece by
 * piece between junctions, so the unavoidable step lands under the crossing street: where a way passes through a junction
 * and the two sides want different lines, the point is doubled into a short sideways jog. Lines are returned in the same
 * order (point counts may grow by those jog points), meant for rasterising, not for anything that cares about vertices.
 */
export function straightenLines(lines: Vec[][]): Vec[][] {
  const segs: Seg[] = [];
  const degree = new Map<string, number>(); // segment ends meeting at each point; 3+ means a junction
  lines.forEach((line, li) => {
    for (let i = 0; i < line.length; i++) {
      const k = key(line[i]);
      degree.set(k, (degree.get(k) ?? 0) + (i === 0 || i === line.length - 1 ? 1 : 2));
    }
    for (let i = 1; i < line.length; i++) {
      const [p, q] = [line[i - 1], line[i]];
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      // `axis` is the coordinate that gets snapped (y for a horizontal segment).
      const axis = Math.abs(dy) <= MAX_ANGLE * Math.abs(dx) ? 1 : Math.abs(dx) <= MAX_ANGLE * Math.abs(dy) ? 0 : -1;
      if (axis < 0) continue;
      segs.push({ axis: axis as 0 | 1, li, i, a: key(p), b: key(q), len, ca: p[axis as 0 | 1], cb: q[axis as 0 | 1] });
    }
  });
  const isJunction = (k: string) => (degree.get(k) ?? 0) >= 3;

  // `axis|line|point|side` → snapped coordinate, where side is the segment arriving at the point ('i') or leaving it ('o')
  const snapped = new Map<string, number>();
  /** Groups `list` into end-to-end chains per axis and snaps those that stay within the drift limit; returns the rest. */
  const snapChains = (list: Seg[], breakAtJunctions: boolean): Seg[] => {
    const maxDrift = breakAtJunctions ? MAX_DRIFT_BETWEEN_JUNCTIONS : MAX_DRIFT;
    const parent = new Map<string, string>();
    const find = (k: string): string => {
      let r = k;
      while ((parent.get(r) ?? r) !== r) r = parent.get(r)!;
      parent.set(k, r);
      return r;
    };
    // Segment ends join other segments by position; at a junction each segment keeps its own node so the chain is cut.
    const node = (s: Seg, k: string) => s.axis + (breakAtJunctions && isJunction(k) ? `${k}#${s.li}.${s.i}` : k);
    for (const s of list) {
      const [a, b] = [node(s, s.a), node(s, s.b)];
      parent.set(a, parent.get(a) ?? a);
      parent.set(b, parent.get(b) ?? b);
      parent.set(find(a), find(b));
    }
    const groups = new Map<string, { segs: Seg[]; sum: number; w: number; lo: number; hi: number }>();
    for (const s of list) {
      const root = find(node(s, s.a));
      const g = groups.get(root) ?? { segs: [], sum: 0, w: 0, lo: Infinity, hi: -Infinity };
      groups.set(root, g);
      g.segs.push(s);
      g.lo = Math.min(g.lo, s.ca, s.cb);
      g.hi = Math.max(g.hi, s.ca, s.cb);
      g.sum += ((s.ca + s.cb) / 2) * s.len;
      g.w += s.len;
    }
    const rest: Seg[] = [];
    for (const g of groups.values()) {
      if (g.hi - g.lo > maxDrift) {
        rest.push(...g.segs);
        continue;
      }
      for (const s of g.segs) {
        snapped.set(`${s.axis}|${s.li}|${s.i - 1}|o`, g.sum / g.w);
        snapped.set(`${s.axis}|${s.li}|${s.i}|i`, g.sum / g.w);
      }
    }
    return rest;
  };
  snapChains(snapChains(segs, false), true);

  return lines.map((line, li) => {
    const out: Vec[] = [];
    line.forEach((p, i) => {
      const at = (side: 'i' | 'o'): Vec => {
        const other = side === 'i' ? 'o' : 'i';
        const v = (axis: 0 | 1) => snapped.get(`${axis}|${li}|${i}|${side}`) ?? snapped.get(`${axis}|${li}|${i}|${other}`) ?? p[axis];
        return [v(0), v(1)];
      };
      const [a, b] = [at('i'), at('o')];
      out.push(a);
      if (a[0] !== b[0] || a[1] !== b[1]) out.push(b);
    });
    return out;
  });
}
