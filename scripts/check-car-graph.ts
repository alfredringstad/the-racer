// Reports street ends the car graph (CarTraffic) leaves unlinked, and which of them have another street within reach.
import { readFileSync } from 'node:fs';

type Pt = { x: number; y: number };
const NO_CARS = new Set(['pedestrian', 'footway', 'steps', 'path', 'cycleway']);
const map = JSON.parse(readFileSync('public/assets/maps/norrkoping.json', 'utf8'));
const prop = (o: any, n: string) => o.properties?.find((p: any) => p.name === n)?.value;
const key = (p: Pt) => `${Math.round(p.x)},${Math.round(p.y)}`;

const streets: { name: string; hw: string; pts: Pt[]; oneway: number }[] = [];
for (const o of map.layers.find((l: any) => l.name === 'streets').objects) {
  if (o.type !== 'street' || !o.polyline || o.polyline.length < 2) continue;
  const hw = prop(o, 'highway') ?? '';
  if (NO_CARS.has(hw) || prop(o, 'noCars')) continue;
  streets.push({ name: o.name ?? '', hw, oneway: prop(o, 'oneway') ?? 0, pts: o.polyline.map((p: Pt) => ({ x: o.x + p.x, y: o.y + p.y })) });
}
const count = new Map<string, number>();
const owners = new Map<string, Set<number>>();
streets.forEach((s, i) => s.pts.forEach((p) => { count.set(key(p), (count.get(key(p)) ?? 0) + 1); (owners.get(key(p)) ?? owners.set(key(p), new Set()).get(key(p))!).add(i); }));

const segDist = (p: Pt, a: Pt, b: Pt) => {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
};

const REACH = Number(process.argv[2] ?? 8);
const rows: string[] = [];
let ends = 0, linked = 0, dead = 0, vtx = 0, seg = 0;
streets.forEach((s, i) => {
  for (const [idx, p] of [[0, s.pts[0]], [s.pts.length - 1, s.pts[s.pts.length - 1]]] as [number, Pt][]) {
    ends++;
    const o = owners.get(key(p))!;
    if (o.size > 1) { linked++; continue; }
    let best = { d: Infinity, kind: '', to: '' };
    streets.forEach((t, j) => {
      if (j === i) return;
      t.pts.forEach((q, k) => {
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d < best.d) best = { d, kind: 'vertex', to: `${t.name || t.hw}#${k}` };
        if (k) { const e = segDist(p, t.pts[k - 1], q); if (e < best.d - 0.01) best = { d: e, kind: 'segment', to: `${t.name || t.hw}` }; }
      });
    });
    const near = best.d <= REACH;
    if (!near) dead++; else if (best.kind === 'vertex') vtx++; else seg++;
    if (near) rows.push(`${best.d.toFixed(1).padStart(5)}px ${best.kind.padEnd(7)} ${(s.name || s.hw).padEnd(24)} (${s.hw}, end ${idx ? 'last' : 'first'}) @${Math.round(p.x)},${Math.round(p.y)} -> ${best.to}`);
  }
});
rows.sort();
console.log(rows.join('\n'));
console.log(`\nstreets ${streets.length}, ends ${ends}: linked ${linked}, true dead ends ${dead}, unlinked but near a vertex ${vtx}, near a segment (T-junction w/o shared vertex) ${seg}  [reach ${REACH}px]`);

if (process.argv[3] === 'dead') {
  const W = map.width * map.tilewidth, H = map.height * map.tileheight;
  streets.forEach((s) => {
    for (const p of [s.pts[0], s.pts[s.pts.length - 1]]) {
      if ((owners.get(key(p))?.size ?? 0) > 1) continue;
      const edge = p.x < 20 || p.y < 20 || p.x > W - 20 || p.y > H - 20;
      console.log(`${edge ? 'EDGE ' : 'inner'} ${(s.name || '-').padEnd(24)} ${s.hw.padEnd(12)} ow${s.oneway} @${Math.round(p.x)},${Math.round(p.y)}`);
    }
  });
}

if (process.argv[3] === 'excluded') {
  const ex: { name: string; hw: string; nocars: boolean; pts: Pt[] }[] = [];
  for (const o of map.layers.find((l: any) => l.name === 'streets').objects) {
    if (o.type !== 'street' || !o.polyline) continue;
    const hw = prop(o, 'highway') ?? '';
    if (NO_CARS.has(hw) || prop(o, 'noCars')) ex.push({ name: o.name ?? '', hw, nocars: !!prop(o, 'noCars'), pts: o.polyline.map((p: Pt) => ({ x: o.x + p.x, y: o.y + p.y })) });
  }
  let n = 0;
  streets.forEach((s) => {
    for (const p of [s.pts[0], s.pts[s.pts.length - 1]]) {
      if ((owners.get(key(p))?.size ?? 0) > 1) continue;
      let hit = '';
      for (const e of ex) for (let k = 0; k < e.pts.length; k++) if (Math.hypot(p.x - e.pts[k].x, p.y - e.pts[k].y) <= REACH) hit = `${e.name || e.hw} (${e.hw}${e.nocars ? ', noCars' : ''})`;
      if (hit) { n++; console.log(`${(s.name || s.hw).padEnd(24)} @${Math.round(p.x)},${Math.round(p.y)} continues as ${hit}`); }
    }
  });
  console.log(`${n} dead ends continue as an excluded street`);
}
