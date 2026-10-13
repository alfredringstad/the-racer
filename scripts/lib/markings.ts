// Road markings inferred from OSM road tags (OSM doesn't map paint itself):
//   - centre lines on two-way roads, lane dividers from lanes=*, bike lanes from cycleway=lane
//   - stop lines at traffic signals / stop signs, "shark teeth" at give-way signs
//   - zebra crossings at marked highway=crossing nodes
//   - turn arrows from turn:lanes before junctions
// Lines stop short of junctions and crossings. Swedish conventions: white paint, traffic on the right.
// Everything here is in map pixels; `mPerPx` converts real-world sizes.

import { findSignalJunctions, NO_SIGNAL_ARMS } from './signals';
import { offsetPolyline, pointAlong, slicePolyline, type Pt } from '../../src/game/polyline';

export interface MarkingRoad {
  id: number;
  nodes: number[];
  points: Pt[]; // px, same length as nodes
  tags: Record<string, string>;
  widthPx: number;
}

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
    | { kind: 'line'; points: Pt[]; dash: number; gap: number; style: 'centre' | 'lane' | 'bike' }
    | { kind: 'stop'; points: [Pt, Pt]; width: number }
    | { kind: 'giveway'; points: [Pt, Pt]; towards: Pt } // teeth point towards `towards` (approaching traffic)
    | { kind: 'zebra'; points: [Pt, Pt]; depth: number } // a→b spans the road; stripes run along the road
    | { kind: 'arrow'; x: number; y: number; angle: number; turn: string }
    | { kind: 'slots'; points: [Pt, Pt]; depth: number; pitch: number } // a→b is the back line of a row of stalls; stalls extend `depth` px along its normal (-dy, dx), one per `pitch`
  );

const NO_PAINT_HIGHWAYS = new Set(['pedestrian', 'living_street', 'service', 'track']);
const MAJOR = new Set(['primary', 'secondary', 'tertiary', 'trunk', 'motorway']);
/** Streets whose centre line is a double solid line (review across the map; add names here). */
const SOLID_CENTRE_STREETS = /^(Kungsgatan|(Norra|Södra|Östra|Västra)? ?Promenaden)$/i;
const DOUBLE_LINE_HALF_GAP = 1.5; // px either side of the centreline
const COBBLE =new Set(['sett', 'cobblestone', 'unhewn_cobblestone', 'paving_stones', 'stone']);
const MARKED_CROSSINGS = new Set(['marked', 'zebra', 'traffic_signals', 'uncontrolled']);

/**
 * @param roadAt  whether a map pixel is drawn as road. Markings are centred on the road as drawn: the
 *                carriageway is snapped to 16px tiles, so it can sit up to half a tile off the OSM centreline.
 */
