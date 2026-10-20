import { NodeSnapper } from './nodes';
import type { Pt } from './polyline';

/** A destination is picked this far (px) from where the traveller plans from. */
const GOAL_MIN = 500;
const GOAL_MAX = 2600;
/** Random nodes looked at (a distance check each) to find up to GOAL_TRIES in the band; those are routed. */
const GOAL_SAMPLES = 60;
const GOAL_TRIES = 6;
/** A planned move never turns back on itself: dot product of the directions of two successive segments must exceed this. */
const NO_REVERSE = -0.7;

/** A step along a street: from vertex `from` to the adjacent `to`. */
export interface Step {
  s: number;
  from: number;
  to: number;
}

/** What a traveller keeps between junctions: `plan[0]` is the segment after its current one; `goal` the junction node it heads for, or -1. */
export interface RouteState {
  plan: Step[];
  goal: number;
}

export interface PlannerStreet {
  pts: Pt[];
  /** 1: one-way in drawing order, -1: one-way against it, 0: both ways. */
  oneway: number;
}

/**
 * Destinations for traffic on the street network (cars, cyclists). Streets meet at snapped junction nodes; a traveller picks a node some way
 * off and gets one A* route over directed segments, so one-ways and the no-U-turn rule hold and the last segment has a way on (nobody is
 * sent into a dead end). `choose` hands out the next segment of that route, planning a new one on arrival; only a traveller with no reachable
 * goal gets a random legal turn, and only a real dead end turns it round.
 */
export class RoutePlanner {
  /** Node id of each street vertex (`vnode[street][index]`), and the node positions. */
  private readonly vnode: number[][] = [];
  private readonly nodePos: Pt[];
  private readonly links = new Map<string, Step[]>();
  private readonly edges: Step[] = [];
  private readonly edgeId = new Map<string, number>();
  private readonly out: number[][];

  constructor(private readonly streets: PlannerStreet[]) {
    const snapper = new NodeSnapper();
    const at = new Map<number, { s: number; i: number }[]>();
    streets.forEach((st, s) =>
      this.vnode.push(
        st.pts.map((p, i) => {
          const n = snapper.id(p);
          at.set(n, [...(at.get(n) ?? []), { s, i }]);
          return n;
        }),
      ),
    );
    this.nodePos = snapper.pos;
    for (const nodes of at.values())
      if (nodes.length > 1)
        for (const n of nodes) {
          const out: Step[] = [];
          for (const m of nodes) {
            if (m.s === n.s) continue;
            const len = streets[m.s].pts.length;
            if (m.i + 1 < len) out.push({ s: m.s, from: m.i, to: m.i + 1 });
            if (m.i - 1 >= 0) out.push({ s: m.s, from: m.i, to: m.i - 1 });
          }
          this.links.set(`${n.s}:${n.i}`, out);
        }
    streets.forEach((st, s) => {
      for (let i = 0; i + 1 < st.pts.length; i++)
        for (const [from, to] of [[i, i + 1], [i + 1, i]]) {
          if (!this.allowed(s, from, to)) continue;
          this.edgeId.set(`${s}:${from}:${to}`, this.edges.length);
          this.edges.push({ s, from, to });
        }
    });
    this.out = this.edges.map((e) => this.successors(e).map((o) => this.edgeId.get(`${o.s}:${o.from}:${o.to}`)!));
  }

  get nodeCount() {
    return this.nodePos.length;
  }

  get edgeCount() {
    return this.edges.length;
  }

  private allowed(s: number, from: number, to: number) {
    const ow = this.streets[s].oneway;
    return ow === 0 || Math.sign(to - from) === ow;
  }

  private dirOf(st: Step): Pt {
    const p = this.streets[st.s].pts;
    const dx = p[st.to].x - p[st.from].x;
    const dy = p[st.to].y - p[st.from].y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  }

  private segLen(st: Step) {
    const p = this.streets[st.s].pts;
    return Math.hypot(p[st.to].x - p[st.from].x, p[st.to].y - p[st.from].y);
  }

