import { PALETTE } from '../../src/game/palette';
import { buildingTile, isRoofPart, T } from '../../src/game/tiles';
import { segmentDist } from '../../src/game/ShapeIndex';
import { K, KIND_NAMES, blobs, distance, prop, thinParts, type Render } from './raster';

export interface Finding {
  rule: string;
  /** Map position, px (what the HUD shows). */
  x: number;
  y: number;
  /** How much it stands out; only comparable within a rule. */
  score: number;
  what: string;
}

/** The rules, in the order worth fixing. `title` is what the report calls them. */
export const RULES: Record<string, string> = {
  'object-in-road': 'Lamp, sign or furniture standing in a road, bike lane or water',
  'road-into-building': 'Road that runs into a building',
  'facade-no-roof': 'House front with no house behind it',
  'zebra-double': 'Zebra crossings on top of or right beside each other',
  'zebra-short': 'Zebra crossing that ends in the middle of the road',
  'zebra-on-bike': 'Zebra crossing drawn over a bike crossing',
  'path-gap': 'Path or bike lane that stops just short of the next one',
  'false-water': 'Looks like water but is not, or the other way round',
  'false-road': 'Drives like road but is drawn as paving, grass or roof (per 512 px square)',
  'thin-water': 'Sliver of water',
  'thin-path': 'Spike or sliver of a path or bike lane',
  'thin-grass': 'Sliver of grass',
  patch: 'Small stray patch',
};

const WIN = 1024;
const PAD = 40;
type Window = { x0: number; y0: number; w: number; h: number; kinds: Uint8Array; inside: (x: number, y: number) => boolean };

/** The map in overlapping windows, so a check can use whole-window masks; a finding counts only in the window whose core it lies in. */
function* windows(r: Render): Generator<Window> {
  for (const [c, row] of r.meta.frames) {
    const x0 = Math.max(0, c * WIN - PAD);
    const y0 = Math.max(0, row * WIN - PAD);
    const x1 = Math.min(r.width, (c + 1) * WIN + PAD);
    const y1 = Math.min(r.height, (row + 1) * WIN + PAD);
    const [w, h] = [x1 - x0, y1 - y0];
    const kinds = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) kinds.set(r.kinds.subarray((y0 + y) * r.width + x0, (y0 + y) * r.width + x1), y * w);
    yield { x0, y0, w, h, kinds, inside: (x, y) => Math.floor((x0 + x) / WIN) === c && Math.floor((y0 + y) / WIN) === row };
  }
}

const isPaved = (k: number) => k === K.road || k === K.cobble || k === K.lane;

