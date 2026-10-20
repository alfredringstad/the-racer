type Pt = { x: number; y: number };

/** Edge of a walking cell (px): paths are found over cells of this size. */
const CELL = 8;
/** A search only looks this many cells either side of its start (so goals must be within about 320 px). */
const REACH = 40;
const SIDE = REACH * 2 + 1;
/** Grass costs this much per cell against 1 for paving, so people prefer the sidewalk. */
const GRASS_COST = 2;
/** Cache entries kept before the cache is thrown away and refilled. */
const MAX_CACHE = 400_000;

/** 0 = blocked, 1 = paved (or other firm ground), 2 = grass. */
export type WalkKind = 0 | 1 | 2;

/**
 * Finds walking routes for pedestrians over 8 px cells. What a cell is comes from `classify` (asked at its middle, once: the answer is
 * cached, since walls, water and roads don't change), and a cell in a part of the map whose chunk isn't built yet counts as blocked and is
 * not cached. A* is 4-connected like the people's own movement and bounded to a window around the start, so a search costs a few hundred
 * cache lookups.
 */
export class WalkGrid {
  private readonly cache = new Map<number, WalkKind>();
  private readonly cost = new Float32Array(SIDE * SIDE);
  private readonly from = new Int32Array(SIDE * SIDE);
  private readonly stamp = new Int32Array(SIDE * SIDE);
  private run = 0;
  /** Cells the last search visited. */
  private seen: number[] = [];

  constructor(
    private readonly classify: (x: number, y: number) => WalkKind,
    private readonly built: (x: number, y: number) => boolean,
  ) {}

  /** Marks the cell under a point as blocked (a walker found it isn't walkable after all), so later routes avoid it. */
  block(x: number, y: number) {
    this.cache.set(Math.floor(y / CELL) * 4096 + Math.floor(x / CELL), 0);
  }

  kind(cx: number, cy: number, grassOk: boolean): WalkKind {
    const x = cx * CELL + CELL / 2;
    const y = cy * CELL + CELL / 2;
    if (!this.built(x, y)) return 0;
    const key = cy * 4096 + cx;
    let k = this.cache.get(key);
    if (k === undefined) {
      if (this.cache.size > MAX_CACHE) this.cache.clear();
      k = this.classify(x, y);
      this.cache.set(key, k);
    }
    return k === 2 && !grassOk ? 0 : k;
  }

  /** The nearest open cell to a point (itself or a neighbour), as cell coordinates. */
  private open(p: Pt, grassOk: boolean): { cx: number; cy: number } | undefined {
    const cx = Math.floor(p.x / CELL);
    const cy = Math.floor(p.y / CELL);
    for (let r = 0; r <= 1; r++)
      for (let dx = -r; dx <= r; dx++)
        for (let dy = -r; dy <= r; dy++) if (Math.max(Math.abs(dx), Math.abs(dy)) === r && this.kind(cx + dx, cy + dy, grassOk)) return { cx: cx + dx, cy: cy + dy };
    return undefined;
  }