export function buildMarkings(
  roads: MarkingRoad[],
  specialNodes: Map<number, Record<string, string>>,
  mPerPx: number,
  roadAt?: (x: number, y: number) => boolean,
): Marking[] {
  const m = (metres: number) => metres / mPerPx;
  const out: Marking[] = [];
  if (roadAt) roads = roads.map((r) => ({ ...r, points: recentre(r.points, r.widthPx, roadAt) }));

  // Junctions: nodes used by more than one road (or twice by the same one), with the widest road there.
  const uses = new Map<number, number>();
  const widest = new Map<number, number>();
  for (const r of roads)
    for (const n of r.nodes) {
      uses.set(n, (uses.get(n) ?? 0) + 1);
      widest.set(n, Math.max(widest.get(n) ?? 0, r.widthPx));
    }
  const isJunction = (n: number) => (uses.get(n) ?? 0) > 1;
  // How far the other roads at a junction reach into an arm: a road of half-width h crossing at an angle θ occupies h / sin θ of
  // the arm (so oblique junctions are longer than square ones), capped for near-parallel forks.
  interface Arm { id: number; half: number; dx: number; dy: number }
  const armsAt = new Map<number, Arm[]>();
  for (const r of roads)
    r.nodes.forEach((n, i) => {
      for (const j of [i - 1, i + 1]) {
        if (j < 0 || j >= r.points.length) continue;
        const dx = r.points[j].x - r.points[i].x;
        const dy = r.points[j].y - r.points[i].y;
        const l = Math.hypot(dx, dy) || 1;
        armsAt.set(n, [...(armsAt.get(n) ?? []), { id: r.id, half: r.widthPx / 2, dx: dx / l, dy: dy / l }]);
      }
    });
  /** Distance along the arm leaving node `n` in direction (dx, dy) that the other roads there occupy. */
  const reach = (n: number, ownId: number, dx: number, dy: number) => {
    let c = 0;
    for (const a of armsAt.get(n) ?? []) {
      if (a.id === ownId) continue;
      const sin = Math.abs(dx * a.dy - dy * a.dx);
      if (sin < 0.2 && dx * a.dx + dy * a.dy < 0) continue; // the street carrying on the other way, not a crossing road
      c = Math.max(c, Math.min(a.half / Math.max(sin, 0.35), a.half * 2.5));
    }
    return c;
  };
  const signalised = findSignalJunctions(roads, specialNodes, mPerPx);
  const isCrossing = (n: number) => specialNodes.get(n)?.highway === 'crossing';

  for (const raw of roads) {
    if (raw.points.length < 2) continue;
    // Normalise oneway=-1 so "forward" is always along the point order.
    const reversed = raw.tags.oneway === '-1';
    const road = reversed ? { ...raw, nodes: [...raw.nodes].reverse(), points: [...raw.points].reverse() } : raw;
    const t = road.tags;
    const oneway = t.oneway === 'yes' || t.oneway === '-1' || t.junction === 'roundabout' || t.junction === 'circular';
    const half = road.widthPx / 2;
    const cobbled = COBBLE.has(t.surface ?? '') || t.highway === 'pedestrian' || t.highway === 'living_street';
    const painted = !cobbled && !NO_PAINT_HIGHWAYS.has(t.highway) && t.lane_markings !== 'no' && road.widthPx >= m(6);
    const lanes = Math.max(1, Number.parseInt(t.lanes ?? '', 10) || (oneway ? 1 : 2));
    const fwdLanes = oneway ? lanes : Math.max(1, Number.parseInt(t['lanes:forward'] ?? '', 10) || Math.ceil(lanes / 2));
    const bwdLanes = oneway ? 0 : Math.max(1, lanes - fwdLanes);

    // Distance along the road of every node.
    const dist: number[] = [0];
    for (let i = 1; i < road.points.length; i++)
      dist.push(dist[i - 1] + Math.hypot(road.points[i].x - road.points[i - 1].x, road.points[i].y - road.points[i - 1].y));
    const total = dist[dist.length - 1];

    // --- Longitudinal lines, cut into pieces between junctions/crossings and trimmed back from them.
    const offsets: { d: number; dash: number; gap: number; style: 'centre' | 'lane' | 'bike' }[] = [];
    if (painted) {
      if (!oneway && (lanes >= 2 || MAJOR.has(t.highway))) {
        // OSM has no tag for the centre-line type, so named streets are listed in SOLID_CENTRE_STREETS (double solid line).
        if (SOLID_CENTRE_STREETS.test(t.name ?? '') || t.overtaking === 'no') {
          offsets.push({ d: -DOUBLE_LINE_HALF_GAP, dash: 1, gap: 0, style: 'centre' });
          offsets.push({ d: DOUBLE_LINE_HALF_GAP, dash: 1, gap: 0, style: 'centre' });
        } else offsets.push({ d: 0, dash: m(3), gap: m(6), style: 'centre' });
      }
      const laneDash = { dash: m(3), gap: m(9) };
      if (oneway) for (let k = 1; k < lanes; k++) offsets.push({ d: -half + (k * road.widthPx) / lanes, ...laneDash, style: 'lane' });
      else {
        for (let k = 1; k < fwdLanes; k++) offsets.push({ d: (k * half) / fwdLanes, ...laneDash, style: 'lane' });
        for (let k = 1; k < bwdLanes; k++) offsets.push({ d: -(k * half) / bwdLanes, ...laneDash, style: 'lane' });
      }
    }
    if (!cobbled) {
      const bike = (side: 'left' | 'right') =>
        t[`cycleway:${side}`] === 'lane' || t['cycleway:both'] === 'lane' || (t.cycleway === 'lane' && (side === 'right' || !oneway));
      const inset = Math.min(m(1.6), half * 0.4);
      if (bike('right')) offsets.push({ d: half - inset, dash: m(1), gap: m(1), style: 'bike' });
      if (bike('left')) offsets.push({ d: -(half - inset), dash: m(1), gap: m(1), style: 'bike' });
    }
    if (offsets.length) {
      const cuts = [0];
      for (let i = 1; i < road.nodes.length - 1; i++) if (isJunction(road.nodes[i]) || isCrossing(road.nodes[i])) cuts.push(i);
      cuts.push(road.nodes.length - 1);
      // `towards` is the direction of the arm leaving the node: +1 along the road (start of a piece), -1 back along it (end of a piece).
      const clearance = (i: number, towards: 1 | -1) => {
        const n = road.nodes[i];
        if (isJunction(n)) {
          const [a, b] = [road.points[i], road.points[i + towards]];
          const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          return reach(n, raw.id, (b.x - a.x) / l, (b.y - a.y) / l) + m(1.5);
        }
        if (isCrossing(n)) return m(3);
        return 0;
      };
      for (let k = 1; k < cuts.length; k++) {
        const s0 = dist[cuts[k - 1]] + clearance(cuts[k - 1], 1);
        const s1 = dist[cuts[k]] - clearance(cuts[k], -1);
        if (s1 - s0 < m(4)) continue;
        const piece = slicePolyline(road.points, s0, s1);
        offsets.forEach((o, oi) =>
          out.push({
            kind: 'line',
            points: offsetPolyline(piece, o.d),
            dash: o.dash,
            gap: o.gap,
            style: o.style,
            key: `line:way/${raw.id}:${k}:${o.style}${oi}`,
            rule: `marking.line.${o.style}`,
            osm: [`way/${raw.id}`],
          }),
        );
      }
    }

    // A transverse line across [from, to] (offsets from the centreline) at distance s along the road.
    const across = (s: number, from: number, to: number): [Pt, Pt] => {
      const p = pointAlong(road.points, s);
      const nx = -p.dy;
      const ny = p.dx;
      return [
        { x: p.x + nx * from, y: p.y + ny * from },
        { x: p.x + nx * to, y: p.y + ny * to },
      ];
    };

    // --- Stop lines and give-way teeth.
    road.nodes.forEach((n, i) => {
      const tags = specialNodes.get(n);
      let kind = tags?.highway;
      // Signalised junctions get a stop line on every approach, whichever nodes OSM tagged.
      if (signalised.junctions.has(n)) {
        if (NO_SIGNAL_ARMS.has(t.highway) || t.junction === 'roundabout' || t.junction === 'circular') return;
        kind = 'traffic_signals';
      } else if (kind === 'traffic_signals' && signalised.absorbed.has(n)) return;
      if (kind !== 'traffic_signals' && kind !== 'stop' && kind !== 'give_way') return;
      const dir = tags?.['traffic_signals:direction'] ?? tags?.direction;
      // Which side of the road gets the line: approaching traffic. At a junction node, each approach
      // gets its own line set back from the junction.
      const lines: { s: number; from: number; to: number; travel: 1 | -1 }[] = [];
      const armReach = (towards: 1 | -1) => {
        const [a, b] = [road.points[i], road.points[i + towards]];
        if (!b) return (widest.get(n) ?? road.widthPx) / 2;
        const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        return reach(n, raw.id, (b.x - a.x) / l, (b.y - a.y) / l);
      };
      if (isJunction(n)) {
        const back = armReach(-1) + m(1);
        const ahead = armReach(1) + m(1);
        // The stop line must lie on clear road: not inside the box of the junction at the other end of a short stretch.
        const reachOf = (idx: number, towards: 1 | -1) => {
          const [a, b] = [road.points[idx], road.points[idx + towards]];
          if (!b) return 0;
          const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          return reach(road.nodes[idx], raw.id, (b.x - a.x) / l, (b.y - a.y) / l);
        };
        let prev = i - 1;
        while (prev > 0 && !isJunction(road.nodes[prev])) prev--;
        let next = i + 1;
        while (next < road.nodes.length - 1 && !isJunction(road.nodes[next])) next++;
        const clearBehind = i === 0 || !isJunction(road.nodes[prev]) || dist[i] - back > dist[prev] + reachOf(prev, 1) + m(1);
        const clearAhead = i === road.nodes.length - 1 || !isJunction(road.nodes[next]) || dist[i] + ahead < dist[next] - reachOf(next, -1) - m(1);
        if (i > 0 && dist[i] - back > 0 && clearBehind) lines.push({ s: dist[i] - back, from: oneway ? -half : 0, to: half, travel: 1 });
        if (!oneway && i < road.nodes.length - 1 && dist[i] + ahead < total && clearAhead) lines.push({ s: dist[i] + ahead, from: -half, to: 0, travel: -1 });
      } else if (dir === 'backward' && !oneway) lines.push({ s: dist[i], from: -half, to: 0, travel: -1 });
      else if (dir === 'forward' || oneway) lines.push({ s: dist[i], from: oneway ? -half : 0, to: half, travel: 1 });
      else lines.push({ s: dist[i], from: -half, to: half, travel: 1 });
      for (const l of lines) {
        const pts = across(l.s, l.from + 1, l.to - 1);
        const dirKey = l.travel === 1 ? 'fwd' : 'bwd';
        const prov = { osm: [`way/${raw.id}`, `node/${n}`], rule: `marking.${kind === 'give_way' ? 'giveway' : 'stop'}.${kind}` };
        if (kind === 'give_way') {
          const p = pointAlong(road.points, l.s);
          out.push({ kind: 'giveway', points: pts, towards: { x: -p.dx * l.travel, y: -p.dy * l.travel }, key: `giveway:way/${raw.id}:node/${n}:${dirKey}`, ...prov });
        } else out.push({ kind: 'stop', points: pts, width: Math.max(2, Math.round(m(0.4))), key: `stop:way/${raw.id}:node/${n}:${dirKey}`, ...prov });
      }
    });

    // --- Zebra crossings.
    road.nodes.forEach((n, i) => {
      const tags = specialNodes.get(n);
      if (tags?.highway !== 'crossing') return;
      const marked = MARKED_CROSSINGS.has(tags.crossing ?? '') || ['yes', 'zebra'].includes(tags['crossing:markings'] ?? '') || tags.crossing_ref === 'zebra';
      const unmarked = ['unmarked', 'informal', 'no'].includes(tags.crossing ?? '') || tags['crossing:markings'] === 'no';
      if (!marked || unmarked) return;
      out.push({
        kind: 'zebra',
        points: across(dist[i], -half + 1, half - 1),
        depth: m(3),
        key: `zebra:way/${raw.id}:node/${n}`,
        rule: 'marking.zebra',
        osm: [`way/${raw.id}`, `node/${n}`],
      });
    });

    // --- Turn arrows from turn:lanes, a little before the junction the lanes lead to.
    const arrows = (value: string | undefined, travel: 1 | -1, laneCentres: number[]) => {
      if (!value || !painted) return;
      const turns = value.split('|');
      if (turns.length !== laneCentres.length) return;
      // Travel forward → junction at the end; backward → junction at the start.
      const endNode = travel === 1 ? road.nodes[road.nodes.length - 1] : road.nodes[0];
      if (!isJunction(endNode) || total < m(20)) return;
      const endIdx = travel === 1 ? road.nodes.length - 1 : 0;
      const [a, b] = [road.points[endIdx], road.points[endIdx - travel]];
      const bl = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const back = reach(endNode, raw.id, (b.x - a.x) / bl, (b.y - a.y) / bl) + m(9);
      const s = travel === 1 ? total - back : back;
      const p = pointAlong(road.points, s);
      turns.forEach((turn, k) => {
        if (!turn || turn === 'none') return;
        const off = laneCentres[k];
        out.push({
          kind: 'arrow',
          x: p.x - p.dy * off,
          y: p.y + p.dx * off,
          angle: Math.atan2(p.dy * travel, p.dx * travel),
          turn,
          key: `arrow:way/${raw.id}:${travel === 1 ? 'fwd' : 'bwd'}:${k}`,
          rule: 'marking.arrow',
          osm: [`way/${raw.id}`],
        });
      });
    };
    // Lanes are listed left to right as seen by the driver.
    if (oneway) arrows(t['turn:lanes'], 1, Array.from({ length: lanes }, (_, k) => -half + ((k + 0.5) * road.widthPx) / lanes));
    else {
      arrows(t['turn:lanes:forward'], 1, Array.from({ length: fwdLanes }, (_, k) => ((k + 0.5) * half) / fwdLanes));
      arrows(t['turn:lanes:backward'], -1, Array.from({ length: bwdLanes }, (_, k) => -((k + 0.5) * half) / bwdLanes));
    }
  }
  return mergeZebras(clipAtCrossings(out, roads, m));
}