/** 2. Shapes of the final ground: patches, slivers, spikes, and water that is not what it looks like. */
function pixelChecks(r: Render, out: Finding[]) {
  const islands = r.objects('islands').map((o) => ({ x: o.x + avg(o.polygon!.map((p) => p.x)), y: o.y + avg(o.polygon!.map((p) => p.y)) }));
  const thin: { rule: string; kinds: number[]; radius: number; area: number }[] = [
    { rule: 'thin-water', kinds: [K.water], radius: 5, area: 24 },
    { rule: 'thin-path', kinds: [K.foot, K.gravel, K.steps], radius: 3, area: 24 },
    { rule: 'thin-path', kinds: [K.lane, K.road, K.cobble], radius: 5, area: 30 },
    { rule: 'thin-grass', kinds: [K.grass, K.tree], radius: 2, area: 24 },
  ];
  const fountains = r.objects('furniture').filter((o) => prop(o, 'kind') === 'fountain');
  const waterColours = new Set<number>([PALETTE.water, PALETTE.waterLight, PALETTE.waterDark]);
  for (const [x0, y0] of r.meta.frames.flatMap(([c, row]) => [0, 1, 2, 3].map((q) => [c * WIN + (q % 2) * 512, row * WIN + (q >> 1) * 512]))) {
    const [w, h] = [Math.min(512, r.width - x0), Math.min(512, r.height - y0)];
    if (w <= 0 || h <= 0) continue;
    const ghost = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) ghost.set(r.ghost.subarray((y0 + y) * r.width + x0, (y0 + y) * r.width + x0 + w), y * w);
    const list = blobs(ghost, w, h).sort((a, b) => b.area - a.area);
    const area = list.reduce((a, b) => a + b.area, 0);
    if (area >= 200) out.push({ rule: 'false-road', x: Math.round(x0 + list[0].x), y: Math.round(y0 + list[0].y), score: area, what: `${area} px in ${list.length} pieces, the largest here` });
  }
  for (const win of windows(r)) {
    const { x0, y0, w, h, kinds, inside } = win;
    const add = (rule: string, x: number, y: number, score: number, what: string) => {
      if (inside(x, y)) out.push({ rule, x: Math.round(x0 + x), y: Math.round(y0 + y), score: Math.round(score), what });
    };
    for (const t of thin) {
      const wanted = new Uint8Array(16);
      for (const k of t.kinds) wanted[k] = 1;
      const mask = new Uint8Array(w * h);
      let any = 0;
      for (let i = 0; i < mask.length; i++) any |= mask[i] = wanted[kinds[i]];
      if (!any) continue;
      for (const b of blobs(thinParts(mask, w, h, t.radius), w, h))
        if (b.area >= t.area && !b.touchesEdge) add(t.rule, b.x, b.y, b.area, `${KIND_NAMES[kinds[b.at]]}, ${b.area} px`);
    }
    for (const b of blobs(kinds, w, h)) {
      const k = kinds[b.at];
      if (b.area > 200 || b.area < 8 || b.touchesEdge || k === K.building || k === K.tree || k === K.grass) continue;
      const border = new Map<number, number>();
      for (const i of b.pixels) for (const j of [i - 1, i + 1, i - w, i + w]) if (kinds[j] !== k) border.set(kinds[j], (border.get(kinds[j]) ?? 0) + 1);
      const total = [...border.values()].reduce((a, v) => a + v, 0);
      if (b.area < total) continue; // a strip a pixel or two wide: the edge of something, not a patch
      if ((border.get(K.tree) ?? 0) > total * 0.3) continue; // a tree crown cuts it off: the rest is under the tree
      // Paving beside a road reads as its kerb; only paving that stands alone in the road is a patch, unless it is a mapped refuge.
      if (k === K.paving && [...border.keys()].some((n) => !isPaved(n))) continue;
      if (k === K.paving && islands.some((i) => Math.hypot(i.x - x0 - b.x, i.y - y0 - b.y) < 24)) continue;
      add('patch', b.x, b.y, b.area, `${KIND_NAMES[k]}, ${b.area} px`);
    }
    // Drawn water against what the game treats as water.
    const wrong = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (!inside(x, y)) continue;
        const f = r.frame(Math.floor((x0 + x) / WIN), Math.floor((y0 + y) / WIN))!;
        const i = (((y0 + y) % WIN) * WIN + ((x0 + x) % WIN)) * 4;
        const wet = waterColours.has((f[i] << 16) | (f[i + 1] << 8) | f[i + 2]);
        if (wet && kinds[y * w + x] !== K.water) wrong[y * w + x] = 1;
      }
    for (const b of blobs(wrong, w, h)) if (b.area >= 16 && !fountains.some((o) => Math.hypot(o.x - x0 - b.x, o.y - y0 - b.y) < 12) && !b.pixels.some((i) => [i - 1, i + 1, i - w, i + w].some((j) => kinds[j] === K.water))) add('false-water', b.x, b.y, b.area, `drawn as water, counts as ${KIND_NAMES[kinds[b.at]]}, ${b.area} px`);
  }
}

