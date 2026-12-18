// Road markings, drawn by rules. OSM doesn't map paint, so each rule decides from the geometry of the drawn map where a marking goes.
// All rules work in map pixels on the emitted vector shapes (roads and bike lanes), so paint always lines up with what is drawn.
//
// Rules so far:
//   - marking.crossing.bike: a bike crossing (two dashed lines the width of the path) where a bike path meets a road from both sides.
//   - marking.zebra.foot: a zebra crossing where a footway or gravel path meets a road from both sides, laid square to the road.
//   - marking.zebra.node: a mapped crossing node no path leads to (sidewalk to sidewalk), laid square to its road.
// (Centre lines, lane dividers, stop lines, give-way teeth and turn arrows were removed; add them back as rules here.)

import type { Pt } from '../../src/game/polyline';
import { besideBikes, joinedZebra, sameCrossing, type BikeBand } from '../../src/game/zebras';

/**
 * Where a generated feature came from, so map-editor corrections can target it across rebuilds and be
 * analysed later: `key` is stable as long as the OSM source is, `rule` names the generator logic, and
 * `osm` lists the OSM elements it was derived from.
 */
export interface Provenance {
  key: string;
  rule: string;
  osm: string[];
}

export type Marking = Provenance &
  (
    | { kind: 'line'; points: Pt[]; dash: number; gap: number; style: 'centre' | 'lane' | 'bike' | 'crossing' }
    | { kind: 'stop'; points: [Pt, Pt]; width: number }
    | { kind: 'giveway'; points: [Pt, Pt]; towards: Pt } // teeth point towards `towards` (approaching traffic)
    | { kind: 'zebra'; points: [Pt, Pt]; depth: number } // a→b spans the road; stripes run along the road
    | { kind: 'arrow'; x: number; y: number; angle: number; turn: string }
    | { kind: 'slots'; points: [Pt, Pt]; depth: number; pitch: number } // a→b is the back line of a row of stalls; stalls extend `depth` px along its normal (-dy, dx), one per `pitch`
  );

export interface MarkingRoad {
  id: number;
  nodes: number[];
  points: Pt[]; // px, same length as nodes
  tags: Record<string, string>;
  widthPx: number;
}

/** A road as drawn: centreline and full width, in map pixels. */
export interface RuleRoad {
  key: string;
  osm: string;
  points: [number, number][];
  widthPx: number;
  /** Outward normals of the end cuts (a mitre or a fork's cut is not square to the road); square to the end segment when missing. */
  startNormal?: [number, number];
  endNormal?: [number, number];
}

/** A bike lane as drawn: centreline and full width, in map pixels. */
export interface RuleLane {
  key: string;
  osm: string;
  points: [number, number][];
  widthPx: number;
  bridge?: boolean;
}

/** A lane end sits at most this far (px) outside a road's edge and still counts as ending at it (snapLooseEnds already runs ends onto the edge). */
const EDGE_SLACK_PX = 10;
/** ...and may reach this far (px) into the carriageway. */
const EDGE_INSIDE_PX = 6;
/** A point further than this (px) past a road shape's flat end is off that shape. */
const END_SLACK_PX = 1;
/** Two lane ends face each other across a road when they are at most this far (px) apart along the road. */
const MAX_OFFSET_PX = 56;
/** The lane must head towards the road: angle between its direction and the road's normal at most this. */
/** How far back along a path to look for where it entered the road it ends in (px). */
const MAX_WALK_BACK_PX = 60;
/** Zebras on one road closer than this (px) along it are the same crossing. */
const SAME_ZEBRA_PX = 16;
/** A zebra follows the path rather than the road's normal when they differ by more than this (rad) and less than the max. */
const PATH_AXIS_MIN = (10 * Math.PI) / 180;
const PATH_AXIS_MAX = (50 * Math.PI) / 180;
const MAX_APPROACH = (55 * Math.PI) / 180;

interface Contact {
  lane: RuleLane;
  road: Carriageway;
  side: 1 | -1; // which side of the road's centreline the lane is on
  s: number; // distance along the road of the contact
  x: number; // where the path meets the carriageway
  y: number;
  dx: number; // the path's direction there, pointing into the road
  dy: number;
  path: [number, number][]; // the path from this contact on into the road: all of it for a lane running across (entry contact), up to its end for an end inside the carriageway, else just the point
}

