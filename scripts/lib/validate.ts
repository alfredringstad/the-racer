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
  rule: 'ends-apart';
  /** 'continues': both ways end at the node (one carries on from the other); 'joins': a ends on the middle of b. */
  how: 'continues' | 'joins';
  /** The shape whose end is off, the shape it should meet, and the OSM node they share. */
  a: string;
  b: string;
  node: number;
  /** Distance (px) from a's end to b's centreline. */
  gap: number;
  /** Map position (px) of a's end. */
  at: Vec;
  bridge: boolean;
}

/** Two shapes that continue one another end to end must meet within this many px (any jog shows up as a step in the edge). */
const MAX_JOG_PX = 2;
/** An end that joins the middle of another shape must lie within its carriageway, less this margin (px). */
const JOIN_MARGIN_PX = 2;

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
 * Shapes of the same way are ignored, and so are offset companions (walkways beside a lane, tram decks), which aren't meant to meet.
 */
export function validateShapes(shapes: CheckShape[], ways: Map<number, OsmWay>): Conflict[] {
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
            if (gap > limit) out.push({ rule: 'ends-apart', how: continues ? 'continues' : 'joins', a: s.key, b: o.key, node, gap: Math.round(gap * 10) / 10, at: [Math.round(at[0]), Math.round(at[1])], bridge: !!(s.bridge || o.bridge) });
          }
        }
      }
  }
  return out.sort((x, y) => y.gap - x.gap || (x.a < y.a ? -1 : 1));
}
