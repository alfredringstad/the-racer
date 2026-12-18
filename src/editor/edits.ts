// Map-editor corrections: the edit model and how edits are applied to the generated map.
//
// Edits are stored one per line in data/edits/log.jsonl and re-applied by scripts/fetch-map.ts after every
// rebuild. They are written to be analysed as well as replayed: each edit names the generated feature it
// corrects by its stable `key`, snapshots that feature's provenance (`rule`, `osm` ids), records a reason,
// and stores positions as lat/lon so it survives changes to the tile size or map frame.
//
// This module is shared by the generator (Node) and the editor (browser): no Node or Phaser imports.

import { Projection } from '../../scripts/lib/geo';
import { CLOSE_RADIUS, ShapeIndex, areasOfMap, islandsOfMap, shapesOfMap } from '../game/ShapeIndex';
import { BIKE_SHARE_MAX, bikeShare, besideBikes, sameCrossing, type BikeBand, type ZebraLine } from '../game/zebras';
import { bikeLaneId, diagRoadId, E, N, S, T, W, isBikeLaneId, retintBuildingTile, roadPixel, surfaceOfTileId } from '../game/tiles';

export type EditLayer = 'lights' | 'signs' | 'markings' | 'ground' | 'parking' | 'buildings';
export type EditOp = 'remove' | 'move' | 'rotate' | 'add' | 'set' | 'paint' | 'reshape';

/** Why a correction was made. This is what makes the log analysable. */
export const EDIT_REASONS = {
  'not-real': "Doesn't exist in reality",
  'wrong-position': 'Wrong position',
  'wrong-type': 'Wrong type or value',
  missing: 'Missing in the generated map',
  'looks-bad': 'Exists, but looks bad in the game',
  other: 'Other (see note)',
} as const;
export type EditReason = keyof typeof EDIT_REASONS;

export const PAINT_TILES = ['paving', 'grass', 'asphalt', 'cobble'] as const;
export type PaintTile = (typeof PAINT_TILES)[number];

export interface LatLon {
  lat: number;
  lon: number;
}

type PropValue = string | number | boolean;

export interface Edit {
  id: string;
  /** ISO timestamp. */
  at: string;
  op: EditOp;
  layer: EditLayer;
  /** Key of the feature being corrected (remove/move/set). Added features get the key `edit:<id>`. */
  target?: string;
  /** move: an anchor point on the feature before and after (the whole feature is shifted by the difference). */
  from?: LatLon;
  to?: LatLon;
  /** rotate: degrees clockwise (as seen on screen) about the middle of the feature's polyline. */
  angle?: number;
  /** add: Tiled object type (e.g. street_lamp, speed, line), position, and properties. */
  add?: { type: string; at: LatLon; props: Record<string, PropValue>; /** further points, for polyline objects such as zebra crossings: `at` is the first point */ line?: LatLon[] };
  /** paint (layer `ground`): a stroke of ground through these points, `width` tiles wide (default 1): sidewalks, straightened roads. */
  paint?: { tile: PaintTile; points: LatLon[]; width?: number };
  /**
   * set: properties to change on the target. On a `parking` lot, `slots: true|false` says whether it gets painted stalls (read by fetch-map, which regenerates them).
   * On a `buildings` object: `wall`/`roof` (tint indices, applied to the tiles right here), `floors` (facade rows) and `roofShape`
   * (`plain|flat|gabled|hipped|skillion`) and `dormers`, which fetch-map reads.
   */
  set?: Record<string, PropValue>;
  /**
   * reshape (layer `buildings`): tiles (given by their middle point) added to / taken from the target building. Read by fetch-map before
   * the facades are laid out, so the map must be rebuilt to see it.
   */
  cells?: { add?: LatLon[]; remove?: LatLon[] };
  reason: EditReason;
  note?: string;
  /** Provenance of the target when the edit was made: survives even if the feature is regenerated differently. */
  source?: { rule?: string; osm?: string[]; type?: string };
}

