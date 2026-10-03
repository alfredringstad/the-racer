import { isBikeLaneId, surfaceOfTileId, T, TILE_SIZE, TILESET_COLUMNS } from './tiles';

/**
 * Smooths the staircase that oblique roads leave on the tile grid.
 *
 * The generator paints a road tile by tile, so a street that isn't axis-aligned becomes runs of
 * square tiles joined by 45° corner tiles. Here the tile-level road mask is blurred and
 * thresholded at pixel resolution, which turns the staircase into one straight edge, and the
 * tiles near such an edge are redrawn into a per-chunk canvas (curb included, using the pixels
 * of the road tiles themselves). Axis-aligned roads are left alone: they are only touched when
 * a diagonal corner tile lies within `REACH` tiles. Physics still uses the tiles.
 */

/** Tiles around a diagonal corner tile that get redrawn; also the blur radius. */
const REACH = 3;
/** Blur weights for offsets 0..REACH. */
const KERNEL = [4, 3, 2, 1];
/** Edge resolution in px: the road mask is sampled once per RES×RES block. */
const RES = 2;
/** How far (px) the curb search looks into the road. */
const CURB_DEPTH = 3;

const ASPHALT = 1;
const COBBLE = 2;

export class RoadEdges {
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

  /** 0 = not road, 1 = asphalt, 2 = cobble. Off-map counts as road, as in the generator. */
  private roadAt(c: number, r: number) {
    const id = this.tileAt(c, r);
    if (id === -1) return ASPHALT;
    if ((id >= T.ROAD_ASPHALT && id < T.ROAD_COBBLE) || (id >= T.ROAD_ASPHALT_DIAG && id < T.ROAD_COBBLE_DIAG) || isBikeLaneId(id)) return ASPHALT;
    if ((id >= T.ROAD_COBBLE && id < T.ROAD_COBBLE + 16) || (id >= T.ROAD_COBBLE_DIAG && id < T.ROAD_COBBLE_DIAG + 4)) return COBBLE;
    return 0;
  }

  private isDiag(c: number, r: number) {
    const id = this.tileAt(c, r);
    return id >= T.ROAD_ASPHALT_DIAG && id < T.ROAD_ASPHALT_DIAG + 8;
  }

  /** RGBA of pixel (x, y) of tileset tile `id`, packed little-endian as 0xAABBGGRR. */
  private texel(id: number, x: number, y: number) {
    const col = id % TILESET_COLUMNS;
    const row = Math.floor(id / TILESET_COLUMNS);
    const i = ((row * TILE_SIZE + y) * this.sheetW + col * TILE_SIZE + x) * 4;
    const p = this.pixels;
    return (p[i + 3] << 24) | (p[i + 2] << 16) | (p[i + 1] << 8) | p[i];
  }

  /** Redraws the oblique road edges inside the chunk; returns undefined when it has none. */
  drawChunk(key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    const c0 = x0 / TILE_SIZE;
    const r0 = y0 / TILE_SIZE;
    const cols = w / TILE_SIZE;
    const rows = h / TILE_SIZE;

    // Tiles to redraw: within REACH of a diagonal corner, and not buildings or next to water (bridges).
    const affected = new Uint8Array(cols * rows);
    let any = false;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        let near = false;
        for (let dr = -REACH; dr <= REACH && !near; dr++) for (let dc = -REACH; dc <= REACH && !near; dc++) near = this.isDiag(c0 + c + dc, r0 + r + dr);
        if (!near) continue;
        let ok = true;
        for (let dr = -1; dr <= 1 && ok; dr++)
          for (let dc = -1; dc <= 1 && ok; dc++) {
            const s = surfaceOfTileId(this.tileAt(c0 + c + dc, r0 + r + dr));
            if (s === 'water' || (dr === 0 && dc === 0 && (s === 'building' || isBikeLaneId(this.tileAt(c0 + c, r0 + r))))) ok = false; // bike lanes keep their tint
          }
        if (ok) {
          affected[r * cols + c] = 1;
          any = true;
        }
      }
    if (!any) return undefined;

