import { isBikeLaneId, surfaceOfTileId, T, TILE_SIZE, type Surface } from './tiles';
import { ShapeIndex, fillArea, segmentDist } from './ShapeIndex';
import { GRASS, WATER, type GroundData } from './GroundShapes';

/**
 * One answer per pixel to "what do the vector shapes make of this pixel?", computed once per chunk and shared by the
 * renderer (`VectorOverlay`) and physics (`TrackMap.surfaceAt`), so what you see is what you drive on. New pixel rules go
 * here, never in a consumer.
 *
 * Inputs: the tile grid (class of each tile), the shapes (roads, lanes, walkways, squares, car parks) and the water
 * outlines. Rules, in order:
 *  1. Cover: every shape stamps its level on the pixels it covers (walkway < footway < gravel < lane < cobble < asphalt; the highest wins).
 *  2. Closing: narrow concave gaps between roads (cobble and asphalt) are filled, which rounds junction corners.
 *  3. Decks: a bridge shape's pixels are `deck`. Over water, only a deck is drawn; a pixel of a water tile that the
 *     outlines call land is `shore` and counts as land. Street pixels over water beside a deck join the deck.
 *  4. Islands are carved out.
 *  5. A pixel is `drawn` (it has a surface of its own) when it is covered and either on open ground (class 0), or over
 *     water as a deck or shore pixel. A walkway is only drawn over water: on land it is the paving already there. A footway is drawn on open ground (a path across grass).
 */

/** Concave gaps narrower than 2 × this (px) between road shapes are filled (a morphological closing). */
export const CLOSE_RADIUS = 7;
/** How far (px) the curb search looks into the shape. */
export const CURB_DEPTH = 3;
/** Pixels around a chunk that are computed too, so the closing and the curb search agree across chunk borders. */
export const MARGIN = 2 * CLOSE_RADIUS + CURB_DEPTH + 2;

/** What covers a pixel: 0 nothing, otherwise the index (+1) into COVER. */
export const COVER = [
  { kind: 'walkway', surface: 'paving' },
  { kind: 'footway', surface: 'paving' },
  { kind: 'gravel', surface: 'gravel' },
  { kind: 'lane', surface: 'asphalt' },
  { kind: 'cobble', surface: 'cobble' },
  { kind: 'asphalt', surface: 'asphalt' },
  { kind: 'steps', surface: 'paving' },
] as const;
/** Steps rank last in COVER (so they have a level of their own) but only stamp over open ground and footways, never over a road, lane or gravel. */
const STEPS_LEVEL = 7;
/** Tread stripe length along a flight of steps, px. */
const TREAD_PX = 3;
/** Plank width along a boardwalk, px. */
const PLANK_PX = 4;

// Bits of a field value.
export const LEVEL = 7; // mask: COVER index + 1
export const DECK = 8; // on a bridge deck
export const DRAWN = 16; // inside the chunk and has a surface of its own
export const OVER_WATER = 32; // drawn over water as a deck (railing at its edge), not a shore pixel
export const ROAD_TILE = 64; // the tile under it is a road or tile lane
export const WATERSIDE = 128; // an uncovered pixel that is water (the railing of a deck runs along these, not along other edges)

export interface Field {
  x0: number;
  y0: number;
  w: number;
  h: number;
  /** Width and height including the margin. */
  pw: number;
  ph: number;
  data: Uint8Array;
  /** Per pixel, 1 = riser line, 2 = lit nosing of a tread, 3 = plank seam, 4/5 = plank (boardwalks), 0 elsewhere (undefined when the chunk has no steps). */
  treads?: Uint8Array;
  /** Per pixel, 1 = cobble square that no street covers (undefined when the chunk has none): the overlay edges it where it meets a cobbled street. */
  plaza?: Uint8Array;
  /** The grass/paving/water outlines' per-pixel kinds (undefined when no tile of the chunk is a boundary tile). */
  ground?: GroundData;
}

/** Tile class: 0 open ground (paving/grass), 1 paved (road tiles, tile-painted lanes), 2 anything else (buildings), 3 water. Off-map is paved. */
export function tileClassOf(id: number): number {
  if (id === -1) return 1;
  if (id === T.GRASS || id === T.GRASS_FLOWERS || id === T.PAVING) return 0;
  if (id === T.WATER || id === T.WATER_SHORE) return 3;
  if (isBikeLaneId(id)) return 1;
  const s = surfaceOfTileId(id);
  return s === 'asphalt' || s === 'cobble' ? 1 : 2;
}

export class SurfaceFields {
  constructor(
    private readonly shapes: ShapeIndex,
    private readonly ground: ArrayLike<number>,
    private readonly firstgid: number,
    private readonly width: number,
    private readonly height: number,
  ) {}