/** 1. Posts and furniture: where do they stand? */
function objectChecks(r: Render, out: Finding[]) {
  const R = 24;
  const size = R * 2 + 1;
  // Squares and car parks are paved too, but a lamp or a bench belongs there: only the streets and bike lanes themselves count.
  const ways = linesOf(r).filter((l) => ['asphalt', 'cobble', 'lane'].includes(l.kind) && !l.bridge);
  const inStreet = (x: number, y: number) => ways.some((l) => x > l.x0 && x < l.x1 && y > l.y0 && y < l.y1 && l.pts.some((p, i) => i > 0 && segmentDist({ ax: l.pts[i - 1].x, ay: l.pts[i - 1].y, bx: p.x, by: p.y, half: 0, kind: '' }, x, y) < l.width / 2));
  for (const layer of ['lights', 'signs', 'furniture'])
    for (const o of r.objects(layer)) {
      const kind = layer === 'lights' ? 'lamp' : (prop<string>(o, 'kind') ?? o.type);
      const here = r.kindAt(o.x, o.y);
      if (!rendered(r, o.x, o.y) || (!isPaved(here) && here !== K.water)) continue;
      if (here !== K.water && !inStreet(o.x, o.y)) continue;
      if (here === K.water && /sculpture|statue|fountain|monument/.test(kind)) continue;
      const tile = r.tileAt(o.x, o.y);
      if (tile >= T.PLATFORM && tile < T.PLATFORM + 16) continue; // physics calls a platform beside a road asphalt, but it is drawn as a platform
      const safe = new Uint8Array(size * size);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) safe[y * size + x] = isPaved(r.kindAt(o.x - R + x, o.y - R + y)) || r.kindAt(o.x - R + x, o.y - R + y) === K.water ? 0 : 1;
      const depth = Math.min(R, distance(safe, size, size)[R * size + R] / 3);
      if (depth >= 3) out.push({ rule: 'object-in-road', x: Math.round(o.x), y: Math.round(o.y), score: Math.round(depth), what: `${kind} ${Math.round(depth)} px into ${KIND_NAMES[here]} (${prop(o, 'key') ?? o.name})` });
    }
}

