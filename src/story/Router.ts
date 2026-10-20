import type { Pt } from '../game/polyline';

/** One drivable street from the map's `streets` layer: a polyline, `oneway` 0 = both ways, 1 = in the drawing direction, -1 = against it. */
export interface Road {
  name: string;
  pts: Pt[];
  oneway: number;
  roundabout: boolean;
}

export type Turn = 'left' | 'right' | 'straight' | 'uturn' | 'roundabout' | 'arrive';

export interface Guidance {
  turn: Turn;
  /** Swedish instruction, without the distance. */
  text: string;
  /** Metres to the manoeuvre (or to the goal for `straight` and `arrive`). */
  metres: number;
}

interface Edge {
  to: number;
  len: number;
  road: number;
}

/** A turn smaller than this counts as going straight on. */
const STRAIGHT_DEG = 32;
/** Turns beyond this are U-turns. */
const UTURN_DEG = 150;
/** A start point behind the van costs this much extra, so the route prefers the end it is driving towards. */
const BEHIND_PENALTY = 90;
/** Within this many px of the goal (about 6 m) the guide says you have arrived. */
const ARRIVED_PX = 45;
/** A manoeuvre further off than this is not announced yet: the guide says to follow the street. */
const FAR_METRES = 300;

const key = (p: Pt) => `${Math.round(p.x)},${Math.round(p.y)}`;
const ORDINAL = ['nästa gata', 'andra gatan', 'tredje gatan'];

/**
 * Turn-by-turn directions over the street network. Streets meet where OSM ways share a vertex, the same graph the NPC cars drive.
 * `guide` finds the shortest route from the van to a goal and describes the next manoeuvre ("Ta nästa gata till vänster").
 */
export class Router {
  private pos: Pt[] = [];
  private adj: Edge[][] = [];
  private ids = new Map<string, number>();
  /** Undirected neighbours of each node, for counting side streets. */
  private nbrs: Set<number>[] = [];
  private roads: Road[];
  /** Nodes that stand on a roundabout ring, and whether the ring edge between two nodes exists. */
  private ring = new Set<string>();

  constructor(roads: Road[], private metresPerPx: number) {
    this.roads = roads;
    const node = (p: Pt) => {
      const k = key(p);
      let id = this.ids.get(k);
      if (id === undefined) {
        id = this.pos.length;
        this.ids.set(k, id);
        this.pos.push({ x: Math.round(p.x), y: Math.round(p.y) });
        this.adj.push([]);
        this.nbrs.push(new Set());
      }
      return id;
    };
    roads.forEach((r, ri) => {
      for (let i = 1; i < r.pts.length; i++) {
        const a = node(r.pts[i - 1]);
        const b = node(r.pts[i]);
        if (a === b) continue;
        const len = Math.hypot(this.pos[b].x - this.pos[a].x, this.pos[b].y - this.pos[a].y);
        if (r.oneway >= 0) this.adj[a].push({ to: b, len, road: ri });
        if (r.oneway <= 0) this.adj[b].push({ to: a, len, road: ri });
        this.nbrs[a].add(b);
        this.nbrs[b].add(a);
        if (r.roundabout) {
          this.ring.add(`${a}>${b}`);
          this.ring.add(`${b}>${a}`);
        }
      }
    });
  }

