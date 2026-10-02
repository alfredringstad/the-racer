// Road signs placed from OSM data, on the right-hand side of the road for the traffic they're meant for:
//   - speed limit signs after junctions where maxspeed changes
//   - give way / stop signs at highway=give_way / highway=stop nodes
//   - one-way signs at the start of one-way streets, no-entry signs at their far end
//   - traffic signals on every approach of signalised junctions (see signals.ts), and at lone highway=traffic_signals nodes
//   - pedestrian crossing signs before marked zebra crossings
// Positions are map pixels. `spotOk` says whether a sign post can stand at a point (sidewalk, not
// blocked by trees, lamps or other signs); if not, nearby spots along the road are tried.

import { pointAlong, type Pt } from '../../src/game/polyline';
import { signFrame, type SignKind } from '../../src/game/signs';
import type { MarkingRoad } from './markings';
import { findSignalJunctions, SIGNAL_REACH_M } from './signals';

export interface Sign {
  /** Stable id for map-editor corrections (see Provenance in markings.ts). */
  key: string;
  /** Generator logic that placed it, e.g. sign.speed.change. */
  rule: string;
  /** OSM elements it was derived from. */
  osm: string[];
  kind: SignKind;
  x: number;
  y: number;
  /** Speed limit for kind 'speed'. */
  value?: number;
  /** Direction of travel of the traffic the sign is for (radians, 0 = east). */
  facing: number;
  /** Pedestrian signals: the signalised junction node whose phases they follow. */
  junction?: number;
  /** Signals: which phase group at its junction this belongs to (0-based), and how many groups there are. */
  group?: number;
  groups?: number;
}

/** Approaches within this angle of each other (as lines, so opposite directions count as parallel) share a phase. */
const GROUP_ANGLE = (35 * Math.PI) / 180;

/** Splits each signalised junction's signals into phase groups: parallel approaches go together. */
function assignSignalGroups(signals: Sign[], peds: Sign[]) {
  const byNode = new Map<string, Sign[]>();
  for (const sg of signals) {
    const node = sg.osm.find((o) => o.startsWith('node/')) ?? sg.key;
    byNode.set(node, [...(byNode.get(node) ?? []), sg]);
  }
  const groupReps = new Map<string, number[]>();
  const line = (a: number) => ((a % Math.PI) + Math.PI) % Math.PI;
  const apart = (a: number, b: number) => {
    const d = Math.abs(line(a) - line(b));
    return Math.min(d, Math.PI - d);
  };
  for (const list of byNode.values()) {
    const reps: number[] = [];
    for (const sg of [...list].sort((a, b) => line(a.facing) - line(b.facing) || a.key.localeCompare(b.key))) {
      let g = reps.findIndex((r) => apart(r, sg.facing) < GROUP_ANGLE);
      if (g < 0) g = reps.push(sg.facing) - 1;
      sg.group = g;
    }
    for (const sg of list) sg.groups = Math.max(2, reps.length);
    groupReps.set(list[0].osm.find((o) => o.startsWith('node/'))!, reps);
  }
  // A crossing runs with the phase whose traffic is closest to perpendicular to the road it crosses, so
  // people walk while the road they cross is red.
  for (const sg of peds) {
    const reps = groupReps.get(`node/${sg.junction}`);
    if (!reps) continue;
    const g = reps.reduce((best, r, i) => (apart(r, sg.facing) > apart(reps[best], sg.facing) ? i : best), 0);
    sg.group = g;
    sg.groups = Math.max(2, reps.length);
  }
}

const MARKED_CROSSINGS = new Set(['marked', 'zebra', 'traffic_signals', 'uncontrolled']);
const NO_SIGN_HIGHWAYS = new Set(['pedestrian', 'service', 'track']);