  private classAt(c: number, r: number) {
    if (c < 0 || r < 0 || c >= this.width || r >= this.height) return 1;
    return tileClassOf(this.ground[r * this.width + c] - this.firstgid);
  }

  /** The field of the chunk at (x0, y0), given what the outlines make of its boundary tiles. Undefined when neither a shape nor an outline matters. */
  build(x0: number, y0: number, w: number, h: number, ground?: GroundData): Field | undefined {
    const pm = MARGIN;
    const pw = w + 2 * pm;
    const ph = h + 2 * pm;
    const ids = this.shapes.near(x0 - pm, y0 - pm, x0 + w + pm, y0 + h + pm);
    const areas = this.shapes.nearAreas(x0 - pm, y0 - pm, x0 + w + pm, y0 + h + pm);
    if (!ids.size && !areas.length) return ground && { x0, y0, w, h, pw, ph, data: new Uint8Array(pw * ph), ground };

    // 1. Cover.
    const cover = new Uint8Array(pw * ph);
    const deck = new Uint8Array(pw * ph);
    let any = false;
    let treads: Uint8Array | undefined;
    const levelOf = (kind: string) => (kind === 'boardwalk' ? STEPS_LEVEL : COVER.findIndex((c) => c.kind === kind) + 1);
    const order = [...ids].sort((a, b) => levelOf(this.shapes.segments[a].kind) - levelOf(this.shapes.segments[b].kind));
    for (const i of order) {
      const s = this.shapes.segments[i];
      const level = levelOf(s.kind);
      if (!level) continue;
      const px0 = Math.max(x0 - pm, Math.floor(Math.min(s.ax, s.bx) - s.half));
      const px1 = Math.min(x0 + w + pm - 1, Math.ceil(Math.max(s.ax, s.bx) + s.half));
      const py0 = Math.max(y0 - pm, Math.floor(Math.min(s.ay, s.by) - s.half));
      const py1 = Math.min(y0 + h + pm - 1, Math.ceil(Math.max(s.ay, s.by) + s.half));
      for (let py = py0; py <= py1; py++)
        for (let px = px0; px <= px1; px++)
          if (segmentDist(s, px + 0.5, py + 0.5) <= s.half) {
            const ci = (py - y0 + pm) * pw + px - x0 + pm;
            if (level === STEPS_LEVEL) {
              // A boardwalk also covers the gravel path it continues (their ends overlap); steps do not.
              if (cover[ci] > (s.kind === 'boardwalk' ? 3 : 2) && cover[ci] !== STEPS_LEVEL) continue;
              // Treads run across the flight: stripes by distance along it from its first end.
              const dx = s.bx - s.ax;
              const dy = s.by - s.ay;
              const along = ((px + 0.5 - s.ax) * dx + (py + 0.5 - s.ay) * dy) / (Math.hypot(dx, dy) || 1);
              const phase = ((Math.floor(along) % TREAD_PX) + TREAD_PX) % TREAD_PX;
              treads ??= new Uint8Array(pw * ph);
              if (s.kind === 'boardwalk') {
                // Planks lie across the deck, 4 px each, alternating in shade; 3 = seam, 4/5 = plank.
                const plank = Math.floor(along / PLANK_PX);
                treads[ci] = ((along % PLANK_PX) + PLANK_PX) % PLANK_PX < 1 ? 3 : (plank & 1) === 0 ? 4 : 5;
              } else treads[ci] = phase === 0 ? 1 : phase === 1 ? 2 : 0;
            }
            if (cover[ci] < level) cover[ci] = level;
            if (s.bridge) deck[ci] = 1;
            any = true;
          }
    }
    let plaza: Uint8Array | undefined;
    for (const a of areas) {
      const level = levelOf(a.kind);
      if (!level) continue;
      fillArea(a, x0 - pm, y0 - pm, pw, ph, (x, y) => {
        if (level === 5 && cover[y * pw + x] < level) (plaza ??= new Uint8Array(pw * ph))[y * pw + x] = 1;
        if (cover[y * pw + x] < level) cover[y * pw + x] = level;
        any = true;
      });
    }
    if (!any) return ground && { x0, y0, w, h, pw, ph, data: new Uint8Array(pw * ph), ground };

    // Tile class per pixel, via a window of tiles around the chunk.
    const tc0 = Math.floor((x0 - pm) / TILE_SIZE);
    const tr0 = Math.floor((y0 - pm) / TILE_SIZE);
    const tcols = Math.ceil((x0 + w + pm) / TILE_SIZE) - tc0;
    const trows = Math.ceil((y0 + h + pm) / TILE_SIZE) - tr0;
    const cls = new Uint8Array(tcols * trows);
    for (let r = 0; r < trows; r++) for (let c = 0; c < tcols; c++) cls[r * tcols + c] = this.classAt(tc0 + c, tr0 + r);
    const classOf = (wx: number, wy: number) => cls[(Math.floor(wy / TILE_SIZE) - tr0) * tcols + Math.floor(wx / TILE_SIZE) - tc0];

    // 2. Close narrow concave gaps between roads (not lanes): open ground, and water (a sliver of water between a deck and its street becomes deck).
    for (const level of [5, 6]) {
      const close = closeGaps(cover, level, pw, ph, CLOSE_RADIUS);
      for (let py = 0; py < ph; py++)
        for (let px = 0; px < pw; px++) {
          const i = py * pw + px;
          if (!close[i] || cover[i] >= level) continue;
          const k = classOf(x0 - pm + px, y0 - pm + py);
          if (k === 0) cover[i] = level;
          else if (k === 3) {
            cover[i] = level;
            deck[i] = 1;
          }
        }
    }

    // 2b. A bike lane squeezed against a building lies inside the carriageway: it is drawn over the road there.
    const laneLevel = COVER.findIndex((c) => c.kind === 'lane') + 1;
    const raised = new Uint8Array(pw * ph);
    for (const i of ids) {
      const s = this.shapes.segments[i];
      if (!s.raised) continue;
      const px0 = Math.max(x0 - pm, Math.floor(Math.min(s.ax, s.bx) - s.half));
      const px1 = Math.min(x0 + w + pm - 1, Math.ceil(Math.max(s.ax, s.bx) + s.half));
      const py0 = Math.max(y0 - pm, Math.floor(Math.min(s.ay, s.by) - s.half));
      const py1 = Math.min(y0 + h + pm - 1, Math.ceil(Math.max(s.ay, s.by) + s.half));
      for (let py = py0; py <= py1; py++)
        for (let px = px0; px <= px1; px++) {
          const ci = (py - y0 + pm) * pw + px - x0 + pm;
          if ((cover[ci] === 5 || cover[ci] === 6 || cover[ci] <= laneLevel) && segmentDist(s, px + 0.5, py + 0.5) <= s.half) {
            cover[ci] = laneLevel;
            raised[ci] = 1;
          }
        }
    }

    // 3. A street's footprint over water next to a deck (the wedge where the street's clipped end and the deck's meet) joins the deck.
    for (let pass = 0; pass < 8; pass++) {
      const grow: number[] = [];
      for (let py = 1; py < ph - 1; py++)
        for (let px = 1; px < pw - 1; px++) {
          const i = py * pw + px;
          if (!cover[i] || deck[i] || cover[i] === 1 || classOf(x0 - pm + px, y0 - pm + py) !== 3) continue;
          if (deck[i - 1] || deck[i + 1] || deck[i - pw] || deck[i + pw]) grow.push(i);
        }
      for (const i of grow) deck[i] = 1;
    }

    // 3b. Wedges: a pixel of an open-ground tile that the outlines call water, touching a deck, joins the deck (the oblique shoreline cuts
    // through the quay tile, and the deck's edge would otherwise leave a sliver of water beside it).
    const wedge = new Uint8Array(pw * ph);
    if (ground)
      for (let pass = 0; pass < 6; pass++) {
        const grow: [number, number][] = [];
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const px = x + pm;
            const py = y + pm;
            const i = py * pw + px;
            if (deck[i] || ground.fin[y * w + x] !== WATER || classOf(x0 + x, y0 + y) !== 0) continue;
            const n = [i - 1, i + 1, i - pw, i + pw].find((j) => deck[j]);
            if (n !== undefined) grow.push([i, Math.max(cover[n], 1)]);
          }
        for (const [i, lv] of grow) {
          deck[i] = 1;
          wedge[i] = 1;
          if (cover[i] < lv) cover[i] = lv;
        }
      }

