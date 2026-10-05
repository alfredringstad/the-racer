// Painted parking stalls for surface car parks (amenity=parking). OSM doesn't map individual bays, so each lot is
// packed with the stall layout that fits the most: back-to-back double rows with a driving aisle in front of each,
// either running north–south or east–west. Everything is in map pixels. Stalls are sized for the game's (small)
// cars rather than real 2.5 × 5 m bays.

import type { Pt } from '../../src/game/polyline';
import type { Marking } from './markings';

export const STALL_WIDTH = 14; // px along the row (the hatchback's hitbox is ~10.5 wide)
export const STALL_DEPTH = 21; // px from back line to the aisle (hitbox ~16.5 long)
export const AISLE = 32; // px of driving space in front of a row
/** Paint stays this far inside the lot's free ground, clear of curbs. */
const MARGIN = 2;
const MIN_STALLS = 4;
const TILE = 16;

export interface LotInput {
  key: string; // e.g. way/123
  /** Pixel bounds of the lot. */
  bbox: { x0: number; y0: number; x1: number; y1: number };
  /** Whether the 16 px tile (c, r) is open lot ground (plain asphalt, not a road, building or curb cut). */
  tileFree: (c: number, r: number) => boolean;
}

interface Run {
  bay: 'A' | 'B'; // A opens towards -v (aisle before it), B towards +v
  back: number; // v of the back line
  u0: number;
  n: number;
}

export interface LotLayout {
  stalls: number;
  markings: Extract<Marking, { kind: 'slots' }>[];
}

export function layoutLot(lot: LotInput): LotLayout {
  const { x0, y0, x1, y1 } = lot.bbox;
  const rectFree = (ax: number, ay: number, bx: number, by: number) => {
    const c0 = Math.floor((ax - MARGIN) / TILE);
    const c1 = Math.floor((bx + MARGIN - 1e-6) / TILE);
    const r0 = Math.floor((ay - MARGIN) / TILE);
    const r1 = Math.floor((by + MARGIN - 1e-6) / TILE);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (!lot.tileFree(c, r)) return false;
    return true;
  };

  const P = AISLE + 2 * STALL_DEPTH;
  let best: { orient: 0 | 1; runs: Run[]; stalls: number } | undefined;
  for (const orient of [0, 1] as const) {
    // (u, v) = (x, y) for orient 0, (y, x) for orient 1.
    const [u0, u1, v0, v1] = orient === 0 ? [x0, x1, y0, y1] : [y0, y1, x0, x1];
    const free = (ua: number, ub: number, va: number, vb: number) => (orient === 0 ? rectFree(ua, va, ub, vb) : rectFree(va, ua, vb, ub));
    for (let ov = 0; ov < P; ov += 2) {
      for (let ou = 0; ou < STALL_WIDTH; ou++) {
        const runs: Run[] = [];
        let stalls = 0;
        for (let m = v0 - P + ov; m < v1; m += P) {
          const bays: [Run['bay'], number, number, number][] = [
            ['A', m + AISLE, m + AISLE + STALL_DEPTH, m + AISLE + STALL_DEPTH], // [bay, from, to, back]
            ['B', m + AISLE + STALL_DEPTH, m + P, m + AISLE + STALL_DEPTH],
          ];
          for (const [bay, va, vb, back] of bays) {
            // The aisle in front of the bay must be open too, or nothing can park there.
            const [fa, fb] = bay === 'A' ? [va - AISLE, vb] : [va, vb + AISLE];
            let start = -1;
            let count = 0;
            for (let u = u0 + ou; u + STALL_WIDTH <= u1 + 1; u += STALL_WIDTH) {
              if (free(u, u + STALL_WIDTH, fa, fb)) {
                if (start < 0) start = u;
                count++;
              } else if (count) {
                runs.push({ bay, back, u0: start, n: count });
                stalls += count;
                start = -1;
                count = 0;
              }
            }
            if (count) {
              runs.push({ bay, back, u0: start, n: count });
              stalls += count;
            }
          }
        }
        if (!best || stalls > best.stalls) best = { orient, runs, stalls };
      }
    }
  }
  if (!best || best.stalls < MIN_STALLS) return { stalls: 0, markings: [] };

  const { orient, runs } = best;
  const pt = (u: number, v: number): Pt => (orient === 0 ? { x: u, y: v } : { x: v, y: u });
  const markings: LotLayout['markings'] = runs.map((run, i) => {
    const a = pt(run.u0, run.back);
    const b = pt(run.u0 + run.n * STALL_WIDTH, run.back);
    // Stalls extend along the marking's normal (-dy, dx) for depth > 0: towards -v for bay A, +v for bay B.
    // That normal points along +v for orient 0 (a→b runs along x) and along -v for orient 1 (a→b runs along y).
    const wantV = run.bay === 'A' ? -1 : 1;
    const normalV = orient === 0 ? 1 : -1;
    return {
      kind: 'slots',
      points: [a, b],
      depth: wantV * normalV * STALL_DEPTH,
      pitch: STALL_WIDTH,
      key: `slots:${lot.key}#${i}`,
      rule: 'parking.slots',
      osm: [lot.key],
    };
  });
  return { stalls: best.stalls, markings };
}