  private endNode(e: Step) {
    return this.vnode[e.s][e.to];
  }

  /** The segments that may follow `cur`: straight on or onto another street at the junction, not back the way it came, one-ways respected. */
  successors(cur: Step): Step[] {
    const st = this.streets[cur.s];
    const ahead = cur.to + (cur.to - cur.from);
    const options: Step[] = [];
    if (ahead >= 0 && ahead < st.pts.length) options.push({ s: cur.s, from: cur.to, to: ahead });
    options.push(...(this.links.get(`${cur.s}:${cur.to}`) ?? []));
    const dir = this.dirOf(cur);
    return options.filter((o) => {
      const d = this.dirOf(o);
      return d.x * dir.x + d.y * dir.y > NO_REVERSE && this.allowed(o.s, o.from, o.to);
    });
  }

  /** The cheapest route from the end of `cur` to junction `goal` (A*), as the segments after `cur`; undefined if there is none. */
  route(cur: Step, goal: number): Step[] | undefined {
    const start = this.edgeId.get(`${cur.s}:${cur.from}:${cur.to}`);
    if (start === undefined) return undefined;
    const g = this.nodePos[goal];
    const h = (e: number) => {
      const p = this.nodePos[this.endNode(this.edges[e])];
      return Math.hypot(p.x - g.x, p.y - g.y);
    };
    const cost = new Map<number, number>([[start, 0]]);
    const prev = new Map<number, number>();
    const heap: [number, number][] = [[h(start), start]];
    const push = (f: number, e: number) => {
      heap.push([f, e]);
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
    const done = new Set<number>();
    while (heap.length) {
      const [, e] = pop();
      if (done.has(e)) continue;
      done.add(e);
      // The last segment must have a way on, so the traveller doesn't arrive at a dead end.
      if (e !== start && this.endNode(this.edges[e]) === goal && this.out[e].length) {
        const path: Step[] = [];
        for (let k: number | undefined = e; k !== undefined && k !== start; k = prev.get(k)) path.push(this.edges[k]);
        return path.reverse();
      }
      const base = cost.get(e)!;
      for (const o of this.out[e]) {
        const c = base + this.segLen(this.edges[o]);
        if (c < (cost.get(o) ?? Infinity)) {
          cost.set(o, c);
          prev.set(o, e);
          push(c + h(o), o);
        }
      }
    }
    return undefined;
  }

  /** Gives `st` a destination some way off and the route to it from the end of `cur`. Leaves the plan empty if nothing is reachable. */
  setGoal(cur: Step, st: RouteState, rand: () => number) {
    st.plan = [];
    st.goal = -1;
    const here = this.nodePos[this.endNode(cur)];
    for (let k = 0, routed = 0; k < GOAL_SAMPLES && routed < GOAL_TRIES; k++) {
      const goal = Math.floor(rand() * this.nodePos.length);
      const d = Math.hypot(this.nodePos[goal].x - here.x, this.nodePos[goal].y - here.y);
      if (d < GOAL_MIN || d > GOAL_MAX) continue;
      routed++;
      const path = this.route(cur, goal);
      if (path) {
        st.plan = path;
        st.goal = goal;
        return;
      }
    }
  }

  /** The segment to take after `cur`: the next of the route (planning a new one on arrival), else a random legal turn. Undefined at a one-way dead end. */
  choose(cur: Step, st: RouteState, rand: () => number): Step | undefined {
    const from = this.endNode(cur);
    if (!st.plan.length || this.vnode[st.plan[0].s][st.plan[0].from] !== from) this.setGoal(cur, st, rand);
    if (st.plan.length) return st.plan.shift();
    const legal = this.successors(cur);
    if (!legal.length) return this.allowed(cur.s, cur.to, cur.from) ? { s: cur.s, from: cur.to, to: cur.from } : undefined;
    const straight = legal.find((o) => o.s === cur.s);
    return straight && rand() < 0.6 ? straight : legal[Math.floor(rand() * legal.length)];
  }
}