    // Blurred road mask on a window of tiles around the chunk.
    const m = REACH + 1;
    const ww = cols + 2 * m;
    const wh = rows + 2 * m;
    const mask = new Float32Array(ww * wh);
    for (let r = 0; r < wh; r++) for (let c = 0; c < ww; c++) mask[r * ww + c] = this.roadAt(c0 + c - m, r0 + r - m) ? 1 : 0;
    const norm = KERNEL[0] + 2 * KERNEL.slice(1).reduce((a, b) => a + b, 0);
    const tmp = new Float32Array(ww * wh);
    const blur = new Float32Array(ww * wh);
    const clampI = (v: number, n: number) => Math.max(0, Math.min(n - 1, v));
    for (let r = 0; r < wh; r++)
      for (let c = 0; c < ww; c++) {
        let s = 0;
        for (let k = -REACH; k <= REACH; k++) s += KERNEL[Math.abs(k)] * mask[r * ww + clampI(c + k, ww)];
        tmp[r * ww + c] = s / norm;
      }
    for (let r = 0; r < wh; r++)
      for (let c = 0; c < ww; c++) {
        let s = 0;
        for (let k = -REACH; k <= REACH; k++) s += KERNEL[Math.abs(k)] * tmp[clampI(r + k, wh) * ww + c];
        blur[r * ww + c] = s / norm;
      }

    // Inside/outside per pixel, with a margin so the curb search can look past the chunk edge.
    const pm = CURB_DEPTH;
    const pw = w + 2 * pm;
    const ph = h + 2 * pm;
    const inside = new Uint8Array(pw * ph);
    for (let py = 0; py < ph; py++) {
      const v = (Math.floor((py - pm) / RES) * RES + RES / 2) / TILE_SIZE - 0.5 + m;
      const vr = Math.floor(v);
      const fy = v - vr;
      for (let px = 0; px < pw; px++) {
        const u = (Math.floor((px - pm) / RES) * RES + RES / 2) / TILE_SIZE - 0.5 + m;
        const ur = Math.floor(u);
        const fx = u - ur;
        const a = blur[clampI(vr, wh) * ww + clampI(ur, ww)];
        const b = blur[clampI(vr, wh) * ww + clampI(ur + 1, ww)];
        const c = blur[clampI(vr + 1, wh) * ww + clampI(ur, ww)];
        const d = blur[clampI(vr + 1, wh) * ww + clampI(ur + 1, ww)];
        inside[py * pw + px] = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy >= 0.5 ? 1 : 0;
      }
    }

    // Curb colours, read from the north edge of an open-sided road tile.
    const curb = (base: number) => [this.texel(base + 14, 8, 0), this.texel(base + 14, 8, 1), this.texel(base + 14, 8, 2)];
    const profile = { [ASPHALT]: curb(T.ROAD_ASPHALT), [COBBLE]: curb(T.ROAD_COBBLE) };
    const interior = { [ASPHALT]: T.ROAD_ASPHALT + 15, [COBBLE]: T.ROAD_COBBLE + 15 };

    const tex = this.scene.textures.createCanvas(key, w, h)!;
    const img = tex.context.createImageData(w, h);
    const out = new Uint32Array(img.data.buffer);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (!affected[r * cols + c]) continue;
        const own = this.roadAt(c0 + c, r0 + r);
        let kind = own;
        for (let dr = -1; dr <= 1 && !kind; dr++) for (let dc = -1; dc <= 1 && !kind; dc++) kind = this.roadAt(c0 + c + dc, r0 + r + dr);
        kind ||= ASPHALT;
        const ground = this.tileAt(c0 + c, r0 + r);
        for (let y = 0; y < TILE_SIZE; y++)
          for (let x = 0; x < TILE_SIZE; x++) {
            const px = c * TILE_SIZE + x;
            const py = r * TILE_SIZE + y;
            let colour: number;
            if (inside[(py + pm) * pw + px + pm]) {
              // Distance to the nearest pixel outside the road decides the curb band.
              let dist = CURB_DEPTH + 1;
              for (let dy = -CURB_DEPTH; dy <= CURB_DEPTH; dy++)
                for (let dx = -CURB_DEPTH; dx <= CURB_DEPTH; dx++)
                  if (!inside[(py + pm + dy) * pw + px + pm + dx]) dist = Math.min(dist, Math.max(Math.abs(dx), Math.abs(dy)));
              const road = this.texel(interior[kind as 1 | 2], x, y);
              // The gutter shadow is blended into the road so the edge doesn't read as a hard dark line.
              colour = dist > CURB_DEPTH ? road : dist === CURB_DEPTH ? mix(profile[kind as 1 | 2][dist - 1], road, 0.6) : profile[kind as 1 | 2][dist - 1];
            } else colour = this.texel(own ? T.PAVING : ground, x, y);
            out[py * w + px] = colour;
          }
      }
    tex.context.putImageData(img, 0, 0);
    tex.refresh();
    return this.scene.add.image(x0, y0, key).setOrigin(0).setDepth(0.25);
  }
}

/** Blend of two 0xAABBGGRR colours: `t` of `b`, the rest of `a`. */
function mix(a: number, b: number, t: number) {
  const ch = (shift: number) => Math.round(((a >>> shift) & 255) * (1 - t) + ((b >>> shift) & 255) * t);
  return (255 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