/** Nearest point on a polyline: distance, arc length along it, unit tangent there and signed side (+1 left of travel, -1 right). */
function project(pts: [number, number][], x: number, y: number) {
  let best = { d: Infinity, s: 0, tx: 1, ty: 0, side: 1 as 1 | -1 };
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const l = Math.hypot(bx - ax, by - ay) || 1e-9;
    const tx = (bx - ax) / l;
    const ty = (by - ay) / l;
    const u = Math.max(0, Math.min(l, (x - ax) * tx + (y - ay) * ty));
    const qx = ax + tx * u;
    const qy = ay + ty * u;
    const d = Math.hypot(x - qx, y - qy);
    if (d < best.d) best = { d, s: run + u, tx, ty, side: (x - ax) * -ty + (y - ay) * tx >= 0 ? 1 : -1 };
    run += l;
  }
  return best;
}

/** A road shape's end: the cut through `x, y` with outward normal `n`, which only matters within `reach` px of it. */
interface Cut {
  x: number;
  y: number;
  n: [number, number];
  reach: number;
}

function cutsOf(road: RuleRoad): Cut[] {
  const p = road.points;
  const out = (a: [number, number], b: [number, number]): [number, number] => {
    const l = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
    return [(a[0] - b[0]) / l, (a[1] - b[1]) / l];
  };
  return [
    { x: p[0][0], y: p[0][1], n: road.startNormal ?? out(p[0], p[1]), reach: road.widthPx },
    { x: p[p.length - 1][0], y: p[p.length - 1][1], n: road.endNormal ?? out(p[p.length - 1], p[p.length - 2]), reach: road.widthPx },
  ];
}

/** How far (px) a point lies beyond the nearest of these end cuts (0 when it is on the road's side of all of them). */
function beyond(cuts: Cut[], x: number, y: number) {
  let past = 0;
  for (const c of cuts) if (Math.hypot(x - c.x, y - c.y) < c.reach) past = Math.max(past, (x - c.x) * c.n[0] + (y - c.y) * c.n[1]);
  return past;
}

/**
 * Road shapes end flat (cut square, mitred or along a fork, never round), so a point is on one only between its ends: within half its width of the
 * centreline and no further than `END_SLACK_PX` past either end cut. (`project(...).d` alone treats the road as a capsule with a round cap at each end.)
 */
function onRoad(road: RuleRoad, x: number, y: number, margin = 0) {
  return project(road.points, x, y).d < road.widthPx / 2 - margin && beyond(cutsOf(road), x, y) <= END_SLACK_PX;
}

/**
 * One street drawn as several road shapes that continue each other end to end (OSM splits a street into ways at any node). A path crossing at the
 * joint enters one shape and leaves through the other, so crossings are looked for on the whole carriageway: `points` is the shapes' centrelines
 * joined (arc length and side are measured along it), and a point is on it when it is on any of its shapes.
 */
interface Carriageway {
  pieces: RuleRoad[];
  points: [number, number][];
  /** The cuts at its two free ends (none for a ring). */
  cuts: Cut[];
}

/** Two road ends this close (px) are one joint (`weldEnds` puts most shared ends on one point; a mitred pair can be ~2 px apart). */
const JOINT_PX = 4;
/** ...and continue each other when the street turns less than this (rad) there. */
const JOINT_MAX_TURN = (45 * Math.PI) / 180;

