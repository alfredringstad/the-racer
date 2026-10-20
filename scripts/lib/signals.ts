// Which junctions have traffic lights. OSM only tags a highway=traffic_signals node on some approaches (often
// a node a few metres before the junction, or only on the main road), so the tag is used only to find the
// junction; the generator then puts signals and stop lines on every approach itself.
//   - a tagged node that is a junction makes that junction signalised
//   - a tagged node on a road within SIGNAL_REACH_M of a junction (along that road) belongs to that junction
//   - other tagged nodes stay as standalone mid-block signals (handled by the callers as before)

import type { MarkingRoad } from './markings';

/** How far from a junction node a tagged node still counts as that junction's signal. */
export const SIGNAL_REACH_M = 30;
/** Arms of these kinds don't get signals or stop lines at a signalised junction. */
export const NO_SIGNAL_ARMS = new Set(['pedestrian', 'service', 'track', 'footway', 'cycleway', 'path', 'steps']);

export interface SignalJunctions {
  /** Junction nodes that are signalised: every approach gets a signal and a stop line. */
  junctions: Set<number>;
  /** Tagged nodes absorbed into a junction (not junctions themselves); no standalone signal there. */
  absorbed: Set<number>;
}

export function findSignalJunctions(roads: MarkingRoad[], specialNodes: Map<number, Record<string, string>>, mPerPx: number): SignalJunctions {
  // Arms leaving each node, counting only roads that can carry signals: a plain split of one street (2 arms) or a
  // driveway off it (service arms don't count) is not a junction.
  const arms = new Map<number, number>();
  for (const r of roads) {
    if (NO_SIGNAL_ARMS.has(r.tags.highway ?? '')) continue;
    r.nodes.forEach((n, i) => arms.set(n, (arms.get(n) ?? 0) + (i === 0 || i === r.nodes.length - 1 ? 1 : 2)));
  }
  const isJunction = (n: number) => (arms.get(n) ?? 0) > 2;
  const tagged = (n: number) => specialNodes.get(n)?.highway === 'traffic_signals';
  const junctions = new Set<number>();
  const absorbed = new Set<number>();
  const reach = SIGNAL_REACH_M / mPerPx;

  for (const r of roads) {
    if (r.tags.junction === 'roundabout' || r.tags.junction === 'circular') continue;
    const dist = [0];
    for (let i = 1; i < r.points.length; i++) dist.push(dist[i - 1] + Math.hypot(r.points[i].x - r.points[i - 1].x, r.points[i].y - r.points[i - 1].y));
    r.nodes.forEach((n, i) => {
      if (!tagged(n)) return;
      if (isJunction(n)) {
        junctions.add(n);
        return;
      }
      let best: { j: number; d: number } | undefined;
      r.nodes.forEach((n2, j) => {
        const d = Math.abs(dist[j] - dist[i]);
        if (isJunction(n2) && d <= reach && (!best || d < best.d)) best = { j, d };
      });
      if (best) {
        junctions.add(r.nodes[best.j]);
        absorbed.add(n);
      }
    });
  }
  return { junctions, absorbed };
}