// The subset of the Tiled JSON this module touches.
interface TiledProp {
  name: string;
  type: string;
  value: unknown;
}
interface TiledObj {
  id: number;
  name: string;
  type: string;
  x: number;
  y: number;
  point?: boolean;
  polyline?: { x: number; y: number }[];
  properties?: TiledProp[];
  width?: number;
  height?: number;
  rotation?: number;
  visible?: boolean;
}
interface TiledMapLike {
  width?: number;
  nextobjectid?: number;
  properties?: TiledProp[];
  layers: { name: string; objects?: TiledObj[]; data?: number[] }[];
}

export const propOf = <T>(o: { properties?: TiledProp[] }, name: string) => o.properties?.find((p) => p.name === name)?.value as T | undefined;

function setProp(o: TiledObj, name: string, value: PropValue) {
  o.properties ??= [];
  const type = typeof value === 'number' ? (Number.isInteger(value) ? 'int' : 'float') : typeof value === 'boolean' ? 'bool' : 'string';
  const existing = o.properties.find((p) => p.name === name);
  if (existing) Object.assign(existing, { type, value });
  else o.properties.push({ name, type, value });
}

/** Map pixels ↔ lat/lon, from the projection parameters fetch-map stores in the map's properties. */
export function mapGeo(map: TiledMapLike) {
  const p = (name: string) => map.properties?.find((x) => x.name === name)?.value as number;
  const proj = new Projection({ lat: p('originLat'), lon: p('originLon') }, p('gridRotationDeg'));
  const mpt = p('metresPerTile');
  const minU = p('frameMinU');
  const maxV = p('frameMaxV');
  const TILE = 16;
  return {
    toLatLon(x: number, y: number): LatLon {
      const ll = proj.unproject([minU + (x / TILE) * mpt, maxV - (y / TILE) * mpt]);
      return { lat: Math.round(ll.lat * 1e7) / 1e7, lon: Math.round(ll.lon * 1e7) / 1e7 };
    },
    toPx(ll: LatLon): { x: number; y: number } {
      const [u, v] = proj.project(ll);
      return { x: ((u - minU) / mpt) * TILE, y: ((maxV - v) / mpt) * TILE };
    },
  };
}

const TILE_PX = 16;

/** Tiles (col,row) touched by a stroke through map-pixel points: a width×width brush walked along each segment. */
export function strokeCells(points: { x: number; y: number }[], width = 1): [number, number][] {
  const seen = new Set<string>();
  const out: [number, number][] = [];
  const lo = -Math.floor((width - 1) / 2);
  const hi = Math.floor(width / 2);
  const add = (x: number, y: number) => {
    const c0 = Math.floor(x / TILE_PX);
    const r0 = Math.floor(y / TILE_PX);
    for (let r = r0 + lo; r <= r0 + hi; r++)
      for (let c = c0 + lo; c <= c0 + hi; c++)
        if (!seen.has(`${c},${r}`)) {
          seen.add(`${c},${r}`);
          out.push([c, r]);
        }
  };
  if (points.length === 1) add(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4));
    for (let k = 0; k <= n; k++) add(a.x + ((b.x - a.x) * k) / n, a.y + ((b.y - a.y) * k) / n);
  }
  return out;
}

const roadKind = (id: number) => (id >= T.ROAD_ASPHALT && id < T.ROAD_COBBLE) || (id >= T.ROAD_ASPHALT_DIAG && id < T.ROAD_COBBLE_DIAG) || (id >= T.ROAD_ASPHALT_WATER_DIAG && id < T.ROAD_ASPHALT_WATER_DIAG + 4) ? 'asphalt' : (id >= T.ROAD_COBBLE && id < T.ROAD_COBBLE + 16) || (id >= T.ROAD_COBBLE_DIAG && id < T.ROAD_COBBLE_DIAG + 4) ? 'cobble' : undefined;
const isWaterId = (id: number) => id === T.WATER || id === T.WATER_SHORE;