/** Road shapes joined into carriageways: two shapes are joined where exactly their two ends meet and the street carries on (not at a fork or a sharp turn). */
function carriageways(roads: RuleRoad[]): Map<RuleRoad, Carriageway> {
  type End = { road: RuleRoad; end: 0 | 1; x: number; y: number; ox: number; oy: number }; // o = unit direction out of the shape
  const ends: End[] = [];
  for (const road of roads) {
    const p = road.points;
    if (p.length < 2) continue;
    for (const end of [0, 1] as const) {
      const [x, y] = p[end ? p.length - 1 : 0];
      const [px, py] = p[end ? p.length - 2 : 1];
      const l = Math.hypot(x - px, y - py) || 1;
      ends.push({ road, end, x, y, ox: (x - px) / l, oy: (y - py) / l });
    }
  }
  const link = new Map<End, End>();
  for (const e of ends) {
    const at = ends.filter((o) => o !== e && Math.hypot(o.x - e.x, o.y - e.y) <= JOINT_PX);
    if (at.length !== 1 || at[0].road === e.road) continue;
    const o = at[0];
    if (-(e.ox * o.ox + e.oy * o.oy) < Math.cos(JOINT_MAX_TURN)) continue;
    link.set(e, o);
  }
  const endOf = (road: RuleRoad, end: 0 | 1) => ends.find((e) => e.road === road && e.end === end);
  const out = new Map<RuleRoad, Carriageway>();
  // Walk each chain from a shape whose start is free (a ring of shapes starts anywhere).
  const starts = [...roads.filter((r) => !link.has(endOf(r, 0)!)), ...roads];
  for (const first of starts) {
    if (out.has(first) || first.points.length < 2) continue;
    const cw: Carriageway = { pieces: [], points: [], cuts: [] };
    let road: RuleRoad | undefined = first;
    let from: 0 | 1 = 0; // the end we came in by
    while (road && !out.has(road)) {
      out.set(road, cw);
      cw.pieces.push(road);
      const pts = from === 0 ? road.points : [...road.points].reverse();
      cw.points.push(...(cw.points.length ? pts.slice(1) : pts));
      if (cw.pieces.length === 1 && !link.has(endOf(road, from)!)) cw.cuts.push(cutsOf(road)[from]); // a ring has no free end
      const exit = endOf(road, from === 0 ? 1 : 0)!;
      const next = link.get(exit);
      if (!next) cw.cuts.push(cutsOf(road)[exit.end]);
      road = next?.road;
      from = next?.end ?? 0;
    }
  }
  return out;
}

const onCarriageway = (cw: Carriageway, x: number, y: number, margin = 0) => cw.pieces.some((r) => onRoad(r, x, y, margin));

function pointAt(pts: [number, number][], s: number) {
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const l = Math.hypot(bx - ax, by - ay) || 1e-9;
    if (run + l >= s || i === pts.length - 1) {
      const u = Math.max(0, Math.min(l, s - run));
      return { x: ax + ((bx - ax) / l) * u, y: ay + ((by - ay) / l) * u, tx: (bx - ax) / l, ty: (by - ay) / l };
    }
    run += l;
  }
  return { x: pts[0][0], y: pts[0][1], tx: 1, ty: 0 };
}

/** A crossing that was placed: the road it crosses, where along it, and what was drawn. */
export interface PlacedCrossing {
  road: RuleRoad;
  s: number;
  marks: Marking[];
  /** A bike crossing's centreline (map px) and the width of the solid band to draw under its squares. */
  centre?: [number, number][];
  widthPx?: number;
}

/** A Swedish cykelpassage: two rows of white squares (px, ~0.7 m) a little over a square apart. */
const BIKE_SQUARE_PX = 5;
const BIKE_SQUARE_GAP_PX = 7;
/** A bike crossing is this wide (px) at most; a pedestrian zebra beside it keeps `ZEBRA_GAP_PX` clear of its edge. */
const BIKE_CROSSING_MAX_PX = 24;
const ZEBRA_GAP_PX = 3;

/** Moves a pedestrian crossing at `s` along `road` until it clears the bike crossings there, away from them (towards `prefer` when it sits on one). */
function clearOfBikes(road: RuleRoad, s: number, bikes: PlacedCrossing[], zebraDepth: number, prefer: 1 | -1 = 1): number {
  let total = 0;
  for (let i = 1; i < road.points.length; i++) total += Math.hypot(road.points[i][0] - road.points[i - 1][0], road.points[i][1] - road.points[i - 1][1]);
  let at = s;
  for (let pass = 0; pass < 3; pass++)
    for (const b of bikes) {
      if (b.road !== road) continue;
      const clear = BIKE_CROSSING_MAX_PX / 2 + ZEBRA_GAP_PX + zebraDepth / 2;
      const d = at - b.s;
      if (Math.abs(d) >= clear) continue;
      const side = d === 0 ? prefer : Math.sign(d);
      // Stay on the road: a crossing beside one at the end of an arm goes the other way.
      const target = b.s + side * clear;
      at = target > total || target < 0 ? b.s - side * clear : target;
    }
  return at;
}

