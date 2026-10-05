import { isBikeLaneId, surfaceOfTileId, T, TILE_SIZE, TILESET_COLUMNS } from './tiles';

/**
 * Smooths the staircase that oblique bike lanes leave on the tile grid (RoadEdges does the same for roads).
 *
 * The tile-level masks of "bike lane or road" and of "bike lane" are blurred and thresholded per pixel, so a lane
 * running at a slant becomes one straight band parallel to the grass or paving beside it, with its curb following the
 * new edge. Only lanes within `REACH` tiles of a 45° corner tile are touched, so axis-aligned lanes stay as they are.
 * Road tiles are never redrawn, and the lane stays flush with a road beside it. Pixels are drawn into a per-chunk canvas
 * (depth 0.27) on top of the tilemap and the other edge smoothers; physics still uses the tiles.
 */

/** Tiles around a diagonal lane tile that get redrawn; also the blur radius. */
const REACH = 3;
/** Blur weights for offsets 0..REACH. */
const KERNEL = [4, 3, 2, 1];
const NORM = KERNEL[0] + 2 * (KERNEL[1] + KERNEL[2] + KERNEL[3]);
/** Threshold that keeps a straight 2-tile-wide band's edge where it is (edge sits between an inside and an outside tile centre). */
const THRESHOLD = (KERNEL[0] + 2 * KERNEL[1] + KERNEL[2]) / (2 * NORM);
/** Edge resolution in px: the mask is sampled once per RES×RES block. */
const RES = 2;
/** How far (px) the curb search looks into the lane. */
const CURB_DEPTH = 3;

const OUTSIDE = 0;
const ROAD = 1;
const LANE = 2;

export class BikeLaneEdges {
  private readonly pixels: Uint8ClampedArray;
  private readonly sheetW: number;

