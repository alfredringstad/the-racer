import type { Vec } from './geo';
import type { OsmWay } from './overpass';

/** A drawn shape as the validator sees it: a centreline in map pixels from one OSM way. */
export interface CheckShape {
  key: string;
  osm: string;
  points: Vec[];
  widthPx: number;
  bridge?: boolean;
}

export interface Conflict {
  rule: 'ends-apart' | 'deck-in-water' | 'near-miss';
  /** ends-apart: 'continues' (both ways end at the node, one carries on from the other) or 'joins' (a ends on the middle of b). */
  how?: 'continues' | 'joins';
  /** The shape whose end is off, the shape it should meet, and the OSM node they share. */
  a: string;
  b?: string;
  node?: number;
  /** ends-apart: distance (px) from a's end to b's centreline. near-miss: distance between the two footprints. deck-in-water: 0. */
  gap: number;
  /** Map position (px) of a's end. */
  at: Vec;
  bridge: boolean;
}

/** Two shapes that continue one another end to end must meet within this many px (any jog shows up as a step in the edge). */
const MAX_JOG_PX = 2;
/** An end that joins the middle of another shape must lie within its carriageway, less this margin (px). */
const JOIN_MARGIN_PX = 2;
/** An end pulled back to a crossing street's edge may sit this far (px) outside its carriageway and still count as covered by it. */
const COVER_MARGIN_PX = 4;
/** How far (px) a deck may be extended over water to reach land; further out an end over water is a pier. */
const PIER_PX = 48;
/** A loose end this close (px) to another carriageway but not touching it is a gap. */
const NEAR_MISS_PX = 6;

function closestOn(p: Vec, line: Vec[]): Vec {
  let best = Infinity;
  let q: Vec = line[0];
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1];
    const [bx, by] = line[i];
    const l2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1e-9;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * (bx - ax) + (p[1] - ay) * (by - ay)) / l2));
    const c: Vec = [ax + t * (bx - ax), ay + t * (by - ay)];
    const d = Math.hypot(p[0] - c[0], p[1] - c[1]);
    if (d < best) [best, q] = [d, c];
  }
  return q;
}

function distToLine(p: Vec, line: Vec[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1];
    const [bx, by] = line[i];
    const l2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1e-9;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * (bx - ax) + (p[1] - ay) * (by - ay)) / l2));
    best = Math.min(best, Math.hypot(p[0] - (ax + t * (bx - ax)), p[1] - (ay + t * (by - ay))));
  }
  return best;
}

/**
 * Checks the emitted shapes against each other, before anything is rendered. Rules so far:
 *  - ends-apart: where an end of one way's shape sits on an OSM node another way's shape also uses, the end must meet it: within `MAX_JOG_PX` of the other
 *    shape's own end when it continues it, or inside the other shape's width when it joins its middle.
 *    (Straightening, simplifying and bridge extension each move points on their own; this catches the ways that no longer meet.)
 *  - deck-in-water: a bridge shape's end that touches no other way must not leave its centre or a corner over water when land lies within `PIER_PX` ahead (a pier further out is fine) (`extendBridgeEnds` stops at its limit, and a
 *    wedge of deck over the quay is the sign that the end is cut at the wrong place); an end inside another shape's carriageway is covered by it and fine.
 *  - near-miss: a loose end (no shared node) that stops short of another shape's carriageway by at most `NEAR_MISS_PX` leaves a visible gap (one ending inside a carriageway is covered by it and fine). Only ends in the open (not bridges, not at a shared node) are checked.
 * Shapes of the same way are ignored, and so are offset companions (walkways beside a lane, tram decks), which aren't meant to meet.
 */