/** `pts` shifted sideways by `off` (px, positive = left of travel); a bend is mitred (capped), so the offset line stays at `off` from the original. */
function offsetLine(pts: [number, number][], off: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const seg = (a: [number, number], b: [number, number]) => {
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return { x: -(b[1] - a[1]) / l, y: (b[0] - a[0]) / l };
    };
    const n0 = i > 0 ? seg(pts[i - 1], pts[i]) : undefined;
    const n1 = i < pts.length - 1 ? seg(pts[i], pts[i + 1]) : undefined;
    const nx = (n0?.x ?? n1!.x) + (n1?.x ?? n0!.x);
    const ny = (n0?.y ?? n1!.y) + (n1?.y ?? n0!.y);
    const nl = Math.hypot(nx, ny) || 1;
    const ux = nx / nl;
    const uy = ny / nl;
    const base = n0 ?? n1!;
    const cos = Math.max(0.5, ux * base.x + uy * base.y);
    out.push({ x: pts[i][0] + (ux * off) / cos, y: pts[i][1] + (uy * off) / cos });
  }
  return out;
}

/** A path with consecutive points closer than `min` px merged. */
function thin(pts: [number, number][], min = 0.5): [number, number][] {
  const out: [number, number][] = [];
  for (const p of pts) if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) >= min) out.push(p);
  return out;
}

/**
 * Rule `marking.crossing.bike` / `marking.zebra.foot`: where a bike path ends at a road and another path ends at the same road on the other side (or one path simply
 * runs across it), the cyclists cross there, so the crossing is a zebra. It is laid square to the road, centred between the two path ends
 * (along the road), and spans the carriageway edge to edge.
 */