/**
 * Dashed lines never run through the body of a road that crosses them, whatever the junction nodes say (oblique and offset
 * junctions have their crossing point away from the node): each line is cut wherever it lies within another road's carriageway,
 * unless that road runs the same way (a fork or a parallel carriageway). Pieces under 4 m are dropped. The first piece keeps the
 * line's key, later ones get a `#n` suffix.
 */
function clipAtCrossings(marks: Marking[], roads: MarkingRoad[], m: (metres: number) => number): Marking[] {
  const margin = m(1);
  const bbox = roads.map((r) => ({
    x0: Math.min(...r.points.map((p) => p.x)) - r.widthPx / 2 - margin,
    y0: Math.min(...r.points.map((p) => p.y)) - r.widthPx / 2 - margin,
    x1: Math.max(...r.points.map((p) => p.x)) + r.widthPx / 2 + margin,
    y1: Math.max(...r.points.map((p) => p.y)) + r.widthPx / 2 + margin,
  }));
  const out: Marking[] = [];
  for (const mk of marks) {
    if (mk.kind !== 'line') {
      out.push(mk);
      continue;
    }
    const ownId = Number(/^way\/(\d+)/.exec(mk.osm[0] ?? '')?.[1]);
    const lx0 = Math.min(...mk.points.map((p) => p.x));
    const ly0 = Math.min(...mk.points.map((p) => p.y));
    const lx1 = Math.max(...mk.points.map((p) => p.x));
    const ly1 = Math.max(...mk.points.map((p) => p.y));
    const others = roads.filter((r, i) => r.id !== ownId && bbox[i].x1 >= lx0 && bbox[i].x0 <= lx1 && bbox[i].y1 >= ly0 && bbox[i].y0 <= ly1);
    if (!others.length) {
      out.push(mk);
      continue;
    }
    // Is this point of the line inside a crossing road's body?
    const blocked = (p: Pt, dx: number, dy: number) =>
      others.some((r) => {
        for (let i = 1; i < r.points.length; i++) {
          const a = r.points[i - 1];
          const b = r.points[i];
          const ex = b.x - a.x;
          const ey = b.y - a.y;
          const len2 = ex * ex + ey * ey || 1e-9;
          const t = Math.max(0, Math.min(1, ((p.x - a.x) * ex + (p.y - a.y) * ey) / len2));
          if (Math.hypot(p.x - a.x - t * ex, p.y - a.y - t * ey) > r.widthPx / 2 + margin) continue;
          const l = Math.sqrt(len2);
          if (Math.abs(dx * (ey / l) - dy * (ex / l)) > 0.3) return true; // crosses at more than ~17°
        }
        return false;
      });
    // Walk the line in 2 px steps and keep the stretches outside every crossing road.
    const pieces: Pt[][] = [];
    let cur: Pt[] = [];
    const flush = () => {
      if (cur.length > 1 && Math.hypot(cur[cur.length - 1].x - cur[0].x, cur[cur.length - 1].y - cur[0].y) >= m(4)) pieces.push(cur);
      cur = [];
    };
    for (let i = 1; i < mk.points.length; i++) {
      const a = mk.points[i - 1];
      const b = mk.points[i];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const dx = (b.x - a.x) / (len || 1);
      const dy = (b.y - a.y) / (len || 1);
      const steps = Math.max(1, Math.ceil(len / 2));
      for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
        const p = { x: a.x + (dx * len * k) / steps, y: a.y + (dy * len * k) / steps };
        if (blocked(p, dx, dy)) flush();
        else cur.push(p);
      }
    }
    flush();
    pieces.forEach((pts, n) => out.push({ ...mk, points: pts, key: n ? `${mk.key}#${n}` : mk.key }));
  }
  return out;
}