export function validateShapes(shapes: CheckShape[], ways: Map<number, OsmWay>, waterAt: (x: number, y: number) => boolean): Conflict[] {
  const byWay = new Map<number, CheckShape[]>();
  for (const s of shapes) {
    if (s.key.startsWith('walk:') || s.key.startsWith('tramdeck:') || s.points.length < 2) continue;
    const id = Number(s.osm.split(' ')[0].replace('way/', ''));
    if (!ways.has(id)) continue;
    byWay.set(id, [...(byWay.get(id) ?? []), s]);
  }
  const atNode = new Map<number, number[]>();
  for (const id of byWay.keys()) for (const n of new Set(ways.get(id)!.nodes ?? [])) atNode.set(n, [...(atNode.get(n) ?? []), id]);

  const out: Conflict[] = [];
  for (const [id, mine] of byWay) {
    const nodes = ways.get(id)!.nodes ?? [];
    if (nodes.length < 2) continue;
    for (const s of mine)
      for (const end of [0, 1] as const) {
        const node = nodes[end ? nodes.length - 1 : 0];
        const at = s.points[end ? s.points.length - 1 : 0];
        const here = atNode.get(node) ?? [];
        for (const other of here) {
          if (other === id) continue;
          const ends = ways.get(other)!.nodes!;
          const continues = ends[0] === node || ends[ends.length - 1] === node;
          // Where three or more ways meet, the crossing street covers the ends; only a plain two-way joint shows a jog.
          if (continues && here.length > 2) continue;
          if (continues && other < id) continue; // each pair once
          for (const o of byWay.get(other)!) {
            const gap = distToLine(at, o.points);
            const limit = continues ? MAX_JOG_PX : o.widthPx / 2 - JOIN_MARGIN_PX;
            // An end pulled back to the edge of a third street that crosses between the two (asphalt stopping short of a cobbled cross street) is covered by it.
            if (gap > limit && continues) {
              const oEnd = o.points[ends[0] === node ? 0 : o.points.length - 1];
              const mid: Vec = [(at[0] + oEnd[0]) / 2, (at[1] + oEnd[1]) / 2];
              const bridged = [...byWay].some(([tid, ts]) => tid !== id && tid !== other && ts.some((t) => [at, mid, oEnd].every((p) => distToLine(p, t.points) <= t.widthPx / 2 + COVER_MARGIN_PX)));
              if (bridged) continue;
            }
            if (gap > limit) out.push({ rule: 'ends-apart', how: continues ? 'continues' : 'joins', a: s.key, b: o.key, node, gap: Math.round(gap * 10) / 10, at: [Math.round(at[0]), Math.round(at[1])], bridge: !!(s.bridge || o.bridge) });
          }
        }
      }
  }

  // deck-in-water and near-miss: ends that touch no other way.
  const all = [...byWay.values()].flat();
  for (const [id, mine] of byWay) {
    const nodes = ways.get(id)!.nodes ?? [];
    if (nodes.length < 2) continue;
    for (const s of mine)
      for (const end of [0, 1] as const) {
        const node = nodes[end ? nodes.length - 1 : 0];
        if ((atNode.get(node) ?? []).length > 1) continue;
        const at = s.points[end ? s.points.length - 1 : 0];
        const next = s.points[end ? s.points.length - 2 : 1];
        const l = Math.hypot(at[0] - next[0], at[1] - next[1]) || 1;
        const [dx, dy] = [(at[0] - next[0]) / l, (at[1] - next[1]) / l];
        const h = s.widthPx / 2;
        const others = all.filter((o) => o !== s && !o.key.startsWith('walk:') && !o.key.startsWith('tramdeck:'));
        const covered = (x: number, y: number) => others.some((o) => distToLine([x, y], o.points) <= o.widthPx / 2);
        const spot = at.map((v) => Math.round(v)) as Vec;
        if (s.bridge) {
          const wetAt = (d: number) =>
            [-h, 0, h].some((o) => {
              const [x, y] = [at[0] + dx * d - dy * o, at[1] + dy * d + dx * o];
              return waterAt(x, y) && !covered(x, y);
            });
          // Only an end with land within reach is wrong; an end out in the water is a pier (a deck that really stops there).
          let reach = false;
          for (let d = 0; d <= PIER_PX; d += 4) if (!wetAt(d) && d > 0) reach = true;
          if (wetAt(0) && reach) out.push({ rule: 'deck-in-water', a: s.key, gap: 0, at: spot, bridge: true });
          continue;
        }
        let best: { o: CheckShape; d: number } | undefined;
        for (const o of others) {
          const q = closestOn(at, o.points);
          if ((q[0] - at[0]) * dx + (q[1] - at[1]) * dy <= 0) continue; // the shape runs away from the other, not into it
          const d = Math.hypot(q[0] - at[0], q[1] - at[1]) - o.widthPx / 2; // distance from the end's centre to the other's edge
          if (!best || d < best.d) best = { o, d };
        }
        if (!best || best.o.bridge) continue;
        const gap = best.d; // end centre to the other's edge
        if (gap > 0 && gap <= NEAR_MISS_PX)
          out.push({ rule: 'near-miss', a: s.key, b: best.o.key, gap: Math.round(gap * 10) / 10, at: spot, bridge: false });
      }
  }
  return out.sort((x, y) => y.gap - x.gap || (x.a < y.a ? -1 : 1));
}