/** Ground the brush may replace: open ground, water, roads and platforms; never buildings. */
const paintable = (id: number) => id === T.GRASS || id === T.GRASS_FLOWERS || id === T.PAVING || isWaterId(id) || !!roadKind(id) || isBikeLaneId(id) || (id >= T.PLATFORM && id < T.PLATFORM + 16);

/** Re-derives road autotile masks and shorelines for the given cells (same rules as fetch-map). */
function retile(data: number[], width: number, cells: Iterable<[number, number]>, bridges: TiledObj[] = []) {
  const height = Math.floor(data.length / width);
  // Tiles laid over water (the `bridges` layer): like the generator, no quay edge is drawn below them or below buildings.
  const deck = new Set<number>();
  for (const o of bridges)
    for (let c = Math.floor(o.x / TILE_PX); c < Math.floor((o.x + (o.width ?? 0)) / TILE_PX); c++) deck.add(Math.floor(o.y / TILE_PX) * width + c);
  const id = (c: number, r: number) => data[r * width + c] - 1;
  const done = new Set<number>();
  for (const [c0, r0] of cells)
    for (let r = r0 - 1; r <= r0 + 1; r++)
      for (let c = c0 - 1; c <= c0 + 1; c++) {
        if (c < 0 || r < 0 || c >= width || r >= height || done.has(r * width + c)) continue;
        done.add(r * width + c);
        const here = id(c, r);
        const kind = roadKind(here);
        const bike = isBikeLaneId(here);
        if (kind || bike) {
          // Off-map counts as road so streets run off the edge without a curb. Bike lanes are flush with the road.
          const road = (dc: number, dr: number) => c + dc < 0 || r + dr < 0 || c + dc >= width || r + dr >= height || !!roadKind(id(c + dc, r + dr)) || isBikeLaneId(id(c + dc, r + dr));
          const mask = (road(0, -1) ? N : 0) | (road(1, 0) ? E : 0) | (road(0, 1) ? S : 0) | (road(-1, 0) ? W : 0);
          const water = (dc: number, dr: number) => c + dc >= 0 && r + dr >= 0 && c + dc < width && r + dr < height && isWaterId(id(c + dc, r + dr));
          if (bike) {
            const open = (dc: number, dr: number) => {
              const o = c + dc >= 0 && r + dr >= 0 && c + dc < width && r + dr < height ? id(c + dc, r + dr) : -1;
              return o === T.PAVING ? 'paving' : o === T.GRASS || o === T.GRASS_FLOWERS ? 'grass' : undefined;
            };
            data[r * width + c] = bikeLaneId(mask, open) + 1;
          }
          else data[r * width + c] = (diagRoadId(mask, kind === 'asphalt', water) ?? (kind === 'asphalt' ? T.ROAD_ASPHALT : T.ROAD_COBBLE) + mask) + 1;
        } else if (isWaterId(here)) data[r * width + c] = (r === 0 || isWaterId(id(c, r - 1)) || deck.has((r - 1) * width + c) || surfaceOfTileId(id(c, r - 1)) === 'building' ? T.WATER : T.WATER_SHORE) + 1;
      }
}

/**
 * Railings along bridge decks: every tile in the `bridges` layer gets a decor rail on each side that faces water.
 * Run after edits, so decks painted over water in the editor are fenced too (and decks painted over lose stale rails).
 */