// Zebra crossings come from `highway=crossing` nodes, one per mapped way. Where several ways share a crossing
// (a junction node used by two ways, or the two carriageways of a dual road) the same crossing is generated
// several times, stacked or end to end. Zebras that run in the same direction, sit within a stripe's depth of
// each other along the road, and overlap or nearly touch across it are merged into one that spans them all.
const ZEBRA_MAX_ANGLE = (25 * Math.PI) / 180; // runs "in the same direction"
const ZEBRA_MAX_OFFSET_PX = 28; // along the road, between their centre lines (≈ one stripe depth)
const ZEBRA_MAX_GAP_PX = 48; // across the road, between the end of one and the start of the next (a median)
const ZEBRA_AXIS_SNAP = (4 * Math.PI) / 180; // near-axis crossings are made exactly axis-aligned (the world is rotated onto the grid)

type Zebra = Extract<Marking, { kind: 'zebra' }>;

export function mergeZebras(marks: Marking[]): Marking[] {
  const zebras = marks.filter((x): x is Zebra => x.kind === 'zebra').sort((a, b) => (a.key < b.key ? -1 : 1));
  const dir = (z: Zebra) => {
    const dx = z.points[1].x - z.points[0].x;
    const dy = z.points[1].y - z.points[0].y;
    const l = Math.hypot(dx, dy) || 1;
    return { x: dx / l, y: dy / l };
  };
  const parent = zebras.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < zebras.length; i++)
    for (let j = i + 1; j < zebras.length; j++) {
      const a = zebras[i];
      const b = zebras[j];
      const u = dir(a);
      const v = dir(b);
      const angle = Math.acos(Math.min(1, Math.abs(u.x * v.x + u.y * v.y)));
      if (angle > ZEBRA_MAX_ANGLE) continue;
      const ca = { x: (a.points[0].x + a.points[1].x) / 2, y: (a.points[0].y + a.points[1].y) / 2 };
      const cb = { x: (b.points[0].x + b.points[1].x) / 2, y: (b.points[0].y + b.points[1].y) / 2 };
      const offset = Math.abs((cb.x - ca.x) * -u.y + (cb.y - ca.y) * u.x);
      if (offset > ZEBRA_MAX_OFFSET_PX) continue;
      const along = (z: Zebra) => z.points.map((q) => (q.x - ca.x) * u.x + (q.y - ca.y) * u.y).sort((p, q) => p - q);
      const [a0, a1] = along(a);
      const [b0, b1] = along(b);
      if (Math.max(a0, b0) - Math.min(a1, b1) > ZEBRA_MAX_GAP_PX) continue;
      parent[find(j)] = find(i);
    }
  const groups = new Map<number, Zebra[]>();
  zebras.forEach((z, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), z]));
  const merged: Zebra[] = [...groups.values()].map((g) => {
    const first = g[0];
    let u = dir(first);
    if (g.length > 1) {
      // Average direction (aligned with the first's), centre line at the mean offset, extent = union of the ends.
      let sx = 0;
      let sy = 0;
      for (const z of g) {
        const d = dir(z);
        const sign = d.x * u.x + d.y * u.y < 0 ? -1 : 1;
        const l = Math.hypot(z.points[1].x - z.points[0].x, z.points[1].y - z.points[0].y);
        sx += d.x * sign * l;
        sy += d.y * sign * l;
      }
      const l = Math.hypot(sx, sy) || 1;
      u = { x: sx / l, y: sy / l };
    }
    const o = first.points[0];
    const nrm = { x: -u.y, y: u.x };
    const ends = g.flatMap((z) => z.points);
    const ts = ends.map((q) => (q.x - o.x) * u.x + (q.y - o.y) * u.y);
    const off = ends.reduce((sum, q) => sum + (q.x - o.x) * nrm.x + (q.y - o.y) * nrm.y, 0) / ends.length;
    let t0 = Math.min(...ts);
    let t1 = Math.max(...ts);
    let ux = u.x;
    let uy = u.y;
    // Near-axis-aligned: make it exactly so, about the middle of the crossing.
    const ang = Math.atan2(uy, ux);
    const snapped = Math.round(ang / (Math.PI / 2)) * (Math.PI / 2);
    const cx0 = o.x + nrm.x * off + ux * ((t0 + t1) / 2);
    const cy0 = o.y + nrm.y * off + uy * ((t0 + t1) / 2);
    if (Math.abs(ang - snapped) <= ZEBRA_AXIS_SNAP) [ux, uy] = [Math.round(Math.cos(snapped)), Math.round(Math.sin(snapped))];
    const half = (t1 - t0) / 2;
    t0 = -half;
    t1 = half;
    const r1 = (v: number) => Math.round(v * 10) / 10;
    return {
      ...first,
      points: [
        { x: r1(cx0 + ux * t0), y: r1(cy0 + uy * t0) },
        { x: r1(cx0 + ux * t1), y: r1(cy0 + uy * t1) },
      ],
      depth: Math.max(...g.map((z) => z.depth)),
      osm: [...new Set(g.flatMap((z) => z.osm))].sort(),
    };
  });
  console.log(`Zebra crossings: ${zebras.length} generated, ${merged.length} after merging duplicates`);
  return [...marks.filter((x) => x.kind !== 'zebra'), ...merged];
}