export function pathCrossings(lanes: RuleLane[], roads: RuleRoad[], mPerPx: number, kind: 'bike' | 'foot', bikes: PlacedCrossing[] = []): PlacedCrossing[] {
  const m = (metres: number) => metres / mPerPx;
  const contacts: Contact[] = [];
  const cwOf = carriageways(roads);
  const cws = [...new Set(cwOf.values())];

  for (const lane of lanes) {
    if (lane.bridge || lane.points.length < 2) continue;
    const pts = lane.points;
    // A lane end meeting a road edge, heading into it.
    for (const end of [0, 1] as const) {
      const [x, y] = pts[end ? pts.length - 1 : 0];
      const [px, py] = pts[end ? pts.length - 2 : 1];
      let dx = x - px;
      let dy = y - py;
      const dl = Math.hypot(dx, dy) || 1;
      dx /= dl;
      dy /= dl;
      let best: (Contact & { gap: number }) | undefined;
      for (const road of roads) {
        const pr = project(road.points, x, y);
        const half = road.widthPx / 2;
        if (pr.d > half + EDGE_SLACK_PX || pr.d < half - EDGE_INSIDE_PX || beyond(cutsOf(road), x, y) > END_SLACK_PX) continue;
        // Heading towards the centreline: the lane's direction against the road's normal pointing at it.
        const towardsX = pr.side * pr.ty; // the normal from the road to the lane is side·(-ty, tx), so towards the road is its negation
        const towardsY = -pr.side * pr.tx;
        if (dx * towardsX + dy * towardsY < Math.cos(MAX_APPROACH)) continue;
        const gap = Math.abs(pr.d - half);
        const cw = cwOf.get(road)!;
        const on = project(cw.points, x, y);
        if (!best || gap < best.gap) best = { lane, road: cw, side: on.side, s: on.s, gap, x, y, dx, dy, path: [[x, y]] };
      }
      if (best) contacts.push(best);
      else {
        // An end deep inside a carriageway (a path split at a crossing node on the road's centreline): the contact is where the path entered the road.
        let piece: RuleRoad | undefined;
        for (const road of roads) if (onRoad(road, x, y, EDGE_INSIDE_PX) && (!piece || road.widthPx > piece.widthPx)) piece = road;
        if (piece) {
          const inner = cwOf.get(piece)!;
          // Walk back along the path to the first point outside the carriageway.
          let walked = 0;
          const startIdx = end ? pts.length - 1 : 0;
          const back: [number, number][] = [[x, y]];
          for (let i = startIdx; end ? i > 0 : i < pts.length - 1; i += end ? -1 : 1) {
            const [ax, ay] = pts[i];
            const [bx, by] = pts[i + (end ? -1 : 1)];
            if (i !== startIdx) back.push([ax, ay]);
            const l = Math.hypot(bx - ax, by - ay);
            const steps = Math.max(1, Math.ceil(l / 2));
            for (let k = 1; k <= steps; k++) {
              const qx = ax + ((bx - ax) * k) / steps;
              const qy = ay + ((by - ay) * k) / steps;
              const pr = project(inner.points, qx, qy);
              if (!onCarriageway(inner, qx, qy)) {
                // Only a path that came in over a kerb crosses here; one that comes in round the flat end of a dead end doesn't.
                if (beyond(inner.cuts, qx, qy) <= END_SLACK_PX)
                  contacts.push({ lane, road: inner, side: pr.side, s: pr.s, x: qx, y: qy, dx: -(bx - ax) / (l || 1), dy: -(by - ay) / (l || 1), path: [[qx, qy], ...back.reverse()] });
                i = end ? 0 : pts.length;
                break;
              }
              walked += l / steps;
              if (walked > MAX_WALK_BACK_PX) {
                i = end ? 0 : pts.length;
                break;
              }
            }
          }
        }
      }
    }
    // A lane running across a road: it enters the carriageway on one side and leaves it on the other.
    for (const road of cws) {
      let entry: { side: 1 | -1; s: number; x: number; y: number; dx: number; dy: number } | undefined;
      let inside: [number, number][] = [];
      let prevInside = false;
      let prevPast = 0;
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1];
        const [bx, by] = pts[i];
        const l = Math.hypot(bx - ax, by - ay);
        const steps = Math.max(1, Math.ceil(l / 2));
        for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
          const x = ax + ((bx - ax) * k) / steps;
          const y = ay + ((by - ay) * k) / steps;
          const pr = project(road.points, x, y);
          const now = onCarriageway(road, x, y);
          const ux = (bx - ax) / (l || 1);
          const uy = (by - ay) / (l || 1);
          if (now && !prevInside) {
            // The lane starts outside the road (a path that starts inside it is an end, handled above), and comes in over a kerb, not round a flat end.
            entry = undefined;
            if (!(i === 1 && k === 0) && prevPast <= END_SLACK_PX) {
              entry = { side: pr.side, s: pr.s, x, y, dx: ux, dy: uy };
              inside = [[x, y]];
            }
          } else if (!now && prevInside && entry) {
            // Out over the far kerb: leaving round the end of the carriageway is passing it, not crossing it.
            if (pr.side !== entry.side && beyond(road.cuts, x, y) <= END_SLACK_PX) {
              contacts.push({ lane, road, side: entry.side, s: entry.s, x: entry.x, y: entry.y, dx: entry.dx, dy: entry.dy, path: inside });
              contacts.push({ lane, road, side: pr.side, s: pr.s, x, y, dx: -ux, dy: -uy, path: [[x, y]] });
            }
            entry = undefined;
          } else if (now && entry) {
            const last = inside[inside.length - 1];
            if (Math.hypot(x - last[0], y - last[1]) >= 4) inside.push([x, y]);
          }
          prevInside = now;
          prevPast = beyond(road.cuts, x, y);
        }
      }
    }
  }

  // Pair contacts on opposite sides of the same road, nearest along the road first. A lane can cross a road several times, so pairs are
  // taken greedily and each contact is used once.
  const pairs: { a: Contact; b: Contact; off: number }[] = [];
  for (let i = 0; i < contacts.length; i++)
    for (let j = i + 1; j < contacts.length; j++) {
      const a = contacts[i];
      const b = contacts[j];
      if (a.road !== b.road || a.side === b.side) continue;
      const off = Math.abs(a.s - b.s);
      if (off <= MAX_OFFSET_PX) pairs.push({ a, b, off });
    }
  pairs.sort((p, q) => p.off - q.off || (p.a.lane.key + p.b.lane.key < q.a.lane.key + q.b.lane.key ? -1 : 1));
  const used = new Set<Contact>();
  const out: PlacedCrossing[] = [];
  const placed: { road: RuleRoad; s: number }[] = [];
  const depth = m(3);
  for (const { a, b } of pairs) {
    if (used.has(a) || used.has(b)) continue;
    // The crossing is laid out on (and keyed by) the road shape its middle is on.
    const [mx, my] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
    const pieces = a.road.pieces;
    const road = pieces.find((r) => onRoad(r, mx, my)) ?? pieces.reduce((p, q) => (project(q.points, mx, my).d < project(p.points, mx, my).d ? q : p));
    const half = road.widthPx / 2;
    let s = (project(road.points, a.x, a.y).s + project(road.points, b.x, b.y).s) / 2;
    // A footway beside a bike path makes a second pair at the same place: one crossing covers both.
    if (placed.some((q) => q.road === road && Math.abs(q.s - s) < SAME_ZEBRA_PX)) continue;
    placed.push({ road, s });
    used.add(a);
    used.add(b);
    // A pedestrian zebra goes beside a bike crossing, on the side its path came from.
    const shifted = kind === 'foot' ? clearOfBikes(road, s, bikes, depth) : s;
    const c = pointAt(road.points, shifted);
    // Square to the road: from one edge to the other along the normal. Where the road bends under the crossing (the normal at the midpoint says nothing about
    // how the path crosses) the crossing follows the path instead: both contacts' directions, turned to point the same way across the road.
    let nx = -c.ty;
    let ny = c.tx;
    let cx = c.x;
    let cy = c.y;
    let reach = half - 1;
    const sgn = (v: Contact) => (v.side === a.side ? 1 : -1); // a's direction points into the road from a's side, b's from the other
    let ax_ = a.dx * sgn(a) + b.dx * sgn(b);
    let ay_ = a.dy * sgn(a) + b.dy * sgn(b);
    const al = Math.hypot(ax_, ay_);
    if (al > 0.5 && shifted === s) {
      ax_ /= al;
      ay_ /= al;
      if (ax_ * nx + ay_ * ny < 0) {
        ax_ = -ax_;
        ay_ = -ay_;
      }
      const cos = ax_ * nx + ay_ * ny;
      // A bike crossing always follows the path it continues (it must line up with the drawn lane); a pedestrian zebra only where the road bends under it.
      if (kind === 'bike' ? cos > Math.cos(PATH_AXIS_MAX) : cos < Math.cos(PATH_AXIS_MIN) && cos > Math.cos(PATH_AXIS_MAX)) {
        nx = ax_;
        ny = ay_;
        cx = (a.x + b.x) / 2;
        cy = (a.y + b.y) / 2;
        reach = (half - 1) / cos;
      }
    }
    s = shifted;
    const lanes = [a.lane, b.lane];
    const laneKeys = lanes.map((l) => l.key).sort().join('+');
    const osm = [...new Set([road.osm, a.lane.osm, b.lane.osm])];
    const at = `${laneKeys}@${Math.round(s)}`;
    if (kind === 'foot') {
      out.push({
        road,
        s,
        marks: [
          {
            kind: 'zebra',
            points: [
              { x: cx + nx * reach, y: cy + ny * reach },
              { x: cx - nx * reach, y: cy - ny * reach },
            ],
            depth,
            key: `zebra:foot:${road.key}:${at}`,
            rule: 'marking.zebra.foot',
            osm,
          },
        ],
      });
    } else {
      // Two rows of squares along the crossing, at the edges of the path. The crossing follows the path as drawn: its vertices inside the road
      // (both half-lanes where OSM splits the path at a node on the road), so the rows and the solid band stay with the lane round a bend. With only the
      // two kerb points to go on (a gap in the path) it is the straight line square to the road laid out above.
      const joined = thin([...a.path, ...[...b.path].reverse()]);
      const joinedLength = joined.reduce((t, q, i) => (i ? t + Math.hypot(q[0] - joined[i - 1][0], q[1] - joined[i - 1][1]) : 0), 0);
      const centre: [number, number][] = joined.length >= 3 && joinedLength <= road.widthPx * 2 + 30 ? joined : [[cx - nx * reach, cy - ny * reach], [cx + nx * reach, cy + ny * reach]];
      const width = Math.min(Math.max(a.lane.widthPx, b.lane.widthPx), BIKE_CROSSING_MAX_PX);
      // Rows centred half a square inside the path's edges, so the squares lie within the lane as drawn.
      const w = width / 2 - BIKE_SQUARE_PX / 2;
      const marks: Marking[] = ([1, -1] as const).map((side, i) => ({
        kind: 'line',
        points: offsetLine(centre, w * side),
        dash: BIKE_SQUARE_PX,
        gap: BIKE_SQUARE_GAP_PX,
        style: 'crossing',
        key: `crossing:bike:${road.key}:${at}#${i}`,
        rule: 'marking.crossing.bike',
        osm,
      }));
      out.push({ road, s, marks, centre, widthPx: width });
    }
  }
  return out.sort((p, q) => (p.marks[0].key < q.marks[0].key ? -1 : 1));
}