    // 4. Splitter islands are carved out of the roads (after the closing, so it doesn't fill them back in).
    for (const isl of this.shapes.islands) {
      if (isl.maxX < x0 - pm || isl.minX > x0 + w + pm || isl.maxY < y0 - pm || isl.minY > y0 + h + pm) continue;
      for (let py = Math.max(y0 - pm, Math.floor(isl.minY)); py <= Math.min(y0 + h + pm - 1, Math.ceil(isl.maxY)); py++)
        for (let px = Math.max(x0 - pm, Math.floor(isl.minX)); px <= Math.min(x0 + w + pm - 1, Math.ceil(isl.maxX)); px++)
          if (this.shapes.inIsland(px + 0.5, py + 0.5)) cover[(py - y0 + pm) * pw + px - x0 + pm] = 0;
    }

    // 5. Pack: level, deck, drawn, over water, road tile.
    const data = new Uint8Array(pw * ph);
    for (let py = 0; py < ph; py++)
      for (let px = 0; px < pw; px++) {
        const i = py * pw + px;
        const level = cover[i];
        const k = classOf(x0 - pm + px, y0 - pm + py);
        let v = level | (deck[i] ? DECK : 0) | (k === 1 ? ROAD_TILE : 0);
        const x = px - pm;
        const y = py - pm;
        if (level && x >= 0 && y >= 0 && x < w && y < h) {
          // Shore: a pixel of a water tile that the outlines call land (a boundary tile's final kind is not water).
          const kind = ground ? ground.fin[y * w + x] : -1;
          const shore = k === 3 && !deck[i] && level > 1 && kind >= 0 && kind !== WATER;
          // A walkway (level 1) is only drawn over water; everything else on open ground, and over water as a deck or shore pixel.
          // A deck pixel the outlines call water or grass on a land tile (the shoreline cuts the quay tile; a grass strip at the end of a deck) is drawn too: a walkway is otherwise skipped on land.
          if (k === 0 && (wedge[i] || (deck[i] && (kind === WATER || kind === GRASS)))) v |= DRAWN | OVER_WATER;
          else if (k === 1 && raised[i]) v |= DRAWN; // a lane over a junction's road tiles (tiles draw plain asphalt there)
          else if (k === 0 ? level > 1 : k === 3 && (deck[i] === 1 || shore)) {
            v |= DRAWN;
            if (k === 3 && !shore) v |= OVER_WATER;
          }
        }
        if (!level && (k === 3 || (ground && x >= 0 && y >= 0 && x < w && y < h && ground.fin[y * w + x] === WATER))) v |= WATERSIDE;
        data[i] = v;
      }
    return { x0, y0, w, h, pw, ph, data, treads, plaza, ground };
  }
}