interface Line {
  key: string;
  kind: string;
  width: number;
  bridge: boolean;
  pts: { x: number; y: number }[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
const linesOf = (r: Render): Line[] =>
  ['roadshapes', 'lanes'].flatMap((layer) =>
    r.objects(layer).filter((o) => o.polyline).map((o) => {
      const width = prop<number>(o, 'widthPx') ?? 32;
      const pts = o.polyline!.map((p) => ({ x: o.x + p.x, y: o.y + p.y }));
      const [xs, ys] = [pts.map((p) => p.x), pts.map((p) => p.y)];
      return {
        key: prop<string>(o, 'key') ?? '', kind: layer === 'lanes' ? 'lane' : (prop<string>(o, 'kind') ?? 'asphalt'), width, bridge: !!prop(o, 'bridge'), pts,
        x0: Math.min(...xs) - width, y0: Math.min(...ys) - width, x1: Math.max(...xs) + width, y1: Math.max(...ys) + width,
      };
    }),
  );

const rendered = (r: Render, x: number, y: number) => r.meta.frames.some(([c, row]) => Math.floor(x / WIN) === c && Math.floor(y / WIN) === row);
const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / (v.length || 1);

/** 3. Roads and paths along their own line: do they get where they are going? */
function lineChecks(r: Render, out: Finding[], passages: Set<string>) {
  for (const l of linesOf(r)) {
    const way = /way\/\d+/.exec(l.key)?.[0] ?? '';
    if ((l.kind === 'asphalt' || l.kind === 'cobble') && !passages.has(way)) {
      let run: { x: number; y: number }[] = [];
      const flush = () => {
        if (run.length >= 4) out.push({ rule: 'road-into-building', ...round(run[run.length >> 1]), score: run.length * 2, what: `${run.length * 2} px of road under a building (${l.key})` });
        run = [];
      };
      for (const p of walk(l.pts, 2)) {
        if (rendered(r, p.x, p.y) && r.kindAt(p.x, p.y) === K.building) run.push(p);
        else flush();
      }
      flush();
    }
    if (!['lane', 'footway', 'gravel', 'steps'].includes(l.kind) || l.key.includes('+raised') || l.key.startsWith('lane:cross')) continue;
    for (const [e, n] of [[l.pts[0], l.pts[1]], [l.pts[l.pts.length - 1], l.pts[l.pts.length - 2]]]) {
      if (!e || !n || !rendered(r, e.x, e.y)) continue;
      const len = Math.hypot(e.x - n.x, e.y - n.y) || 1;
      const [dx, dy] = [(e.x - n.x) / len, (e.y - n.y) / len];
      let gap = 0;
      for (let d = 1; d <= 30; d++) {
        const k = r.kindAt(e.x + dx * d, e.y + dy * d);
        if (isPaved(k) || k === K.foot || k === K.gravel || k === K.steps) {
          if (d - gap <= 4 && gap === 0) break; // it meets it
          if (d >= 5) out.push({ rule: 'path-gap', ...round({ x: e.x + (dx * d) / 2, y: e.y + (dy * d) / 2 }), score: 40 - d, what: `${l.kind} stops ${d} px before ${KIND_NAMES[k]} (${l.key})` });
          break;
        }
        if (k !== K.paving && k !== K.grass) break;
        gap = d;
      }
    }
  }
}

function* walk(pts: { x: number; y: number }[], step: number) {
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const n = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let s = 0; s < n; s++) yield { x: a.x + ((b.x - a.x) * s) / n, y: a.y + ((b.y - a.y) * s) / n };
  }
}
const round = (p: { x: number; y: number }) => ({ x: Math.round(p.x), y: Math.round(p.y) });