  constructor(
    private readonly scene: Phaser.Scene,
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

  /** What a tile is for lane smoothing. Off-map counts as road, as in the generator. */
  private kindAt(c: number, r: number) {
    const id = this.tileAt(c, r);
    if (id === -1) return ROAD;
    if (isBikeLaneId(id)) return LANE;
    const s = surfaceOfTileId(id);
    return s === 'asphalt' || s === 'cobble' ? ROAD : OUTSIDE;
  }

  private isDiagLane(c: number, r: number) {
    const id = this.tileAt(c, r);
    return id >= T.BIKE_LANE_DIAG && id < T.BIKE_LANE_DIAG + 8;
  }

  private texel(id: number, x: number, y: number) {
    const col = id % TILESET_COLUMNS;
    const row = Math.floor(id / TILESET_COLUMNS);
    const i = ((row * TILE_SIZE + y) * this.sheetW + col * TILE_SIZE + x) * 4;
    const p = this.pixels;
    return (p[i + 3] << 24) | (p[i + 2] << 16) | (p[i + 1] << 8) | p[i];
  }

  /** Redraws the oblique lane edges inside the chunk; returns undefined when it has none. */
  drawChunk(key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    const c0 = x0 / TILE_SIZE;
    const r0 = y0 / TILE_SIZE;
    const cols = w / TILE_SIZE;
    const rows = h / TILE_SIZE;

    // Tiles to redraw: near a diagonal lane tile, not road, and nowhere near water (bridges) or buildings.
    const affected = new Uint8Array(cols * rows);
    let any = false;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (this.kindAt(c0 + c, r0 + r) === ROAD) continue;
        let near = false;
        for (let dr = -REACH; dr <= REACH && !near; dr++) for (let dc = -REACH; dc <= REACH && !near; dc++) near = this.isDiagLane(c0 + c + dc, r0 + r + dr);
        if (!near) continue;
        let ok = true;
        for (let dr = -1; dr <= 1 && ok; dr++)
          for (let dc = -1; dc <= 1 && ok; dc++) {
            const s = surfaceOfTileId(this.tileAt(c0 + c + dc, r0 + r + dr));
            if (s === 'water' || (dr === 0 && dc === 0 && s === 'building')) ok = false;
          }
        if (ok) {
          affected[r * cols + c] = 1;
          any = true;
        }
      }
    if (!any) return undefined;

    // Blurred masks (paved = lane or road; lane) on a window of tiles around the chunk.
    const m = REACH + 1;
    const ww = cols + 2 * m;
    const wh = rows + 2 * m;
    const clampI = (v: number, n: number) => Math.max(0, Math.min(n - 1, v));
    const blurMask = (inMask: (kind: number) => boolean) => {
      const mask = new Float32Array(ww * wh);
      for (let r = 0; r < wh; r++) for (let c = 0; c < ww; c++) mask[r * ww + c] = inMask(this.kindAt(c0 + c - m, r0 + r - m)) ? 1 : 0;
      const tmp = new Float32Array(ww * wh);
      const out = new Float32Array(ww * wh);
      for (let r = 0; r < wh; r++)
        for (let c = 0; c < ww; c++) {
          let s = 0;
          for (let k = -REACH; k <= REACH; k++) s += KERNEL[Math.abs(k)] * mask[r * ww + clampI(c + k, ww)];
          tmp[r * ww + c] = s / NORM;
        }
      for (let r = 0; r < wh; r++)
        for (let c = 0; c < ww; c++) {
          let s = 0;
          for (let k = -REACH; k <= REACH; k++) s += KERNEL[Math.abs(k)] * tmp[clampI(r + k, wh) * ww + c];
          out[r * ww + c] = s / NORM;
        }
      return out;
    };
    const paved = blurMask((k) => k !== OUTSIDE);
    const lane = blurMask((k) => k === LANE);
    const sample = (blur: Float32Array, px: number, py: number) => {
      const v = (Math.floor(py / RES) * RES + RES / 2) / TILE_SIZE - 0.5 + m;
      const u = (Math.floor(px / RES) * RES + RES / 2) / TILE_SIZE - 0.5 + m;
      const vr = Math.floor(v);
      const ur = Math.floor(u);
      const fx = u - ur;
      const fy = v - vr;
      const a = blur[clampI(vr, wh) * ww + clampI(ur, ww)];
      const b = blur[clampI(vr, wh) * ww + clampI(ur + 1, ww)];
      const c = blur[clampI(vr + 1, wh) * ww + clampI(ur, ww)];
      const d = blur[clampI(vr + 1, wh) * ww + clampI(ur + 1, ww)];
      return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
    };

    // Inside/outside per pixel, with a margin so the curb search can look past the chunk edge.
    const pm = CURB_DEPTH;
    const pw = w + 2 * pm;
    const ph = h + 2 * pm;
    const inside = new Uint8Array(pw * ph);
    const insideLane = new Uint8Array(pw * ph);
    for (let py = 0; py < ph; py++)
      for (let px = 0; px < pw; px++) {
        inside[py * pw + px] = sample(paved, px - pm, py - pm) >= THRESHOLD ? 1 : 0;
        insideLane[py * pw + px] = sample(lane, px - pm, py - pm) >= THRESHOLD ? 1 : 0;
      }

    // Curb colours, read from the north edge of a lane tile with its other sides open.
    const base = T.BIKE_LANE + 14;
    const profile = [this.texel(base, 8, 0), this.texel(base, 8, 1), this.texel(base, 8, 2)];
    const interior = T.BIKE_LANE + 15;
    const groundTile = (c: number, r: number) => {
      const id = this.tileAt(c, r);
      return id === T.GRASS || id === T.GRASS_FLOWERS ? T.GRASS : T.PAVING;
    };

    const data = new Uint32Array(w * h);
    let drawn = 0;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (!affected[r * cols + c]) continue;
        const ownLane = this.kindAt(c0 + c, r0 + r) === LANE;
        for (let y = 0; y < TILE_SIZE; y++)
          for (let x = 0; x < TILE_SIZE; x++) {
            const px = c * TILE_SIZE + x;
            const py = r * TILE_SIZE + y;
            const i = (py + pm) * pw + px + pm;
            let colour: number | undefined;
            if (inside[i] && (ownLane || insideLane[i])) {
              // Distance to the nearest pixel outside the lane/road decides the curb band; roads beside it count as inside.
              let dist = CURB_DEPTH + 1;
              for (let dy = -CURB_DEPTH; dy <= CURB_DEPTH; dy++)
                for (let dx = -CURB_DEPTH; dx <= CURB_DEPTH; dx++)
                  if (!inside[i + dy * pw + dx]) dist = Math.min(dist, Math.max(Math.abs(dx), Math.abs(dy)));
              const road = this.texel(interior, x, y);
              colour = dist > CURB_DEPTH ? road : dist === CURB_DEPTH ? mix(profile[dist - 1], road, 0.6) : profile[dist - 1];
            } else if (ownLane) {
              // The lane no longer reaches this pixel: take the ground of the nearest open neighbour tile.
              let best = Infinity;
              let tile: number = T.PAVING;
              for (let dr = -1; dr <= 1; dr++)
                for (let dc = -1; dc <= 1; dc++) {
                  if (this.kindAt(c0 + c + dc, r0 + r + dr) !== OUTSIDE) continue;
                  const dx = Math.max(dc * TILE_SIZE - x - 0.5, x + 0.5 - (dc + 1) * TILE_SIZE, 0);
                  const dy = Math.max(dr * TILE_SIZE - y - 0.5, y + 0.5 - (dr + 1) * TILE_SIZE, 0);
                  const d = dx * dx + dy * dy;
                  if (d < best) [best, tile] = [d, groundTile(c0 + c + dc, r0 + r + dr)];
                }
              colour = this.texel(tile, x, y);
            }
            if (colour !== undefined) {
              data[py * w + px] = colour;
              drawn++;
            }
          }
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