  /** Nearest point on any street to p: the segment's end nodes and the distance to the street. */
  private snap(p: Pt) {
    let best: { a: number; b: number; t: number; d: number; road: number } | undefined;
    for (let a = 0; a < this.adj.length; a++)
      for (const e of this.adj[a]) {
        const b = e.to;
        if (b < a && this.adj[b].some((x) => x.to === a && x.road === e.road)) continue; // undirected edges once
        const ax = this.pos[a].x;
        const ay = this.pos[a].y;
        const dx = this.pos[b].x - ax;
        const dy = this.pos[b].y - ay;
        const l2 = dx * dx + dy * dy || 1e-9;
        const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / l2));
        const d = Math.hypot(p.x - ax - t * dx, p.y - ay - t * dy);
        if (!best || d < best.d) best = { a, b, t, d, road: e.road };
      }
    return best;
  }

  /** Shortest route from p (heading `heading` rad) to goal as node ids, or undefined if the goal cannot be reached. */
  private route(p: Pt, heading: number, goal: Pt): { path: number[]; startRoad: number } | undefined {
    const s = this.snap(p);
    const g = this.snap(goal);
    if (!s || !g) return undefined;
    const n = this.pos.length;
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const heap: [number, number][] = []; // [cost, node] binary min-heap
    const push = (c: number, v: number) => {
      heap.push([c, v]);
      let i = heap.length - 1;
      while (i > 0) {
        const par = (i - 1) >> 1;
        if (heap[par][0] <= heap[i][0]) break;
        [heap[par], heap[i]] = [heap[i], heap[par]];
        i = par;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1;
          const r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    const fx = Math.cos(heading);
    const fy = Math.sin(heading);
    // Start: the end of the nearest segment the van can drive to (not against a one-way), the one ahead preferred.
    const drivable = (from: number, to: number) => this.adj[from].some((e) => e.to === to);
    const anyWay = drivable(s.a, s.b) || drivable(s.b, s.a);
    for (const [node, other] of [[s.a, s.b], [s.b, s.a]]) {
      // Reaching `node` drives along the segment from `other`'s side, so it must be allowed that way (unless the van stands on a one-way going the wrong way: then either end will do).
      if (anyWay && !drivable(other, node)) continue;
      const q = this.pos[node];
      const behind = (q.x - p.x) * fx + (q.y - p.y) * fy < 0;
      const c = Math.hypot(q.x - p.x, q.y - p.y) + (behind ? BEHIND_PENALTY : 0);
      if (c < dist[node]) {
        dist[node] = c;
        push(c, node);
      }
    }
    while (heap.length) {
      const [c, u] = pop();
      if (c > dist[u]) continue;
      for (const e of this.adj[u]) {
        const nc = c + e.len;
        if (nc < dist[e.to]) {
          dist[e.to] = nc;
          prev[e.to] = u;
          push(nc, e.to);
        }
      }
    }
    // End: whichever end of the goal's nearest segment is cheapest, counting the walk from there to the goal.
    let end = -1;
    let endCost = Infinity;
    for (const node of [g.a, g.b]) {
      const c = dist[node] + Math.hypot(this.pos[node].x - goal.x, this.pos[node].y - goal.y) + 0.001 * Math.hypot(this.pos[node].x - goal.x, this.pos[node].y - goal.y); // ties go to the end nearer the goal
      if (c < endCost) {
        endCost = c;
        end = node;
      }
    }
    if (end < 0 || !isFinite(endCost)) return undefined;
    const path: number[] = [];
    for (let v = end; v >= 0; v = prev[v]) path.push(v);
    return { path: path.reverse(), startRoad: s.road };
  }

  private edgeBetween(a: number, b: number) {
    return this.adj[a].find((e) => e.to === b);
  }

  /** Describes the next manoeuvre on the way from `p` to `goal`. */
  guide(p: Pt, heading: number, goal: Pt): Guidance | undefined {
    const straightToGoal = Math.hypot(goal.x - p.x, goal.y - p.y);
    if (straightToGoal < ARRIVED_PX) return { turn: 'arrive', text: 'Du är framme', metres: Math.round(straightToGoal * this.metresPerPx) };
    const found = this.route(p, heading, goal);
    if (!found) return { turn: 'straight', text: 'Kör mot målet', metres: Math.round(straightToGoal * this.metresPerPx) };
    const { path, startRoad } = found;
    // Far from the next manoeuvre: just say which street to follow, with the distance to the turn.
    const far = (g: Guidance): Guidance => {
      if (g.metres <= FAR_METRES || g.turn === 'arrive') return g;
      const name = this.roads[startRoad]?.name;
      return { turn: 'straight', text: name ? `Följ ${name}` : 'Fortsätt rakt fram', metres: g.metres };
    };

    const dirOf = (a: Pt, b: Pt) => {
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
    };
    const signedDeg = (a: Pt, b: Pt) => (Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y) * 180) / Math.PI; // + = clockwise = right on screen
    const turnOf = (deg: number, min = STRAIGHT_DEG): Turn => (Math.abs(deg) < min ? 'straight' : Math.abs(deg) > UTURN_DEG ? 'uturn' : deg > 0 ? 'right' : 'left');
    const metres = (px: number) => Math.round(px * this.metresPerPx);

    // Streets bend gradually, so a turn is the change of direction over a stretch of road either side of the junction, not at one vertex.
    const line: Pt[] = [p, ...path.map((n) => this.pos[n]), goal];
    const SPAN = 40;
    const along = (k: number, dir: 1 | -1): Pt => {
      let at = line[k];
      let left = SPAN;
      for (let j = k + dir; j >= 0 && j < line.length; j += dir) {
        const l = Math.hypot(line[j].x - at.x, line[j].y - at.y);
        if (l >= left) return { x: at.x + ((line[j].x - at.x) * left) / (l || 1), y: at.y + ((line[j].y - at.y) * left) / (l || 1) };
        left -= l;
        at = line[j];
      }
      return at;
    };
    const dirIn = (i: number) => dirOf(along(i + 1, -1), line[i + 1]);
    const dirOut = (i: number) => dirOf(line[i + 1], along(i + 1, 1));

    // Distance along the route to each node.
    let travelled = Math.hypot(this.pos[path[0]].x - p.x, this.pos[path[0]].y - p.y);
    // Driving away from the first node means the route begins by turning round.
    const first = dirOf(p, this.pos[path[0]]);
    const heading0 = { x: Math.cos(heading), y: Math.sin(heading) };
    if (travelled > 12 && first.x * heading0.x + first.y * heading0.y < -0.5)
      return { turn: 'uturn', text: 'Gör en laglig u-sväng', metres: metres(travelled) };

    // For each junction passed straight through: which sides (-1 left, +1 right) have a street leaving it.
    const passed: Set<number>[] = [];
    for (let i = 0; i < path.length; i++) {
      const node = path[i];
      const into = i === 0 && travelled <= 3 ? first : dirIn(i);
      const nextPt = i + 1 < path.length ? this.pos[path[i + 1]] : goal;
      const out = dirOut(i);
      const last = i + 1 >= path.length;
      // A junction, or a bend where the street changes name.
      const roadIn = i > 0 ? this.edgeBetween(path[i - 1], node)?.road ?? startRoad : startRoad;
      const nameChange = !last && this.roads[roadIn]?.name !== this.roads[this.edgeBetween(node, path[i + 1])?.road ?? 0]?.name;
      const deg2 = this.nbrs[node].size >= 3 || nameChange;
      const cameOnRing = i > 0 ? this.ring.has(`${path[i - 1]}>${path[i]}`) : !!this.roads[startRoad]?.roundabout;
      const enters = !last && this.ring.has(`${path[i]}>${path[i + 1]}`) && !cameOnRing && (i > 0 || travelled > 3);
      if (enters) {
        // Count the exits: ring nodes passed where another street leaves, up to the one the route takes.
        let exit = 0;
        let j = i + 1;
        for (; j < path.length; j++) {
          const here = path[j];
          const leaves = j + 1 >= path.length || !this.ring.has(`${path[j]}>${path[j + 1]}`);
          const others = [...this.nbrs[here]].filter((q) => !this.ring.has(`${here}>${q}`)).length;
          if (leaves || others > 0) exit++;
          if (leaves) break;
        }
        const street = this.streetAfter(path, Math.min(j, path.length - 1));
        return far({ turn: 'roundabout', text: `I rondellen, ta ${exit === 1 ? 'första' : exit === 2 ? 'andra' : exit === 3 ? 'tredje' : exit === 4 ? 'fjärde' : `${exit}:e`} avfarten${street ? ` mot ${street}` : ''}`, metres: metres(travelled) });
      }
      if (deg2 && (i > 0 || travelled > 3) && Math.hypot(nextPt.x - this.pos[node].x, nextPt.y - this.pos[node].y) > 6) {
        const deg = signedDeg(into, out);
        const turn = turnOf(deg, !last && nameChange ? 20 : STRAIGHT_DEG); // a bend into another street counts at a smaller angle
        if (turn !== 'straight' && !cameOnRing) {
          const side = turn === 'left' ? 'vänster' : 'höger';
          const name = last ? undefined : this.roads[this.edgeBetween(path[i], path[i + 1])?.road ?? 0]?.name;
          // "Second street on the left": the junctions already passed that had a street on this side, plus this one.
          const sideStreets = passed.filter((sides) => sides.has(Math.sign(deg))).length;
          const place = turn === 'uturn' ? 'Gör en laglig u-sväng' : sideStreets < ORDINAL.length ? `Ta ${ORDINAL[sideStreets]} till ${side}` : `Sväng ${side}`;
          return far({ turn, text: `${place}${name && turn !== 'uturn' ? `: ${name}` : ''}`, metres: metres(travelled) });
        }
        // Went straight on: remember which sides had a street leaving.
        const sides = new Set<number>();
        for (const q of this.nbrs[node]) {
          if ((i > 0 && q === path[i - 1]) || (!last && q === path[i + 1])) continue;
          const a = signedDeg(into, dirOf(this.pos[node], this.pos[q]));
          if (Math.abs(a) >= STRAIGHT_DEG && Math.abs(a) < UTURN_DEG) sides.add(Math.sign(a));
        }
        passed.push(sides);
      }
      if (!last) travelled += Math.hypot(this.pos[path[i + 1]].x - this.pos[node].x, this.pos[path[i + 1]].y - this.pos[node].y);
      else travelled += Math.hypot(goal.x - this.pos[node].x, goal.y - this.pos[node].y);
    }
    return { turn: 'straight', text: 'Fortsätt rakt fram', metres: metres(travelled) };
  }

  /** Dev: the route as street names and node positions. */
  debugRoute(p: Pt, heading: number, goal: Pt) {
    const f = this.route(p, heading, goal);
    return f && f.path.map((n, i) => `${this.pos[n].x},${this.pos[n].y} deg${this.nbrs[n].size} ${i > 0 ? this.roads[this.edgeBetween(f.path[i - 1], n)?.road ?? 0]?.name : '(start)'}`);
  }

  /** Name of the street the route follows after node index `i`. */
  private streetAfter(path: number[], i: number) {
    for (let k = Math.max(0, i - 1); k + 1 < path.length; k++) {
      const e = this.edgeBetween(path[k], path[k + 1]);
      if (e && !this.roads[e.road].roundabout) return this.roads[e.road].name;
    }
    return undefined;
  }
}
