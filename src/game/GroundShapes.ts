import { PALETTE } from './palette';
import { T, TILE_SIZE, TILESET_COLUMNS } from './tiles';
import { prop, type TiledMap } from './TrackMap';

/**
 * The boundary between grass, paving and water, drawn from the OSM outlines instead of the tile grid.
 *
 * The generator paints each tile by whether its centre lies inside a grass or water polygon, so every edge is a staircase. It
 * also writes the polygons themselves (layer `areashapes`); here each chunk rasterises them per pixel (even-odd scanline) and
 * redraws the tiles where two of the three kinds meet: a pixel takes the kind the polygons say (water over grass over paving),
 * but only a kind that a neighbouring tile has and only within `BAND` px of that tile, so tile-level decisions that don't come
 * from the polygons (sidewalks carved out of grass, bridge decks, roads over grass) stay as they are. Tiles with water are redrawn
 * whole, with the stone quay edge and its shadow along the north-facing shore, as the shore tile has them. Roads, buildings and
 * everything else are left alone. Per-chunk canvas at depth 0.26.
 */

/** Kinds, as indices into KIND_TILE. */
export const GRASS = 0;
export const WATER = 1;
export const PAVING = 2;
const KIND_TILE = [T.GRASS, T.WATER, T.PAVING];
/** A pixel may change to a neighbouring tile's kind only this close (px) to that tile. */
const BAND = 12;

/** The per-pixel result of the outlines for one chunk. */
export interface GroundData {
  x0: number;
  y0: number;
  w: number;
  h: number;
  cols: number;
  rows: number;
  /** Margin (tiles) of the `kinds` window, and its width. */
  m: number;
  ww: number;
  /** Kind of each tile in the window (-1: roads, buildings, decks, off-map). */
  kinds: Int8Array;
  /** Per tile: bit 1 candidate (two of the three kinds meet), bit 2 has water around. */
  cand: Uint8Array;
  /** Final kind per pixel of the candidate tiles, -1 elsewhere. */
  fin: Int8Array;
}

interface Area {
  kind: typeof GRASS | typeof WATER;
  /** Flat x0, y0, x1, y1 per edge, map px. */
  edges: number[];
  minY: number;
  maxY: number;
}

const abgr = (hex: number) => (255 << 24) | ((hex & 0xff) << 16) | (hex & 0xff00) | ((hex >> 16) & 0xff);
const QUAY = abgr(PALETTE.pavingDark);
const QUAY_SHADOW = abgr(PALETTE.waterDark);

export class GroundShapes {
  private readonly pixels: Uint8ClampedArray;
  private readonly sheetW: number;
  private readonly areas: Area[] = [];
  private readonly bridge: Uint8Array;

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

