import { T, TILE_SIZE, TILESET_COLUMNS } from './tiles';

/**
 * Smooths the staircase where grass, paving and water meet on the tile grid (roads and buildings have their own
 * smoothing and are left alone). Each kind's tile-level mask is blurred, and every pixel takes the kind with the most
 * weight. Straight edges stay where they are; only pixels that change kind are drawn, into a per-chunk canvas on top of
 * the tilemap, using texels from the new kind's base tile.
 */

/** Tiles around a boundary tile whose pixels may change. */
const REACH = 2;
/** Blur weights for offsets 0..REACH. */
const KERNEL = [4, 3, 2, 1];
/** Edge resolution in px: the kind is decided once per RES×RES block. */
const RES = 2;
/** Tileset id whose texels fill a pixel of each kind (index = kind). */
const KIND_TILE = [T.GRASS, T.WATER, T.PAVING];
const KINDS = KIND_TILE.length;

export class GroundEdges {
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

  /** 0 grass, 1 water, 2 paving, -1 anything else (roads, buildings, off-map). */
  private kindAt(c: number, r: number): number {
    if (c < 0 || r < 0 || c >= this.width || r >= this.height) return -1;
    const id = this.ground[r * this.width + c] - this.firstgid;
    if (id === T.GRASS || id === T.GRASS_FLOWERS) return 0;
    if (id === T.WATER || id === T.WATER_SHORE) return 1;
    if (id === T.PAVING) return 2;
    return -1;
  }

  private texel(id: number, x: number, y: number) {
    const col = id % TILESET_COLUMNS;
    const row = Math.floor(id / TILESET_COLUMNS);
    const i = ((row * TILE_SIZE + y) * this.sheetW + col * TILE_SIZE + x) * 4;
    const p = this.pixels;
    return (p[i + 3] << 24) | (p[i + 2] << 16) | (p[i + 1] << 8) | p[i];
  }

  /** Redraws the changed ground-edge pixels inside the chunk; returns undefined when there are none. */
  drawChunk(key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    const c0 = x0 / TILE_SIZE;
    const r0 = y0 / TILE_SIZE;
    const cols = w / TILE_SIZE;
    const rows = h / TILE_SIZE;

    // Quick reject: a tile only matters if two different kinds meet within one tile of it.
    const m = REACH + 1;
    const ww = cols + 2 * m;
    const wh = rows + 2 * m;
    const kinds = new Int8Array(ww * wh);
    for (let r = 0; r < wh; r++) for (let c = 0; c < ww; c++) kinds[r * ww + c] = this.kindAt(c0 + c - m, r0 + r - m);
    const candidate = new Uint8Array(cols * rows);
    let any = false;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const own = kinds[(r + m) * ww + c + m];
        if (own < 0) continue;
        let differs = false;
        for (let dr = -1; dr <= 1 && !differs; dr++)
          for (let dc = -1; dc <= 1 && !differs; dc++) {
            const k = kinds[(r + m + dr) * ww + c + m + dc];
            differs = k >= 0 && k !== own;
          }
        if (differs) { candidate[r * cols + c] = 1; any = true; }
      }
    if (!any) return undefined;

    // Blurred per-kind masks over the window.
    const norm = KERNEL[0] + 2 * (KERNEL[1] + KERNEL[2] + KERNEL[3]);
    const clampI = (v: number, n: number) => Math.max(0, Math.min(n - 1, v));
    const blurred: Float32Array[] = [];
    for (let k = 0; k < KINDS; k++) {
      const tmp = new Float32Array(ww * wh);
      for (let r = 0; r < wh; r++)
        for (let c = 0; c < ww; c++) {
          let s = 0;
          for (let d = -REACH; d <= REACH; d++) s += KERNEL[Math.abs(d)] * (kinds[r * ww + clampI(c + d, ww)] === k ? 1 : 0);
          tmp[r * ww + c] = s / norm;
        }
      const out = new Float32Array(ww * wh);
      for (let r = 0; r < wh; r++)
        for (let c = 0; c < ww; c++) {
          let s = 0;
          for (let d = -REACH; d <= REACH; d++) s += KERNEL[Math.abs(d)] * tmp[clampI(r + d, wh) * ww + c];
          out[r * ww + c] = s / norm;
        }
      blurred.push(out);
    }

    const sample = (k: number, u: number, v: number) => {
      const ur = Math.floor(u), vr = Math.floor(v);
      const fx = u - ur, fy = v - vr;
      const b = blurred[k];
      const a0 = b[clampI(vr, wh) * ww + clampI(ur, ww)], a1 = b[clampI(vr, wh) * ww + clampI(ur + 1, ww)];
      const c0v = b[clampI(vr + 1, wh) * ww + clampI(ur, ww)], c1 = b[clampI(vr + 1, wh) * ww + clampI(ur + 1, ww)];
      return (a0 * (1 - fx) + a1 * fx) * (1 - fy) + (c0v * (1 - fx) + c1 * fx) * fy;
    };

    const data = new Uint32Array(w * h);
    let drawn = 0;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (!candidate[r * cols + c]) continue;
        const own = kinds[(r + m) * ww + c + m];
        for (let y = 0; y < TILE_SIZE; y++) {
          const v = (Math.floor(y / RES) * RES + RES / 2 + r * TILE_SIZE) / TILE_SIZE - 0.5 + m;
          for (let x = 0; x < TILE_SIZE; x++) {
            const u = (Math.floor(x / RES) * RES + RES / 2 + c * TILE_SIZE) / TILE_SIZE - 0.5 + m;
            let best = own, bestW = sample(own, u, v);
            for (let k = 0; k < KINDS; k++) {
              if (k === own) continue;
              const wk = sample(k, u, v);
              if (wk > bestW + 1e-4) { best = k; bestW = wk; }
            }
            if (best === own) continue;
            data[(r * TILE_SIZE + y) * w + c * TILE_SIZE + x] = this.texel(KIND_TILE[best], x, y);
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
    return this.scene.add.image(x0, y0, key).setOrigin(0).setDepth(0.26);
  }
}