/** A mapped pedestrian crossing: an OSM `highway=crossing` node on a road way, in map pixels. */
export interface CrossingNode {
  id: number;
  junction?: boolean; // the node is shared with other roads: a crossing only where a bike crossing already marks the arm
  osm: string; // the road way it sits on, `way/ID`
  x: number;
  y: number;
}

const NODE_ZEBRA_ROAD_REACH_PX = 10;
/** A junction node counts for an arm when a bike crossing lies this close (px) to it along the arm. */
const NODE_BIKE_REACH_PX = 70;
/** A node crossing is dropped when another zebra's centre is this close (px). */
const NODE_ZEBRA_DUPLICATE_PX = 26;
/** How far (px) along the road a node zebra may move to get off a bike crossing. */
const NODE_BIKE_SHIFT_PX = 30;

/**
 * Rule `marking.zebra.node`: a crossing mapped as a node where no path reaches both kerbs (sidewalk to sidewalk, as across a side street's mouth).
 * The node only says which road it is on and roughly where; the zebra is laid square to that road's drawn centreline at the node's position along it,
 * edge to edge. A node at a junction (the road's end) is moved along the road until the zebra clears the other carriageways. Nodes marked
 * `crossing:markings=no`/`unmarked`, and ones already covered by `existing` zebras (or an earlier node of this rule) are skipped.
 */