export function fenceBridges(map: TiledMapLike) {
  const ground = map.layers.find((l) => l.name === 'ground')?.data;
  const decor = map.layers.find((l) => l.name === 'decor')?.data;
  const bridges = map.layers.find((l) => l.name === 'bridges')?.objects;
  if (!ground || !decor || !bridges || !map.width) return;
  const width = map.width;
  const isRail = (g: number) => g > T.BRIDGE_RAIL && g <= T.BRIDGE_RAIL + 16;
  for (let i = 0; i < decor.length; i++) if (isRail(decor[i] - 1)) decor[i] = 0;
  const water = (c: number, r: number) => c >= 0 && r >= 0 && c < width && isWaterId(ground[r * width + c] - 1);
  for (const o of bridges) {
    const r = Math.floor(o.y / TILE_PX);
    for (let c = Math.floor(o.x / TILE_PX); c < Math.floor((o.x + (o.width ?? 0)) / TILE_PX); c++) {
      const i = r * width + c;
      const g = ground[i] - 1;
      if (decor[i] > 0 || water(c, r) || (g >= T.ROAD_ASPHALT_WATER_DIAG && g < T.ROAD_ASPHALT_WATER_DIAG + 4)) continue; // water-diagonal tiles carry their own rail
      const mask = (water(c, r - 1) ? N : 0) | (water(c + 1, r) ? E : 0) | (water(c, r + 1) ? S : 0) | (water(c - 1, r) ? W : 0);
      if (mask) decor[i] = T.BRIDGE_RAIL + mask + 1;
    }
  }
}

const ZEBRA_INSET = 1; // px kept clear of the curb, as the generator does
/** How far (px) a generated zebra's end may move to reach the curb. Further than that means the crossing sits at a junction, where the road runs on past it. */
const ZEBRA_MAX_SHIFT = 16;
/** Steps (px) a zebra's snapping may take at once: across a gap between road shapes the overlay fills. */
const SEAM_STEPS = Array.from({ length: 2 * CLOSE_RADIUS - 1 }, (_, i) => i + 1);

/**
 * Snaps a zebra crossing to the road it crosses: from the middle of the crossing it follows its own direction
 * to the road's edge on both sides, so the stripes stop at the sidewalks rather than lying on them or ending
 * mid-road. Leaves the crossing alone if its middle isn't on a road.
 */
function snapZebra(obj: TiledObj, ground: number[], width: number, maxShift = Infinity, shapes?: ShapeIndex) {
  const pl = obj.polyline;
  if (!pl || pl.length !== 2) return;
  const a = { x: obj.x + pl[0].x, y: obj.y + pl[0].y };
  const b = { x: obj.x + pl[1].x, y: obj.y + pl[1].y };
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1) return;
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const rows = Math.floor(ground.length / width);
  const idAt = (c: number, r: number) => (c < 0 || r < 0 || c >= width || r >= rows ? undefined : ground[r * width + c] - 1);
  const onRoad = (t: number) => roadPixel(idAt, mid.x + ux * t, mid.y + uy * t) || !!shapes?.contains(mid.x + ux * t, mid.y + uy * t);
  if (!onRoad(0)) return;
  // Where the road ends on one side; if it doesn't within `maxShift` of the current end, that end stays put.
  const reach = (dir: 1 | -1) => {
    const limit = len / 2 + maxShift;
    let t = 0;
    // Two road shapes side by side can leave a gap that neither covers; the overlay closes gaps narrower than 2 × CLOSE_RADIUS, so the road carries on across it.
    const across = () => SEAM_STEPS.find((k) => onRoad((t + k) * dir));
    for (let k = across(); t < limit && k !== undefined; k = across()) t += k;
    return t >= limit ? len / 2 : Math.max(0, t - ZEBRA_INSET);
  };
  const ta = -reach(-1);
  const tb = reach(1);
  const na = { x: mid.x + ux * ta, y: mid.y + uy * ta };
  const nb = { x: mid.x + ux * tb, y: mid.y + uy * tb };
  obj.x = Math.round(na.x * 10) / 10;
  obj.y = Math.round(na.y * 10) / 10;
  obj.polyline = [
    { x: 0, y: 0 },
    { x: Math.round((nb.x - na.x) * 10) / 10, y: Math.round((nb.y - na.y) * 10) / 10 },
  ];
}