/** The surface the field gives a pixel (world coordinates inside the field's chunk), or undefined when it has none of its own. */
export function fieldSurface(f: Field, x: number, y: number): Surface | undefined {
  const px = Math.floor(x) - f.x0 + MARGIN;
  const py = Math.floor(y) - f.y0 + MARGIN;
  if (px < MARGIN || py < MARGIN || px >= MARGIN + f.w || py >= MARGIN + f.h) return undefined;
  const v = f.data[py * f.pw + px];
  return v & DRAWN ? COVER[(v & LEVEL) - 1].surface : undefined;
}

/** The kind the outlines give a pixel of a boundary tile (grass, paving, water), or undefined elsewhere. */
export function groundSurface(f: Field, x: number, y: number): Surface | undefined {
  const g = f.ground;
  if (!g) return undefined;
  const px = Math.floor(x) - f.x0;
  const py = Math.floor(y) - f.y0;
  if (px < 0 || py < 0 || px >= f.w || py >= f.h) return undefined;
  const k = g.fin[py * f.w + px];
  return k < 0 ? undefined : k === WATER ? 'water' : k === GRASS ? 'grass' : 'paving';
}

/** Chamfer (3-4) distance transform: for every pixel, 3 × the distance to the nearest feature pixel (feature = 1). */
export function distance(feature: Uint8Array, w: number, h: number): Uint16Array {
  const INF = 60000;
  const d = new Uint16Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = feature[i] ? 0 : INF;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 3);
      if (y > 0) {
        v = Math.min(v, d[i - w] + 3);
        if (x > 0) v = Math.min(v, d[i - w - 1] + 4);
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4);
      }
      d[i] = v;
    }
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      let v = d[i];
      if (x < w - 1) v = Math.min(v, d[i + 1] + 3);
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + 3);
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + 4);
        if (x > 0) v = Math.min(v, d[i + w - 1] + 4);
      }
      d[i] = v;
    }
  return d;
}

/** Morphological closing (dilate then erode by `radius` px) of the pixels covered at `level`; returns the closed mask. */
function closeGaps(cover: Uint8Array, level: number, w: number, h: number, radius: number): Uint8Array {
  const feature = new Uint8Array(w * h);
  let any = false;
  for (let i = 0; i < feature.length; i++)
    if (cover[i] === level) {
      feature[i] = 1;
      any = true;
    }
  if (!any) return feature;
  const near = distance(feature, w, h);
  const outside = new Uint8Array(w * h);
  for (let i = 0; i < outside.length; i++) outside[i] = near[i] > radius * 3 ? 1 : 0; // not within `radius` of the shape
  const far = distance(outside, w, h);
  const closed = new Uint8Array(w * h);
  for (let i = 0; i < closed.length; i++) closed[i] = far[i] > radius * 3 ? 1 : 0;
  return closed;
}
