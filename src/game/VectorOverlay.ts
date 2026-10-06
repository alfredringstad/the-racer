import { PALETTE } from './palette';
import { isBikeLaneId, surfaceOfTileId, T, TILE_SIZE, TILESET_COLUMNS } from './tiles';
import { ShapeIndex, fillArea, segmentDist } from './ShapeIndex';

/**
 * Roads and bike lanes that run at an angle to the tile grid. Tiles can only draw them as a staircase, so the generator
 * leaves them out of the tile layer (their cells are plain paving/grass) and writes their centrelines instead (layers
 * `roadshapes` and `lanes`, with `widthPx`). Each chunk strokes them here at pixel resolution: a straight band with a curb
 * along both edges, over open ground (paving/grass) only. Tile roads and tile lanes beside it count as paved, so the shape
 * stays flush with them and gets no curb there; where shapes overlap, asphalt wins over cobble over lane.
 * Physics: `TrackMap.surfaceAt` and `bikeLaneAt` ask the same `ShapeIndex`.
 */

/** How far (px) the curb search looks into the shape. */
const CURB_DEPTH = 3;
/** Concave gaps narrower than 2 × this (px) between road shapes are filled (a morphological closing), which rounds junction corners and removes slivers. */
const CLOSE_RADIUS = 7;
/** Pixels around a chunk that are computed too, so the closing and the curb search agree across chunk borders. */
const MARGIN = 2 * CLOSE_RADIUS + CURB_DEPTH + 2;

/** What covers a pixel: 0 nothing, otherwise the index into COVER. */
const COVER = [
  { kind: 'walkway', base: T.PAVING - 15 }, // pedestrian bridge deck: paving texture (surface = base + 15), drawn over water only
  { kind: 'lane', base: T.BIKE_LANE },
  { kind: 'cobble', base: T.ROAD_COBBLE },
  { kind: 'asphalt', base: T.ROAD_ASPHALT },
] as const;

export class VectorOverlay {
  private readonly pixels: Uint8ClampedArray;
  private readonly sheetW: number;

  constructor(
    private readonly scene: Phaser.Scene,
    private readonly shapes: ShapeIndex,
    private readonly ground: ArrayLike<number>,
    private readonly firstgid: number,
    private readonly width: number,
    private readonly height: number,
  ) {
    const img = scene.textures.get('tiles').getSourceImage() as HTMLImageElement | HTMLCanvasElement;
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    this.pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    this.sheetW = canvas.width;
  }

  private tileAt(c: number, r: number) {
    if (c < 0 || r < 0 || c >= this.width || r >= this.height) return -1;
    return this.ground[r * this.width + c] - this.firstgid;
  }

  /** 0 open ground the shapes may cover, 1 paved (road tiles, tile-painted lanes), 2 anything else (buildings), 3 water (only bridge decks cover it). Off-map is paved. */
  private classAt(c: number, r: number) {
    const id = this.tileAt(c, r);
    if (id === -1) return 1;
    if (id === T.GRASS || id === T.GRASS_FLOWERS || id === T.PAVING) return 0;
    if (id === T.WATER || id === T.WATER_SHORE) return 3;
    if (isBikeLaneId(id)) return 1;
    const s = surfaceOfTileId(id);
    return s === 'asphalt' || s === 'cobble' ? 1 : 2;
  }

  private texel(id: number, x: number, y: number) {
    const col = id % TILESET_COLUMNS;
    const row = Math.floor(id / TILESET_COLUMNS);
    const i = ((row * TILE_SIZE + y) * this.sheetW + col * TILE_SIZE + x) * 4;
    const p = this.pixels;
    return (p[i + 3] << 24) | (p[i + 2] << 16) | (p[i + 1] << 8) | p[i];
  }