/**
 * A zebra placed or moved by hand stands for the crossing at its spot: generated zebras it covers (`sameCrossing`) go, so an edit that replaced generated ones
 * keeps working after the generator renames them.
 */
function dropCoveredZebras(map: TiledMapLike, hand: Set<TiledObj>) {
  const layer = map.layers.find((l) => l.name === 'markings');
  if (!layer?.objects || hand.size === 0) return;
  const line = (o: TiledObj): ZebraLine | undefined => {
    const pl = o.polyline;
    if (!pl || pl.length < 2) return undefined;
    const q = pl[pl.length - 1];
    return { a: { x: o.x + pl[0].x, y: o.y + pl[0].y }, b: { x: o.x + q.x, y: o.y + q.y }, depth: propOf<number>(o, 'depth') ?? 20 };
  };
  const placed = [...hand].map(line).filter((z): z is ZebraLine => !!z);
  layer.objects = layer.objects.filter((o) => {
    if (o.type !== 'zebra' || hand.has(o)) return true;
    const z = line(o);
    return !z || !placed.some((p) => sameCrossing(p, z));
  });
}

/** How far (px) a zebra placed by hand may move along the road to get off a bike crossing. */
const HAND_BIKE_SHIFT_PX = 40;

/**
 * A zebra placed by hand that lies on a bike crossing moves beside it (`besideBikes`), as generated ones do: most hand zebras were placed before the bike
 * crossings were generated. Its middle must stay on a road.
 */
function handZebrasBesideBikes(map: TiledMapLike, hand: Set<TiledObj>) {
  const bands: BikeBand[] = (map.layers.find((l) => l.name === 'lanes')?.objects ?? []).flatMap((o) =>
    (propOf<string>(o, 'key') ?? '').startsWith('lane:cross:') && o.polyline ? [{ pts: o.polyline.map((q) => ({ x: o.x + q.x, y: o.y + q.y })), half: (propOf<number>(o, 'widthPx') ?? 0) / 2 }] : [],
  );
  const zebras = [...hand].filter((o) => o.type === 'zebra' && o.polyline && o.polyline.length === 2);
  if (bands.length === 0 || zebras.length === 0) return;
  let shapes: ShapeIndex | undefined;
  for (const o of zebras) {
    const [p, q] = o.polyline!;
    const z: ZebraLine = { a: { x: o.x + p.x, y: o.y + p.y }, b: { x: o.x + q.x, y: o.y + q.y }, depth: propOf<number>(o, 'depth') ?? 20 };
    if (bikeShare(z, bands) <= BIKE_SHARE_MAX) continue;
    shapes ??= new ShapeIndex(shapesOfMap(map as Parameters<typeof shapesOfMap>[0]).filter((sh) => sh.kind === 'asphalt' || sh.kind === 'cobble'), islandsOfMap(map as Parameters<typeof islandsOfMap>[0]), []);
    const moved = besideBikes(z, bands, HAND_BIKE_SHIFT_PX, (m) => shapes!.contains((m.a.x + m.b.x) / 2, (m.a.y + m.b.y) / 2));
    if (!moved || moved === z) continue;
    o.x = Math.round((o.x + moved.a.x - z.a.x) * 10) / 10;
    o.y = Math.round((o.y + moved.a.y - z.a.y) * 10) / 10;
  }
}

