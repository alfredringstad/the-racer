import { isBikeLaneId, surfaceOfTileId, T, TILE_SIZE, TILESET_COLUMNS } from './tiles';
import { prop, type TiledMap } from './TrackMap';

/**
 * Bike lane stretches that run at an angle to the tile grid. Tiles can only draw them as a staircase, so the generator
 * leaves them out of the tile layer and writes their centrelines (layer `lanes`, with `widthPx`) instead; here each chunk
 * strokes them at pixel resolution: a straight band with a curb along both edges, drawn over open ground (paving/grass)
 * only. Roads and the tile-painted lanes beside it count as paved, so the lane stays flush with them and gets no curb there.
 * Physics: `contains` backs `TrackMap.bikeLaneAt` and the tile surfaces under a lane become asphalt.
 */

/** How far (px) the curb search looks into the lane. */
const CURB_DEPTH = 3;
const CELL = 128;

interface Segment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  half: number;
}

export class LaneOverlay {
  private readonly pixels: Uint8ClampedArray;
  private readonly sheetW: number;
  private readonly segments: Segment[] = [];
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly scene: Phaser.Scene,
    map: TiledMap,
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

    for (const o of map.layers.find((l) => l.name === 'lanes')?.objects ?? []) {
      if (!o.polyline) continue;
      const half = (prop<number>(o.properties, 'widthPx') ?? 32) / 2;
      for (let i = 1; i < o.polyline.length; i++) {
        const seg = { ax: o.x + o.polyline[i - 1].x, ay: o.y + o.polyline[i - 1].y, bx: o.x + o.polyline[i].x, by: o.y + o.polyline[i].y, half };
        const id = this.segments.push(seg) - 1;
        for (let cy = Math.floor((Math.min(seg.ay, seg.by) - half) / CELL); cy <= Math.floor((Math.max(seg.ay, seg.by) + half) / CELL); cy++)
          for (let cx = Math.floor((Math.min(seg.ax, seg.bx) - half) / CELL); cx <= Math.floor((Math.max(seg.ax, seg.bx) + half) / CELL); cx++) {
            const k = `${cx},${cy}`;
            if (!this.buckets.has(k)) this.buckets.set(k, []);
            this.buckets.get(k)!.push(id);
          }
      }
    }
  }

  get any() {
    return this.segments.length > 0;
  }

  private static dist(s: Segment, x: number, y: number) {
    const dx = s.bx - s.ax;
    const dy = s.by - s.ay;
    const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (y - s.ay) * dy) / (dx * dx + dy * dy || 1e-9)));
    return Math.hypot(x - s.ax - t * dx, y - s.ay - t * dy);
  }

  /** Whether the point lies on a vector lane. */
  contains(x: number, y: number) {
    for (const i of this.buckets.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? []) {
      const s = this.segments[i];
      if (LaneOverlay.dist(s, x, y) <= s.half) return true;
    }
    return false;
  }

  private tileAt(c: number, r: number) {
    if (c < 0 || r < 0 || c >= this.width || r >= this.height) return -1;
    return this.ground[r * this.width + c] - this.firstgid;
  }

  /** 0 open ground the lane may cover, 1 paved (roads, tile-painted lanes), 2 anything else (buildings, water). Off-map is paved. */
  private classAt(c: number, r: number) {
    const id = this.tileAt(c, r);
    if (id === -1) return 1;
    if (id === T.GRASS || id === T.GRASS_FLOWERS || id === T.PAVING) return 0;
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

  /** Strokes the lanes inside the chunk; returns undefined when it has none. */
  drawChunk(key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    const pm = CURB_DEPTH;
    const pw = w + 2 * pm;
    const ph = h + 2 * pm;
    // Segments near the chunk.
    const ids = new Set<number>();
    for (let cy = Math.floor((y0 - pm) / CELL); cy <= Math.floor((y0 + h + pm) / CELL); cy++)
      for (let cx = Math.floor((x0 - pm) / CELL); cx <= Math.floor((x0 + w + pm) / CELL); cx++) for (const i of this.buckets.get(`${cx},${cy}`) ?? []) ids.add(i);
    if (!ids.size) return undefined;

    // Which pixels (with a margin for the curb search) are on a lane: each segment marks the pixels whose centre is within half its width.
    const onLane = new Uint8Array(pw * ph);
    let any = false;
    for (const i of ids) {
      const s = this.segments[i];
      const px0 = Math.max(x0 - pm, Math.floor(Math.min(s.ax, s.bx) - s.half));
      const px1 = Math.min(x0 + w + pm - 1, Math.ceil(Math.max(s.ax, s.bx) + s.half));
      const py0 = Math.max(y0 - pm, Math.floor(Math.min(s.ay, s.by) - s.half));
      const py1 = Math.min(y0 + h + pm - 1, Math.ceil(Math.max(s.ay, s.by) + s.half));
      for (let py = py0; py <= py1; py++)
        for (let px = px0; px <= px1; px++)
          if (LaneOverlay.dist(s, px + 0.5, py + 0.5) <= s.half) {
            onLane[(py - y0 + pm) * pw + px - x0 + pm] = 1;
            any = true;
          }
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

    // Paved = lane or road; the curb runs along its edge where the other side is open ground or a building, not along a road.
    const paved = new Uint8Array(pw * ph);
    for (let py = 0; py < ph; py++) for (let px = 0; px < pw; px++) paved[py * pw + px] = onLane[py * pw + px] || classOf(x0 - pm + px, y0 - pm + py) === 1 ? 1 : 0;

    const base = T.BIKE_LANE + 14;
    const profile = [this.texel(base, 8, 0), this.texel(base, 8, 1), this.texel(base, 8, 2)];
    const interior = T.BIKE_LANE + 15;
    const data = new Uint32Array(w * h);
    let drawn = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y + pm) * pw + x + pm;
        if (!onLane[i] || classOf(x0 + x, y0 + y) !== 0) continue;
        let dist = CURB_DEPTH + 1;
        for (let dy = -CURB_DEPTH; dy <= CURB_DEPTH; dy++)
          for (let dx = -CURB_DEPTH; dx <= CURB_DEPTH; dx++) if (!paved[i + dy * pw + dx]) dist = Math.min(dist, Math.max(Math.abs(dx), Math.abs(dy)));
        const road = this.texel(interior, (x0 + x) & 15, (y0 + y) & 15);
        data[y * w + x] = dist > CURB_DEPTH ? road : dist === CURB_DEPTH ? mix(profile[dist - 1], road, 0.6) : profile[dist - 1];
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

/** Blend of two 0xAABBGGRR colours: `t` of `b`, the rest of `a`. */
function mix(a: number, b: number, t: number) {
  const ch = (shift: number) => Math.round(((a >>> shift) & 255) * (1 - t) + ((b >>> shift) & 255) * t);
  return (255 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