  /** Strokes the shapes inside the chunk; returns undefined when it has none. */
  drawChunk(key: string, x0: number, y0: number, w: number, h: number, water?: Uint8Array): Phaser.GameObjects.Image | undefined {
    const pm = MARGIN;
    const pw = w + 2 * pm;
    const ph = h + 2 * pm;
    const ids = this.shapes.near(x0 - pm, y0 - pm, x0 + w + pm, y0 + h + pm);
    const areas = this.shapes.nearAreas(x0 - pm, y0 - pm, x0 + w + pm, y0 + h + pm);
    if (!ids.size && !areas.length) return undefined;

    // Cover per pixel (with a margin for the curb search). Lanes first, then cobble, then asphalt over them.
    const cover = new Uint8Array(pw * ph);
    const deck = new Uint8Array(pw * ph); // pixels on the deck of an oblique bridge
    let any = false;
    const order = [...ids].sort((a, b) => COVER.findIndex((c) => c.kind === this.shapes.segments[a].kind) - COVER.findIndex((c) => c.kind === this.shapes.segments[b].kind));
    for (const i of order) {
      const s = this.shapes.segments[i];
      const level = COVER.findIndex((c) => c.kind === s.kind) + 1;
      if (!level) continue;
      const px0 = Math.max(x0 - pm, Math.floor(Math.min(s.ax, s.bx) - s.half));
      const px1 = Math.min(x0 + w + pm - 1, Math.ceil(Math.max(s.ax, s.bx) + s.half));
      const py0 = Math.max(y0 - pm, Math.floor(Math.min(s.ay, s.by) - s.half));
      const py1 = Math.min(y0 + h + pm - 1, Math.ceil(Math.max(s.ay, s.by) + s.half));
      for (let py = py0; py <= py1; py++)
        for (let px = px0; px <= px1; px++)
          if (segmentDist(s, px + 0.5, py + 0.5) <= s.half) {
            const ci = (py - y0 + pm) * pw + px - x0 + pm;
            if (cover[ci] < level) cover[ci] = level;
            if (s.bridge) deck[ci] = 1;
            any = true;
          }
    }
    // Squares and car parks.
    for (const a of areas) {
      const level = COVER.findIndex((c) => c.kind === a.kind) + 1;
      if (!level) continue;
      fillArea(a, x0 - pm, y0 - pm, pw, ph, (x, y) => {
        if (cover[y * pw + x] < level) cover[y * pw + x] = level;
        any = true;
      });
    }
    if (!any) return undefined;

    // Tile class per pixel, via a window of tiles around the chunk.
    const tc0 = Math.floor((x0 - pm) / TILE_SIZE);
    const tr0 = Math.floor((y0 - pm) / TILE_SIZE);
    const tcols = Math.ceil((x0 + w + pm) / TILE_SIZE) - tc0;
    const trows = Math.ceil((y0 + h + pm) / TILE_SIZE) - tr0;
    const cls = new Uint8Array(tcols * trows);
    for (let r = 0; r < trows; r++) for (let c = 0; c < tcols; c++) cls[r * tcols + c] = this.classAt(tc0 + c, tr0 + r);
    const classOf = (wx: number, wy: number) => cls[(Math.floor(wy / TILE_SIZE) - tr0) * tcols + Math.floor(wx / TILE_SIZE) - tc0];

    // Close narrow concave gaps between road shapes (not lanes), on open ground only.
    for (const level of [3, 4]) {
      const close = closeGaps(cover, level, pw, ph, CLOSE_RADIUS);
      for (let py = 0; py < ph; py++)
        for (let px = 0; px < pw; px++) {
          const i = py * pw + px;
          if (!close[i] || cover[i] >= level) continue;
          const k = classOf(x0 - pm + px, y0 - pm + py);
          if (k === 0) cover[i] = level;
          else if (k === 3) {
            // A sliver of water left between a deck and the street it meets becomes deck.
            cover[i] = level;
            deck[i] = 1;
          }
        }
    }

    // A street's footprint over water next to a deck (the wedge where the street's clipped end and the deck's meet) joins the deck, so no water shows through.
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

    // Splitter islands are carved out of the roads (after the closing, so it doesn't fill them back in); the paving underneath shows.
    for (const isl of this.shapes.islands) {
      if (isl.maxX < x0 - pm || isl.minX > x0 + w + pm || isl.maxY < y0 - pm || isl.minY > y0 + h + pm) continue;
      for (let py = Math.max(y0 - pm, Math.floor(isl.minY)); py <= Math.min(y0 + h + pm - 1, Math.ceil(isl.maxY)); py++)
        for (let px = Math.max(x0 - pm, Math.floor(isl.minX)); px <= Math.min(x0 + w + pm - 1, Math.ceil(isl.maxX)); px++)
          if (this.shapes.inIsland(px + 0.5, py + 0.5)) cover[(py - y0 + pm) * pw + px - x0 + pm] = 0;
    }

    // Paved = covered or a road tile; the curb runs along its edge where the other side is open ground or a building, not along a road.
    const paved = new Uint8Array(pw * ph);
    for (let py = 0; py < ph; py++) for (let px = 0; px < pw; px++) paved[py * pw + px] = cover[py * pw + px] || classOf(x0 - pm + px, y0 - pm + py) === 1 ? 1 : 0;

    // Curb band by distance to the nearest unpaved pixel (3-4 chamfer: 3 per step, 4 diagonal; ≤ 4 is 1 px, ≤ 8 is 2 px, ≤ 12 is 3 px).
    const unpaved = new Uint8Array(pw * ph);
    for (let i = 0; i < unpaved.length; i++) unpaved[i] = paved[i] ? 0 : 1;
    const edge = distance(unpaved, pw, ph);
    const profiles = COVER.map((c) => [this.texel(c.base + 14, 8, 0), this.texel(c.base + 14, 8, 1), this.texel(c.base + 14, 8, 2)]);
    const data = new Uint32Array(w * h);
    let drawn = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y + pm) * pw + x + pm;
        const level = cover[i];
        const tileClass = classOf(x0 + x, y0 + y);
        // A water tile can hold shore pixels the outlines call land: roads cover those too (the paving would show between a deck and the street).
        const shore = tileClass === 3 && !deck[i] && !!water && !water[y * w + x] && level > 1;
        if (!level || (tileClass !== 0 && !(tileClass === 3 && deck[i]) && !shore)) continue;
        if (level === 1 && tileClass !== 3) continue; // a walkway is only drawn where it spans water: on land it is the paving already there
        const e = edge[i];
        const band = e <= 4 ? 1 : e <= 8 ? 2 : e <= 12 ? 3 : 4;
        const surface = this.texel(COVER[level - 1].base + 15, (x0 + x) & 15, (y0 + y) & 15);
        const profile = profiles[level - 1];
        // Over water the edge is a railing (lit top rail, dark rail, shadow on the deck), as on the tile bridges; elsewhere a curb.
        const edgeProfile = tileClass === 3 && !shore ? RAIL : profile;
        data[y * w + x] = band > CURB_DEPTH ? surface : band === CURB_DEPTH ? mix(edgeProfile[band - 1], surface, 0.6) : edgeProfile[band - 1];
        drawn++;
      }
    if (!drawn) return undefined;

    const tex = this.scene.textures.createCanvas(key, w, h)!;
    const img = tex.context.createImageData(w, h);
    new Uint32Array(img.data.buffer).set(data);
    tex.context.putImageData(img, 0, 0);
    tex.refresh();
    return this.scene.add.image(x0, y0, key).setOrigin(0).setDepth(0.27);
  }
}

const abgr = (hex: number) => (255 << 24) | ((hex & 0xff) << 16) | (hex & 0xff00) | ((hex >> 16) & 0xff);
/** Bridge railing bands, outermost first. */
const RAIL = [abgr(PALETTE.railDark), abgr(PALETTE.ink), abgr(PALETTE.shadow)];

/** Blend of two 0xAABBGGRR colours: `t` of `b`, the rest of `a`. */
function mix(a: number, b: number, t: number) {
  const ch = (shift: number) => Math.round(((a >>> shift) & 255) * (1 - t) + ((b >>> shift) & 255) * t);
  return (255 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** Chamfer (3-4) distance transform: for every pixel, 3 × the distance to the nearest feature pixel (feature = 1). */
function distance(feature: Uint8Array, w: number, h: number): Uint16Array {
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