export function nodeCrossings(nodes: (CrossingNode & { tags: Record<string, string> })[], roads: RuleRoad[], existing: Marking[], mPerPx: number, bikes: PlacedCrossing[] = []): Marking[] {
  const depth = 3 / mPerPx;
  const centres: Pt[] = existing.flatMap((mk) => (mk.kind === 'zebra' ? [{ x: (mk.points[0].x + mk.points[1].x) / 2, y: (mk.points[0].y + mk.points[1].y) / 2 }] : []));
  const bands: BikeBand[] = bikes.flatMap((b) => (b.centre && b.widthPx ? [{ pts: b.centre.map(([x, y]) => ({ x, y })), half: b.widthPx / 2 }] : []));
  const out: Marking[] = [];
  for (const n of [...nodes].sort((a, b) => a.id - b.id || (a.osm < b.osm ? -1 : 1))) {
    if (n.tags['crossing:markings'] === 'no' || n.tags.crossing === 'unmarked') continue;
    let best: { road: RuleRoad; d: number; s: number } | undefined;
    for (const road of roads) {
      if (road.osm !== n.osm) continue;
      const pr = project(road.points, n.x, n.y);
      if (pr.d <= NODE_ZEBRA_ROAD_REACH_PX && (!best || pr.d < best.d)) best = { road, d: pr.d, s: pr.s };
    }
    if (!best) {
      if (process.env.DEBUG_ZEBRA) console.log('zebra node', n.id, n.osm, 'no road', Math.round(n.x), Math.round(n.y));
      continue;
    }
    const { road } = best;
    // A junction's node doesn't say which arm is crossed; a bike crossing on the arm does (pedestrians cross beside cyclists).
    if (n.junction && !bikes.some((b) => b.road === road && Math.abs(b.s - best!.s) < NODE_BIKE_REACH_PX)) continue;
    const half = road.widthPx / 2;
    let total = 0;
    for (let i = 1; i < road.points.length; i++) total += Math.hypot(road.points[i][0] - road.points[i - 1][0], road.points[i][1] - road.points[i - 1][1]);
    // Clear of every other carriageway by half the zebra's depth, and of the ground round its ends by half its width too (a round margin, not the road:
    // it keeps node zebras out of the cramped spots where a street ends at a bike path, which this rule can't see).
    const clearAt = (x: number, y: number) => roads.every((o) => o === road || o.osm === road.osm || project(o.points, x, y).d > o.widthPx / 2 + depth / 2 + 1);
    const clear = (s: number) => {
      const c = pointAt(road.points, s);
      return clearAt(c.x, c.y);
    };
    // Away from the nearer end first, in 2 px steps.
    const dir = best.s < total / 2 ? 1 : -1;
    let s = best.s;
    for (let k = 0; k < 40 && !clear(s); k++) s = Math.max(0, Math.min(total, s + dir * 2));
    if (!clear(s)) {
      if (process.env.DEBUG_ZEBRA) console.log('zebra node', n.id, 'not clear', Math.round(n.x), Math.round(n.y));
      continue;
    }
    s = clearOfBikes(road, s, bikes, depth); // beside a bike crossing, not on it
    if (!clear(s)) {
      if (process.env.DEBUG_ZEBRA) console.log('zebra node', n.id, 'not clear beside the bike crossing', Math.round(n.x), Math.round(n.y));
      continue;
    }
    const at = pointAt(road.points, s);
    // `clearOfBikes` only knows where a bike crossing meets this road; one that bends round a corner can still lie under the zebra.
    const laid = besideBikes(
      { a: { x: at.x - at.ty * (half - 1), y: at.y + at.tx * (half - 1) }, b: { x: at.x + at.ty * (half - 1), y: at.y - at.tx * (half - 1) }, depth },
      bands,
      NODE_BIKE_SHIFT_PX,
      (z) => {
        const [mx, my] = [(z.a.x + z.b.x) / 2, (z.a.y + z.b.y) / 2];
        return project(road.points, mx, my).d < 2 && clearAt(mx, my);
      },
    );
    if (!laid) {
      if (process.env.DEBUG_ZEBRA) console.log('zebra node', n.id, 'on a bike crossing', Math.round(at.x), Math.round(at.y));
      continue;
    }
    const c = { ...at, x: (laid.a.x + laid.b.x) / 2, y: (laid.a.y + laid.b.y) / 2 };
    if (centres.some((p) => Math.hypot(p.x - c.x, p.y - c.y) < NODE_ZEBRA_DUPLICATE_PX)) {
      if (process.env.DEBUG_ZEBRA) console.log('zebra node', n.id, 'duplicate', Math.round(c.x), Math.round(c.y));
      continue;
    }
    centres.push({ x: c.x, y: c.y });
    const nx = -c.ty;
    const ny = c.tx;
    out.push({
      kind: 'zebra',
      points: [
        { x: c.x + nx * (half - 1), y: c.y + ny * (half - 1) },
        { x: c.x - nx * (half - 1), y: c.y - ny * (half - 1) },
      ],
      depth,
      key: `zebra:node:${road.key}:node/${n.id}`,
      rule: 'marking.zebra.node',
      osm: [road.osm, `node/${n.id}`],
    });
  }
  return out;
}