  /**
   * Dijkstra/A* over the cells from `s`: to `g` if given (A*, stops there; true if found), else over everything reachable within the window
   * (the cells it visits are left in `this.seen`). Costs and parents are in `cost`/`from`, valid where `stamp` is the current run.
   */
  private search(s: { cx: number; cy: number }, g: { cx: number; cy: number } | undefined, grassOk: boolean): boolean {
    const ox = s.cx - REACH;
    const oy = s.cy - REACH;
    const id = (cx: number, cy: number) => (cy - oy) * SIDE + (cx - ox);
    const run = ++this.run;
    const start = id(s.cx, s.cy);
    const goal = g ? id(g.cx, g.cy) : -1;
    const h = (cx: number, cy: number) => (g ? Math.abs(g.cx - cx) + Math.abs(g.cy - cy) : 0);
    this.stamp[start] = run;
    this.cost[start] = 0;
    this.from[start] = -1;
    this.seen = [];
    // Binary min-heap of [f, cell].
    const open: [number, number][] = [[h(s.cx, s.cy), start]];
    const up = (i: number) => {
      while (i > 0) {
        const par = (i - 1) >> 1;
        if (open[par][0] <= open[i][0]) break;
        [open[par], open[i]] = [open[i], open[par]];
        i = par;
      }
    };
    const down = () => {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < open.length && open[l][0] < open[m][0]) m = l;
        if (r < open.length && open[r][0] < open[m][0]) m = r;
        if (m === i) break;
        [open[m], open[i]] = [open[i], open[m]];
        i = m;
      }
    };
    const closed = new Set<number>();
    while (open.length) {
      const [, cur] = open[0];
      const last = open.pop()!;
      if (open.length) {
        open[0] = last;
        down();
      }
      if (closed.has(cur)) continue;
      closed.add(cur);
      this.seen.push(cur);
      if (cur === goal) return true;
      const cx = (cur % SIDE) + ox;
      const cy = Math.floor(cur / SIDE) + oy;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < ox || ny < oy || nx >= ox + SIDE || ny >= oy + SIDE) continue;
        const k = this.kind(nx, ny, grassOk);
        if (!k) continue;
        const n = id(nx, ny);
        const c = this.cost[cur] + (k === 2 ? GRASS_COST : 1);
        if (this.stamp[n] !== run || c < this.cost[n]) {
          this.stamp[n] = run;
          this.cost[n] = c;
          this.from[n] = cur;
          open.push([c + h(nx, ny), n]);
          up(open.length - 1);
        }
      }
    }
    return !g;
  }

  /** Waypoints from the search's start to cell `end`: cell middles with straight runs merged, ending at `last` itself. */
  private build(s: { cx: number; cy: number }, end: number, last: Pt): Pt[] {
    const ox = s.cx - REACH;
    const oy = s.cy - REACH;
    const cells: Pt[] = [];
    for (let c = end; c !== -1; c = this.from[c]) cells.push({ x: ((c % SIDE) + ox) * CELL + CELL / 2, y: (Math.floor(c / SIDE) + oy) * CELL + CELL / 2 });
    cells.reverse();
    // The start cell's middle is dropped (the walker is already there), and so is every middle on a straight run.
    const out: Pt[] = [];
    for (let i = 1; i < cells.length; i++) {
      const prev = cells[i - 1];
      const next = cells[i + 1];
      const cur = cells[i];
      if (next && (cur.x - prev.x) * (next.y - cur.y) === (cur.y - prev.y) * (next.x - cur.x)) continue;
      out.push(cur);
    }
    out.push({ x: last.x, y: last.y });
    return out;
  }

  /** The route from `a` to `b`, or undefined if there is no way within reach. */
  path(a: Pt, b: Pt, grassOk: boolean): Pt[] | undefined {
    const s = this.open(a, grassOk);
    const g = this.open(b, grassOk);
    if (!s || !g || Math.abs(g.cx - s.cx) > REACH - 1 || Math.abs(g.cy - s.cy) > REACH - 1) return undefined;
    if (!this.search(s, g, grassOk)) return undefined;
    return this.build(s, (g.cy - (s.cy - REACH)) * SIDE + (g.cx - (s.cx - REACH)), b);
  }

  /**
   * A goal somewhere walkable from `a`, `minD`..`maxD` px away as the crow flies, with the route to it: one flood over what can be reached,
   * then a random reachable cell in the band (grass cells only sometimes). Undefined if nothing in the band can be reached.
   */
  wander(a: Pt, minD: number, maxD: number, grassOk: boolean, rand: () => number): { goal: Pt; path: Pt[] } | undefined {
    const s = this.open(a, grassOk);
    if (!s) return undefined;
    this.search(s, undefined, grassOk);
    const ox = s.cx - REACH;
    const oy = s.cy - REACH;
    const band: number[] = [];
    for (const c of this.seen) {
      const cx = (c % SIDE) + ox;
      const cy = Math.floor(c / SIDE) + oy;
      const d = Math.hypot((cx - s.cx) * CELL, (cy - s.cy) * CELL);
      if (d < minD || d > maxD) continue;
      if (this.kind(cx, cy, grassOk) === 2 && rand() > 0.3) continue;
      band.push(c);
    }
    if (!band.length) return undefined;
    const end = band[Math.floor(rand() * band.length)];
    const goal = { x: ((end % SIDE) + ox) * CELL + CELL / 2, y: (Math.floor(end / SIDE) + oy) * CELL + CELL / 2 };
    return { goal, path: this.build(s, end, goal) };
  }
}