export function buildSigns(
  roads: MarkingRoad[],
  specialNodes: Map<number, Record<string, string>>,
  mPerPx: number,
  spotOk: (x: number, y: number) => boolean,
): Sign[] {
  const m = (metres: number) => metres / mPerPx;
  const signs: Sign[] = [];
  const taken: Pt[] = [];
  const free = (x: number, y: number) => spotOk(x, y) && taken.every((p) => Math.hypot(p.x - x, p.y - y) > m(1.5));

  /**
   * Puts a sign beside `road`, `s` px along it, on the right of travel direction `travel` (1 = along the
   * point order, -1 = against it). Slides along the road and outwards to find a free spot.
   */
  const place = (road: MarkingRoad, s: number, travel: 1 | -1, kind: SignKind, value: number | undefined, anchor: string, rule: string) => {
    if (signFrame(kind, value) === undefined) return;
    for (const along of [0, m(2), -m(2), m(4), -m(4), m(6)])
      for (const out of [m(1.2), m(2), m(0.6)]) {
        const p = pointAlong(road.points, s + along * travel);
        const dx = p.dx * travel;
        const dy = p.dy * travel;
        const side = road.widthPx / 2 + out;
        const x = p.x - dy * side; // right of travel (y down)
        const y = p.y + dx * side;
        if (!free(x, y)) continue;
        taken.push({ x, y });
        const osm = [`way/${road.id}`, ...(anchor.startsWith('node/') ? [anchor] : [])];
        signs.push({
          key: `${kind}:way/${road.id}:${anchor}:${travel === 1 ? 'fwd' : 'bwd'}`,
          rule,
          osm,
          kind,
          x: Math.round(x * 10) / 10,
          y: Math.round(y * 10) / 10,
          value,
          facing: Math.atan2(dy, dx),
        });
        return;
      }
  };

  /**
   * A pedestrian signal at each end of a crossing of `road` at `s`: on the sidewalk just outside the road edge,
   * beside the zebra. Slides along the road and outwards to find a free spot.
   */
  const placePed = (road: MarkingRoad, s: number, crossingNode: number, junction: number) => {
    const p = pointAlong(road.points, s);
    for (const side of [1, -1] as const) {
      let done = false;
      for (const along of [m(2.2), -m(2.2), m(3.5), -m(3.5)]) {
        for (const out of [m(0.8), m(1.4), m(0.4)]) {
          const q = pointAlong(road.points, s + along);
          const d = road.widthPx / 2 + out;
          const x = q.x - q.dy * d * side;
          const y = q.y + q.dx * d * side;
          if (!free(x, y)) continue;
          taken.push({ x, y });
          signs.push({
            key: `ped_signal:way/${road.id}:node/${crossingNode}:${side === 1 ? 'right' : 'left'}`,
            rule: 'sign.ped_signal.crossing',
            osm: [`way/${road.id}`, `node/${junction}`, `node/${crossingNode}`],
            kind: 'ped_signal',
            x: Math.round(x * 10) / 10,
            y: Math.round(y * 10) / 10,
            facing: Math.atan2(p.dy, p.dx),
            junction,
          });
          done = true;
          break;
        }
        if (done) break;
      }
    }
  };

  // Shared preprocessing: oneway=-1 reversed, distances along each road.
  const prepared = roads.map((raw) => {
    const reversed = raw.tags.oneway === '-1';
    const road = reversed ? { ...raw, nodes: [...raw.nodes].reverse(), points: [...raw.points].reverse() } : raw;
    const t = road.tags;
    const oneway = t.oneway === 'yes' || t.oneway === '-1';
    const roundabout = t.junction === 'roundabout' || t.junction === 'circular';
    const dist = [0];
    for (let i = 1; i < road.points.length; i++)
      dist.push(dist[i - 1] + Math.hypot(road.points[i].x - road.points[i - 1].x, road.points[i].y - road.points[i - 1].y));
    const speed = Number.parseInt(t.maxspeed ?? '', 10);
    return { road, oneway: oneway || roundabout, roundabout, dist, total: dist[dist.length - 1], speed: Number.isFinite(speed) ? speed : undefined };
  });

  // Which roads meet at each node.
  const at = new Map<number, typeof prepared>();
  for (const p of prepared) for (const n of p.road.nodes) at.set(n, [...(at.get(n) ?? []), p]);
  const junctions = new Set<number>();
  for (const [n, list] of at) if (list.length > 1) junctions.add(n); // includes a road meeting itself (listed twice)
  const isJunction = (n: number) => junctions.has(n);
  const signalised = findSignalJunctions(roads, specialNodes, mPerPx);
  const widestAt = (n: number) => Math.max(...(at.get(n) ?? []).map((p) => p.road.widthPx));

  for (const p of prepared) {
    const { road, oneway, dist, total } = p;
    if (NO_SIGN_HIGHWAYS.has(road.tags.highway) || total < m(12)) continue;
    const first = road.nodes[0];
    const last = road.nodes[road.nodes.length - 1];
    const startS = isJunction(first) ? widestAt(first) / 2 + m(3) : m(3);
    const endS = total - (isJunction(last) ? widestAt(last) / 2 + m(3) : m(3));

    // Speed limit: entering this road from a junction where some other road has a different limit.
    if (p.speed !== undefined) {
      const differs = (n: number) => (at.get(n) ?? []).some((q) => q !== p && q.speed !== undefined && q.speed !== p.speed);
      if (differs(first)) place(road, startS, 1, 'speed', p.speed, `node/${first}`, 'sign.speed.change');
      if (!oneway && differs(last)) place(road, endS, -1, 'speed', p.speed, `node/${last}`, 'sign.speed.change');
    }

    // One-way streets: "one way" where you enter, "no entry" facing anyone about to go in the wrong end.
    if (oneway && !p.roundabout) {
      if (isJunction(first)) place(road, startS, 1, 'oneway', undefined, `node/${first}`, 'sign.oneway.entry');
      if (isJunction(last)) place(road, endS, -1, 'no_entry', undefined, `node/${last}`, 'sign.no_entry.exit');
    }

    road.nodes.forEach((n, i) => {
      const tags = specialNodes.get(n);
      const kind = tags?.highway;
      // Give way / stop: for traffic heading into the junction (or past the node in its stated direction).
      if (kind === 'give_way' || kind === 'stop') {
        const dir = tags!.direction ?? tags!['traffic_signals:direction'];
        const back = m(2);
        if (isJunction(n)) {
          if (i > 0) place(road, dist[i] - widestAt(n) / 2 - back, 1, kind, undefined, `node/${n}`, `sign.${kind}.junction`);
          if (!oneway && i < road.nodes.length - 1) place(road, dist[i] + widestAt(n) / 2 + back, -1, kind, undefined, `node/${n}`, `sign.${kind}.junction`);
        } else if (dir === 'backward' && !oneway) place(road, dist[i] + back, -1, kind, undefined, `node/${n}`, `sign.${kind}.node`);
        else place(road, dist[i] - back, 1, kind, undefined, `node/${n}`, `sign.${kind}.node`);
      }
      // Traffic signals: at the stop line of each approach, same spot as the painted line.
      if (signalised.junctions.has(n) || (kind === 'traffic_signals' && !signalised.absorbed.has(n))) {
        const dir = tags?.['traffic_signals:direction'] ?? tags?.direction;
        if (isJunction(n)) {
          const back = widestAt(n) / 2 + m(1);
          if (i > 0) place(road, dist[i] - back, 1, 'signal', undefined, `node/${n}`, 'sign.signal.junction');
          if (!oneway && i < road.nodes.length - 1) place(road, dist[i] + back, -1, 'signal', undefined, `node/${n}`, 'sign.signal.junction');
        } else if (dir === 'backward' && !oneway) place(road, dist[i] + m(1.5), -1, 'signal', undefined, `node/${n}`, 'sign.signal.node');
        else place(road, dist[i] - m(1.5), 1, 'signal', undefined, `node/${n}`, 'sign.signal.node');
      }
      // Pedestrian crossing signs before marked zebras, for each direction of traffic.
      if (kind === 'crossing') {
        const marked = MARKED_CROSSINGS.has(tags!.crossing ?? '') || ['yes', 'zebra'].includes(tags!['crossing:markings'] ?? '');
        const unmarked = ['unmarked', 'informal', 'no'].includes(tags!.crossing ?? '') || tags!['crossing:markings'] === 'no';
        if (!marked || unmarked) return;
        // Crossings at a signalised junction get pedestrian signals; the junction owns the phases.
        const jn = road.nodes.find((n2, j) => signalised.junctions.has(n2) && Math.abs(dist[j] - dist[i]) <= m(SIGNAL_REACH_M));
        if (jn !== undefined) placePed(road, dist[i], n, jn);
        place(road, dist[i] - m(2.5), 1, 'crossing', undefined, `node/${n}`, 'sign.crossing.zebra');
        if (!oneway) place(road, dist[i] + m(2.5), -1, 'crossing', undefined, `node/${n}`, 'sign.crossing.zebra');
      }
    });
  }
  assignSignalGroups(signs.filter((sg) => sg.kind === 'signal'), signs.filter((sg) => sg.kind === 'ped_signal'));
  return signs;
}