    // Rings of one OSM element are one area (outer boundary plus holes, even-odd).
    const byGroup = new Map<string, Area>();
    for (const o of map.layers.find((l) => l.name === 'areashapes')?.objects ?? []) {
      if (!o.polygon || o.polygon.length < 3) continue;
      const group = `${o.type}:${prop<string>(o.properties, 'group') ?? o.id}`;
      let area = byGroup.get(group);
      if (!area) byGroup.set(group, (area = { kind: o.type === 'water' ? WATER : GRASS, edges: [], minY: Infinity, maxY: -Infinity }));
      const pts = o.polygon.map((p) => [o.x + p.x, o.y + p.y]);
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i];
        const [bx, by] = pts[(i + 1) % pts.length];
        area.edges.push(ax, ay, bx, by);
        area.minY = Math.min(area.minY, ay);
        area.maxY = Math.max(area.maxY, ay);
      }
    }
    this.areas = [...byGroup.values()];

    // Bridge decks (tiles over water that you can drive on) keep their own look: they are not shore.
    this.bridge = new Uint8Array(width * height);
    for (const o of map.layers.find((l) => l.name === 'bridges')?.objects ?? []) {
      const c0 = Math.floor(o.x / TILE_SIZE);
      const r0 = Math.floor(o.y / TILE_SIZE);
      const c1 = Math.ceil((o.x + (o.width ?? TILE_SIZE)) / TILE_SIZE);
      const r1 = Math.ceil((o.y + (o.height ?? TILE_SIZE)) / TILE_SIZE);
      for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) if (c >= 0 && r >= 0 && c < width && r < height) this.bridge[r * width + c] = 1;
    }
  }

  /** Grass, water or paving tile → 0, 1, 2; -1 for anything else (roads, buildings, decks, off-map). */
  private kindAt(c: number, r: number): number {
    if (c < 0 || r < 0 || c >= this.width || r >= this.height || this.bridge[r * this.width + c]) return -1;
    const id = this.ground[r * this.width + c] - this.firstgid;
    if (id === T.GRASS || id === T.GRASS_FLOWERS) return GRASS;
    if (id === T.WATER || id === T.WATER_SHORE) return WATER;
    if (id === T.PAVING) return PAVING;
    return -1;
  }

  private texel(id: number, x: number, y: number) {
    const col = id % TILESET_COLUMNS;
    const row = Math.floor(id / TILESET_COLUMNS);
    const i = ((row * TILE_SIZE + (y & 15)) * this.sheetW + col * TILE_SIZE + (x & 15)) * 4;
    const p = this.pixels;
    return (p[i + 3] << 24) | (p[i + 2] << 16) | (p[i + 1] << 8) | p[i];
  }

  /** Marks the pixels of the chunk inside each area, per kind: bit 1 = grass, bit 2 = water. */
  private rasterise(x0: number, y0: number, w: number, h: number): Uint8Array | undefined {
    const mask = new Uint8Array(w * h);
    let any = false;
    for (const a of this.areas) {
      if (a.maxY < y0 || a.minY > y0 + h) continue;
      const edges: number[] = [];
      for (let i = 0; i < a.edges.length; i += 4) {
        const lo = Math.min(a.edges[i + 1], a.edges[i + 3]);
        const hi = Math.max(a.edges[i + 1], a.edges[i + 3]);
        if (hi >= y0 && lo <= y0 + h) edges.push(a.edges[i], a.edges[i + 1], a.edges[i + 2], a.edges[i + 3]);
      }
      if (!edges.length) continue;
      const bit = a.kind === WATER ? 2 : 1;
      for (let y = 0; y < h; y++) {
        const py = y0 + y + 0.5;
        const xs: number[] = [];
        for (let i = 0; i < edges.length; i += 4) {
          const [ax, ay, bx, by] = [edges[i], edges[i + 1], edges[i + 2], edges[i + 3]];
          if (ay > py !== by > py) xs.push(ax + ((py - ay) * (bx - ax)) / (by - ay));
        }
        if (xs.length < 2) continue;
        xs.sort((p, q) => p - q);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const xa = Math.max(0, Math.ceil(xs[k] - 0.5 - x0));
          const xb = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5 - x0));
          for (let x = xa; x <= xb; x++) {
            mask[y * w + x] |= bit;
            any = true;
          }
        }
      }
    }
    return any ? mask : undefined;
  }

  /** What the outlines make of the grass/paving/water boundary tiles inside the chunk (per-pixel kind); undefined when there are none. */
  compute(x0: number, y0: number, w: number, h: number): GroundData | undefined {
    const c0 = x0 / TILE_SIZE;
    const r0 = y0 / TILE_SIZE;
    const cols = w / TILE_SIZE;
    const rows = h / TILE_SIZE;
    const m = 1;
    const ww = cols + 2 * m;
    const kinds = new Int8Array(ww * (rows + 2 * m));
    for (let r = 0; r < rows + 2 * m; r++) for (let c = 0; c < ww; c++) kinds[r * ww + c] = this.kindAt(c0 + c - m, r0 + r - m);
    const tileKind = (c: number, r: number) => kinds[(r + m) * ww + c + m];

    // Candidate tiles: grass, paving or water with at least one other of the three kinds in the 3×3 around them.
    const cand = new Uint8Array(cols * rows); // bit 1 candidate, bit 2 has water around
    let any = false;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (tileKind(c, r) < 0) continue;
        let present = 0;
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if (tileKind(c + dc, r + dr) >= 0) present |= 1 << tileKind(c + dc, r + dr);
        if ((present & (present - 1)) === 0) continue; // a single kind
        cand[r * cols + c] = 1 | (present & (1 << WATER) ? 2 : 0);
        any = true;
      }
    if (!any) return undefined;
    const mask = this.rasterise(x0, y0, w, h);
    if (!mask) return undefined;

    // Final kind per pixel of the candidate tiles.
    const fin = new Int8Array(w * h).fill(-1);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (!cand[r * cols + c]) continue;
        const own = tileKind(c, r);
        let present = 0;
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if (tileKind(c + dc, r + dr) >= 0) present |= 1 << tileKind(c + dc, r + dr);
        for (let y = 0; y < TILE_SIZE; y++)
          for (let x = 0; x < TILE_SIZE; x++) {
            const px = c * TILE_SIZE + x;
            const py = r * TILE_SIZE + y;
            const bits = mask[py * w + px];
            let want = bits & 2 ? WATER : bits & 1 ? GRASS : PAVING;
            if (want !== own) {
              let near = false;
              if (present & (1 << want))
                for (let dr = -1; dr <= 1 && !near; dr++)
                  for (let dc = -1; dc <= 1 && !near; dc++) {
                    if ((!dc && !dr) || tileKind(c + dc, r + dr) !== want) continue;
                    const dx = Math.max((c + dc) * TILE_SIZE - (px + 0.5), px + 0.5 - (c + dc + 1) * TILE_SIZE, 0);
                    const dy = Math.max((r + dr) * TILE_SIZE - (py + 0.5), py + 0.5 - (r + dr + 1) * TILE_SIZE, 0);
                    near = Math.hypot(dx, dy) <= BAND;
                  }
              if (!near) want = own;
            }
            fin[py * w + px] = want;
          }
      }
    return { x0, y0, w, h, cols, rows, m, ww, kinds, cand, fin };
  }

  /** Redraws the boundary tiles of a computed chunk (quay edge and shadow along shores); returns undefined when nothing needs drawing. */
  paint(key: string, d: GroundData): Phaser.GameObjects.Image | undefined {
    const { x0, y0, w, h, cols, rows, m, ww, kinds, cand, fin } = d;
    const tileKind = (c: number, r: number) => kinds[(r + m) * ww + c + m];
    // Kind at a pixel for the quay rule: the final kind inside candidate tiles, else the tile's own kind.
    const kindAtPx = (px: number, py: number) => {
      if (px >= 0 && py >= 0 && px < w && py < h && fin[py * w + px] >= 0) return fin[py * w + px];
      return tileKind(Math.floor(px / TILE_SIZE), Math.floor(py / TILE_SIZE));
    };

    const data = new Uint32Array(w * h);
    let drawn = 0;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const flags = cand[r * cols + c];
        if (!flags) continue;
        const own = tileKind(c, r);
        for (let y = 0; y < TILE_SIZE; y++)
          for (let x = 0; x < TILE_SIZE; x++) {
            const px = c * TILE_SIZE + x;
            const py = r * TILE_SIZE + y;
            const k = fin[py * w + px];
            const wx = x0 + px;
            const wy = y0 + py;
            let colour: number | undefined;
            if (flags & 2) {
              if (k === WATER) {
                // Stone quay edge (2 px) and its shadow (2 px) below open land to the north, as on the shore tile.
                let d = 1;
                let kk = kindAtPx(px, py - d);
                while (kk === WATER && d < 4) kk = kindAtPx(px, py - ++d);
                colour = kk === GRASS || kk === PAVING ? (d <= 2 ? QUAY : QUAY_SHADOW) : this.texel(T.WATER, wx, wy);
                if (colour === QUAY_SHADOW && d > 4) colour = this.texel(T.WATER, wx, wy);
              } else colour = this.texel(KIND_TILE[k], wx, wy);
            } else if (k !== own) colour = this.texel(KIND_TILE[k], wx, wy);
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
    return this.scene.add.image(x0, y0, key).setOrigin(0).setDepth(0.26);
  }
}