/**
 * One zebra per crossing: a path that crosses a street drawn as several road shapes (a dual carriageway's two halves, or a road way that ends at the
 * crossing) gets a zebra from each, and their stripes don't line up. Zebras that `sameCrossing` links (transitively) become one, edge to edge across them all,
 * keyed by the first key in sort order. Other markings pass through.
 */
export function joinZebras(marks: Marking[]): Marking[] {
  type Z = Extract<Marking, { kind: 'zebra' }>;
  const zebras = marks.filter((mk): mk is Z => mk.kind === 'zebra').sort((a, b) => (a.key < b.key ? -1 : 1));
  const line = (z: Z) => ({ a: z.points[0], b: z.points[1], depth: z.depth });
  const parent = zebras.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < zebras.length; i++)
    for (let j = i + 1; j < zebras.length; j++) if (sameCrossing(line(zebras[i]), line(zebras[j]))) parent[find(j)] = find(i);
  const groups = new Map<number, Z[]>();
  zebras.forEach((z, i) => (groups.get(find(i)) ?? groups.set(find(i), []).get(find(i))!).push(z));
  const joined = new Map<Z, Z>();
  for (const g of groups.values()) {
    if (g.length === 1) continue;
    const j = joinedZebra(g.map(line));
    joined.set(g[0], { ...g[0], points: [j.a, j.b], depth: j.depth, osm: [...new Set(g.flatMap((z) => z.osm))] });
    for (const z of g.slice(1)) joined.set(z, z); // marks it as dropped
  }
  return marks.flatMap((mk) => {
    if (mk.kind !== 'zebra' || !joined.has(mk)) return [mk];
    const j = joined.get(mk)!;
    return j === mk ? [] : [j];
  });
}