/** Snaps every zebra crossing to the edges of the road it crosses (idempotent). `hand` are ones placed by an edit: those may move any distance. Returns how many moved. */
export function snapZebras(map: TiledMapLike, hand: Set<TiledObj> = new Set()): number {
  const ground = map.layers.find((l) => l.name === 'ground')?.data;
  if (!ground || !map.width) return 0;
  const shapes = new ShapeIndex(shapesOfMap(map as Parameters<typeof shapesOfMap>[0]).filter((sh) => sh.kind !== 'lane' && sh.kind !== 'walkway' && sh.kind !== 'footway' && sh.kind !== 'steps' && sh.kind !== 'boardwalk'), islandsOfMap(map as Parameters<typeof islandsOfMap>[0]), areasOfMap(map as Parameters<typeof areasOfMap>[0]));
  let moved = 0;
  for (const o of map.layers.find((l) => l.name === 'markings')?.objects ?? [])
    if (o.type === 'zebra') {
      const before = JSON.stringify([o.x, o.y, o.polyline]);
      snapZebra(o, ground, map.width, hand.has(o) ? Infinity : ZEBRA_MAX_SHIFT, shapes);
      if (JSON.stringify([o.x, o.y, o.polyline]) !== before) moved++;
    }
  return moved;
}

/** The tiles of a building: `cells` is run-length text, rows separated by `;` as `row:col+len,col+len` (see fetch-map). */
export function parseCells(text: string | undefined): [number, number][] {
  const out: [number, number][] = [];
  for (const row of (text ?? '').split(';')) {
    const [r, runs] = row.split(':');
    if (!runs) continue;
    for (const run of runs.split(',')) {
      const [c, n] = run.split('+').map(Number);
      for (let k = 0; k < n; k++) out.push([c + k, Number(r)]);
    }
  }
  return out;
}

export function encodeCells(cells: [number, number][]): string {
  const rows = new Map<number, number[]>();
  for (const [c, r] of cells) (rows.get(r) ?? rows.set(r, []).get(r)!).push(c);
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([r, cs]) => {
      cs.sort((a, b) => a - b);
      const runs: string[] = [];
      for (let i = 0; i < cs.length; ) {
        let j = i;
        while (j + 1 < cs.length && cs[j + 1] === cs[j] + 1) j++;
        runs.push(`${cs[i]}+${j - i + 1}`);
        i = j + 1;
      }
      return `${r}:${runs.join(',')}`;
    })
    .join(';');
}

export interface ApplyReport {
  applied: Edit[];
  /** Zebra crossings whose ends were snapped to the road edge. */
  zebrasSnapped: number;
  /** Edits whose target no longer exists: usually the OSM data or a generator rule changed. */
  orphaned: Edit[];
}