/** 4. Zebra crossings: one per place, kerb to kerb. */
function zebraChecks(r: Render, out: Finding[]) {
  const zebras = r.objects('markings').filter((o) => o.type === 'zebra' && o.polyline).map((o) => {
    const [a, b] = [o.polyline![0], o.polyline![o.polyline!.length - 1]].map((p) => ({ x: o.x + p.x, y: o.y + p.y }));
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { a, b, len, dx: (b.x - a.x) / len, dy: (b.y - a.y) / len, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, depth: Math.abs(prop<number>(o, 'depth') ?? 20), key: prop<string>(o, 'key') ?? '' };
  });
  // Bike crossings: the solid band under the squares (`lane:cross:` in the lanes layer).
  const bikes = r.objects('lanes').filter((o) => (prop<string>(o, 'key') ?? '').startsWith('lane:cross:') && o.polyline).map((o) => ({
    pts: o.polyline!.map((p) => ({ x: o.x + p.x, y: o.y + p.y })),
    half: (prop<number>(o, 'widthPx') ?? 20) / 2,
  }));
  const onBike = (x: number, y: number) => bikes.some((b) => b.pts.some((p, k) => k > 0 && segmentDist({ ax: b.pts[k - 1].x, ay: b.pts[k - 1].y, bx: p.x, by: p.y, half: 0, kind: '' }, x, y) < b.half));
  zebras.forEach((z, i) => {
    if (!rendered(r, z.mid.x, z.mid.y)) return;
    // Share of the zebra's area (sampled every 2 px) that lies on a bike crossing.
    let [n, hit] = [0, 0];
    for (let t = 0; t <= z.len; t += 2)
      for (let q = -z.depth / 2; q <= z.depth / 2; q += 2) {
        n++;
        if (onBike(z.a.x + z.dx * t - z.dy * q, z.a.y + z.dy * t + z.dx * q)) hit++;
      }
    if (hit / n > 0.15) out.push({ rule: 'zebra-on-bike', ...round(z.mid), score: Math.round((100 * hit) / n), what: `${Math.round((100 * hit) / n)}% of it on a bike crossing (${z.key})` });
    for (const o of zebras.slice(i + 1)) {
      if (Math.abs(z.dx * o.dx + z.dy * o.dy) < 0.85) continue;
      const [mx, my] = [o.mid.x - z.mid.x, o.mid.y - z.mid.y];
      const along = Math.abs(mx * z.dx + my * z.dy) - (z.len + o.len) / 2; // gap across the road (negative = side by side)
      const beside = Math.abs(-mx * z.dy + my * z.dx) - (z.depth + o.depth) / 2; // gap along the road
      if (along < 0 && beside < 12) out.push({ rule: 'zebra-double', ...round({ x: (z.mid.x + o.mid.x) / 2, y: (z.mid.y + o.mid.y) / 2 }), score: 12 - beside, what: `${Math.round(beside)} px apart (${z.key} and ${o.key})` });
    }
    for (const [e, s] of [[z.a, -1], [z.b, 1]] as const) {
      if (e.x < 0 || e.y < 0 || e.x >= r.width || e.y >= r.height) continue;
      // Another crossing carries on from here (or overlaps, which is the rule above).
      if (zebras.some((o) => o !== z && Math.abs(z.dx * o.dx + z.dy * o.dy) > 0.85 && segmentDist({ ax: o.a.x, ay: o.a.y, bx: o.b.x, by: o.b.y, half: 0, kind: '' }, e.x, e.y) < 16)) continue;
      const own = r.kindAt(e.x - z.dx * s * 4, e.y - z.dy * s * 4);
      const reach = [-0.4, 0, 0.4].map((q) => {
        let n = 0;
        while (n < 40 && [own, K.lane].includes(r.kindAt(e.x + z.dx * s * (n + 2) - z.dy * q * z.depth, e.y + z.dy * s * (n + 2) + z.dx * q * z.depth))) n++;
        return n;
      });
      const d = Math.min(...reach);
      if (d >= 8) out.push({ rule: 'zebra-short', ...round(e), score: d, what: `${d === 40 ? 'more than 40' : d} px of road beyond its end (${z.key})` });
    }
  });
}

/** 5. Buildings on the tile grid: a wall needs a roof above it. */
function buildingChecks(r: Render, out: Finding[]) {
  const { width: W, height: H } = r.map;
  const ids = r.map.layers.find((l) => l.name === 'ground')!.data!;
  const part = (c: number, row: number) => (c < 0 || row < 0 || c >= W || row >= H ? undefined : buildingTile(ids[row * W + c] - 1)?.part);
  for (let row = 1; row < H; row++)
    for (let c = 0; c < W; c++) {
      const bare = (cc: number) => {
        const p = part(cc, row);
        return p !== undefined && !isRoofPart(p) && part(cc, row - 1) === undefined && r.kindAt(cc * 16 + 8, row * 16 - 8) !== K.building;
      };
      if (!bare(c) || bare(c - 1)) continue;
      let n = 1;
      while (bare(c + n)) n++;
      const [x, y] = [(c + n / 2) * 16, row * 16 + 8];
      if (rendered(r, x, y)) out.push({ rule: 'facade-no-roof', ...round({ x, y }), score: n, what: `${n} tiles of wall with open ground above` });
    }
}

/** Runs every check on a render. `passages` are ways (`way/123`) that really do run through a building. */
export function runChecks(r: Render, passages: Set<string>): Finding[] {
  const out: Finding[] = [];
  objectChecks(r, out);
  lineChecks(r, out, passages);
  zebraChecks(r, out);
  buildingChecks(r, out);
  pixelChecks(r, out);
  const order = Object.keys(RULES);
  return out.sort((a, b) => order.indexOf(a.rule) - order.indexOf(b.rule) || b.score - a.score || a.x - b.x || a.y - b.y);
}