/** Width tolerance when matching a drawn carriageway to a road's own width (merged roads are wider). */
const WIDTH_TOLERANCE = 20;
/** Tile snapping can shift a road by at most half a tile; bigger measured offsets are mis-measurements. */
const MAX_SHIFT = 9;
/** Only recentre a road if at least this share of its samples saw a clean single carriageway. */
const MIN_CLEAN_SHARE = 0.5;

/**
 * Shifts a centreline sideways onto the middle of the drawn carriageway. Per segment, the drawn road is
 * scanned left and right at several points; the median offset is used, ignoring samples where the drawn
 * road is much wider or narrower than this road (overlapping roads, car parks, junctions).
 */
function recentre(points: Pt[], widthPx: number, roadAt: (x: number, y: number) => boolean): Pt[] {
  if (points.length < 2) return points;
  const limit = widthPx + WIDTH_TOLERANCE + 4;
  const segOffsets: (number | undefined)[] = [];
  let tried = 0;
  let clean = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (!len) {
      segOffsets.push(undefined);
      continue;
    }
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const nx = -uy; // right of travel (y down)
    const ny = ux;
    const samples: number[] = [];
    const step = Math.min(8, len / 2);
    for (let s = step / 2; s < len; s += step) {
      const x = a.x + ux * s;
      const y = a.y + uy * s;
      if (!roadAt(x, y)) continue;
      tried++;
      let left = 0;
      let right = 0;
      while (left < limit && roadAt(x - nx * (left + 1), y - ny * (left + 1))) left++;
      while (right < limit && roadAt(x + nx * (right + 1), y + ny * (right + 1))) right++;
      if (left >= limit || right >= limit || Math.abs(left + right + 1 - widthPx) > WIDTH_TOLERANCE) continue;
      clean++;
      samples.push(Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, (right - left) / 2)));
    }
    samples.sort((p, q) => p - q);
    segOffsets.push(samples.length ? samples[Math.floor(samples.length / 2)] : undefined);
  }
  // Mostly merged with other roads or car parks: the measurements aren't trustworthy, keep the OSM line.
  if (!tried || clean / tried < MIN_CLEAN_SHARE) return points;
  // Segments without a usable measurement borrow from their neighbours (or stay put).
  const known = segOffsets.map((o, i) => ({ o, i })).filter((e) => e.o !== undefined);
  if (!known.length) return points;
  const segOff = segOffsets.map((o, i) => o ?? known.reduce((best, e) => (Math.abs(e.i - i) < Math.abs(best.i - i) ? e : best)).o!);
  // Each vertex moves by the average of its two segments, along the same mitred normal offsetPolyline uses.
  const unit = offsetPolyline(points, 1);
  return points.map((p, i) => {
    const off = i === 0 ? segOff[0] : i === points.length - 1 ? segOff[segOff.length - 1] : (segOff[i - 1] + segOff[i]) / 2;
    return { x: p.x + (unit[i].x - p.x) * off, y: p.y + (unit[i].y - p.y) * off };
  });
}