/** Applies edits in order to a generated Tiled map (mutating it). */
export function applyEdits(map: TiledMapLike, edits: Edit[]): ApplyReport {
  const geo = mapGeo(map);
  const report: ApplyReport = { applied: [], orphaned: [], zebrasSnapped: 0 };
  let nextId = map.nextobjectid ?? 1;
  const hand = new Set<TiledObj>();
  for (const e of edits) {
    const layer = map.layers.find((l) => l.name === e.layer);
    if (e.op === 'paint') {
      if (!layer?.data || !e.paint || !map.width) {
        report.orphaned.push(e);
        continue;
      }
      const bridges = map.layers.find((l) => l.name === 'bridges')?.objects;
      const decor = map.layers.find((l) => l.name === 'decor')?.data;
      const tile = e.paint.tile === 'asphalt' ? T.ROAD_ASPHALT : e.paint.tile === 'cobble' ? T.ROAD_COBBLE : e.paint.tile === 'grass' ? T.GRASS : T.PAVING;
      const changed: [number, number][] = [];
      for (const [c, r] of strokeCells(e.paint.points.map((p) => geo.toPx(p)), e.paint.width)) {
        const i = r * map.width + c;
        if (c < 0 || r < 0 || c >= map.width || i >= layer.data.length || !paintable(layer.data[i] - 1)) continue;
        const wasWater = isWaterId(layer.data[i] - 1);
        layer.data[i] = tile + 1;
        changed.push([c, r]);
        if (decor && decor[i] > 0) decor[i] = 0;
        // Ground laid over water is a bridge deck: a boat passes underneath.
        if (wasWater && e.paint.tile !== 'grass' && bridges)
          bridges.push({ id: nextId++, name: '', type: 'bridge', x: c * TILE_PX, y: r * TILE_PX, width: TILE_PX, height: TILE_PX, rotation: 0, visible: true });
      }
      retile(layer.data, map.width, changed, bridges);
      report.applied.push(e);
      continue;
    }
    if (!layer?.objects) {
      report.orphaned.push(e);
      continue;
    }
    if (e.op === 'add') {
      if (!e.add) continue;
      const at = geo.toPx(e.add.at);
      const obj: TiledObj = { id: nextId++, name: '', type: e.add.type, x: Math.round(at.x * 10) / 10, y: Math.round(at.y * 10) / 10, width: 0, height: 0, point: true, rotation: 0, visible: true, properties: [] };
      if (e.add.line?.length) {
        delete obj.point;
        obj.polyline = [{ x: 0, y: 0 }, ...e.add.line.map((ll) => {
          const q = geo.toPx(ll);
          return { x: Math.round((q.x - at.x) * 10) / 10, y: Math.round((q.y - at.y) * 10) / 10 };
        })];
      }
      if (e.add.type === 'zebra') hand.add(obj); // a placed crossing may snap any distance to the curbs
      for (const [k, v] of Object.entries(e.add.props)) setProp(obj, k, v);
      setProp(obj, 'key', `edit:${e.id}`);
      setProp(obj, 'rule', 'edit.add');
      setProp(obj, 'osm', '');
      layer.objects.push(obj);
      report.applied.push(e);
      continue;
    }
    const i = layer.objects.findIndex((o) => propOf<string>(o, 'key') === e.target);
    if (i < 0) {
      report.orphaned.push(e);
      continue;
    }
    const obj = layer.objects[i];
    if ((e.op === 'move' || e.op === 'rotate') && obj.type === 'zebra') hand.add(obj);
    if (e.op === 'remove') layer.objects.splice(i, 1);
    else if (e.op === 'move' && e.from && e.to) {
      const a = geo.toPx(e.from);
      const b = geo.toPx(e.to);
      obj.x = Math.round((obj.x + b.x - a.x) * 10) / 10;
      obj.y = Math.round((obj.y + b.y - a.y) * 10) / 10;
    } else if (e.op === 'rotate' && e.angle && obj.polyline && obj.polyline.length > 1) {
      const xs = obj.polyline.map((q) => q.x);
      const ys = obj.polyline.map((q) => q.y);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const rad = (e.angle * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      obj.polyline = obj.polyline.map((q) => ({
        x: Math.round((cx + (q.x - cx) * cos - (q.y - cy) * sin) * 10) / 10,
        y: Math.round((cy + (q.x - cx) * sin + (q.y - cy) * cos) * 10) / 10,
      }));
    } else if (e.op === 'set' && e.set) {
      for (const [k, v] of Object.entries(e.set)) setProp(obj, k, v);
      if (e.layer === 'buildings' && (typeof e.set.wall === 'number' || typeof e.set.roof === 'number')) {
        const ground = map.layers.find((l) => l.name === 'ground')?.data;
        if (ground && map.width)
          for (const [c, r] of parseCells(propOf<string>(obj, 'cells'))) {
            const i = r * map.width + c;
            if (ground[i] > 0) ground[i] = retintBuildingTile(ground[i] - 1, e.set.wall as number | undefined, e.set.roof as number | undefined) + 1;
          }
      }
    }
    report.applied.push(e);
  }
  handZebrasBesideBikes(map, hand);
  dropCoveredZebras(map, hand);
  report.zebrasSnapped = snapZebras(map, hand);
  fenceBridges(map);
  map.nextobjectid = nextId;
  return report;
}

export function parseEditLog(text: string): Edit[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('//'))
    .map((l) => JSON.parse(l) as Edit);
}

export function newEditId(): string {
  const t = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  return `${t}-${Math.random().toString(36).slice(2, 7)}`;
}
