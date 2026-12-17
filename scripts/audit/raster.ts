import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, inflateSync } from 'node:zlib';
import { GLYPHS, fontSafe } from '../../src/game/font';
import { T, buildingTile } from '../../src/game/tiles';
import { Img } from '../lib/png';
import type { RenderMeta } from './render';

/** What is drawn at a pixel, as a player would name it. */
export const K = { none: 0, building: 1, water: 2, road: 3, lane: 4, foot: 5, gravel: 6, steps: 7, paving: 8, grass: 9, tree: 10, cobble: 11 } as const;
export const KIND_NAMES = Object.keys(K) as (keyof typeof K)[];

interface MapObject {
  name: string;
  type: string;
  x: number;
  y: number;
  polyline?: { x: number; y: number }[];
  polygon?: { x: number; y: number }[];
  properties?: { name: string; value: unknown }[];
}
export interface MapJson {
  width: number;
  height: number;
  layers: { name: string; data?: number[]; objects?: MapObject[] }[];
}
export const prop = <T>(o: MapObject, name: string) => o.properties?.find((p) => p.name === name)?.value as T | undefined;

/** A finished render (see render.ts), opened for the checks, the comparison and the picture sheets. */
export class Render {
  readonly meta: RenderMeta;
  readonly map: MapJson;
  readonly width: number;
  readonly height: number;
  /** K per pixel. */
  readonly kinds: Uint8Array;
  /** 1 where the game says road but no road is drawn (empty for old commits without SurfaceField). */
  readonly ghost: Uint8Array;
  private readonly frames = new Map<string, Uint8Array | undefined>();

  constructor(readonly dir: string) {
    this.meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as RenderMeta;
    this.map = JSON.parse(readFileSync(join(dir, 'map.json'), 'utf8')) as MapJson;
    ({ width: this.width, height: this.height } = this.meta);
    const raw = gunzipSync(readFileSync(join(dir, 'pixels.gz')), { maxOutputLength: 2 ** 31 });
    const n = this.width * this.height;
    const s = (name: string) => this.meta.surfaces.indexOf(name);
    const bySurface = new Uint8Array(16);
    for (const [name, kind] of [['building', K.building], ['water', K.water], ['asphalt', K.road], ['cobble', K.cobble], ['paving', K.paving], ['grass', K.grass], ['gravel', K.gravel], ['tree', K.tree]] as const) bySurface[s(name)] = kind;
    // Cover levels of SurfaceField: 2 footway, 4 lane, 7 steps or boardwalk; the others show in the surface.
    const byLevel: Record<number, number> = { 2: K.foot, 4: K.lane, 7: K.steps };
    this.kinds = new Uint8Array(n);
    this.ghost = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const level = raw[n + i] & 7;
      const k = byLevel[level] ?? bySurface[raw[i]];
      // Every road is a vector shape with its own cover level, so a road without one is not drawn. Platforms are the exception: they are drawn as platforms.
      if ((k === K.road || k === K.cobble) && !level && this.meta.fields) {
        const tile = this.tileAt(i % this.width, Math.floor(i / this.width));
        if (tile < T.PLATFORM || tile >= T.PLATFORM + 16) this.ghost[i] = 1;
        this.kinds[i] = buildingTile(tile) ? K.building : K.paving;
      } else this.kinds[i] = k;
    }
  }

  objects(layer: string): MapObject[] {
    return this.map.layers.find((l) => l.name === layer)?.objects ?? [];
  }

  private ground?: number[];

  /** Tile id (not gid) of the ground tile at a pixel, -1 off the map. */
  tileAt(x: number, y: number): number {
    const c = Math.floor(x / 16);
    const r = Math.floor(y / 16);
    const g = (this.ground ??= this.map.layers.find((l) => l.name === 'ground')?.data);
    return g && c >= 0 && r >= 0 && c < this.map.width && r < this.map.height ? g[r * this.map.width + c] - 1 : -1;
  }

  kindAt(x: number, y: number): number {
    const [px, py] = [Math.floor(x), Math.floor(y)];
    return px < 0 || py < 0 || px >= this.width || py >= this.height ? K.none : this.kinds[py * this.width + px];
  }

  /** The picture of a 1024 px square as RGBA, if it was rendered. */
  frame(c: number, r: number): Uint8Array | undefined {
    const key = `${c}-${r}`;
    if (!this.frames.has(key)) {
      const file = join(this.dir, `${key}.png`);
      if (this.frames.size > 24) this.frames.delete(this.frames.keys().next().value!);
      this.frames.set(key, existsSync(file) ? decodePng(readFileSync(file)) : undefined);
    }
    return this.frames.get(key);
  }

  /** Copies a piece of the picture into `to` at (tx, ty), enlarged `zoom` times. */
  blit(to: Img, tx: number, ty: number, x0: number, y0: number, w: number, h: number, zoom: number) {
    const { size } = this.meta;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const [mx, my] = [x0 + x, y0 + y];
        if (mx < 0 || my < 0 || mx >= this.width || my >= this.height) continue;
        const f = this.frame(Math.floor(mx / size), Math.floor(my / size));
        if (!f) continue;
        const i = ((my % size) * size + (mx % size)) * 4;
        to.rect(tx + x * zoom, ty + y * zoom, zoom, zoom, (f[i] << 16) | (f[i + 1] << 8) | f[i + 2]);
      }
  }
}

/** Decodes the 8-bit RGB(A), non-interlaced PNGs that Chrome's canvas writes. */
export function decodePng(buf: Buffer): Uint8Array {
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  const bpp = buf[25] === 6 ? 4 : 3;
  if (buf[24] !== 8 || (buf[25] !== 6 && buf[25] !== 2) || buf[28] !== 0) throw new Error('unsupported PNG');
  const parts: Buffer[] = [];
  for (let p = 8; p < buf.length; ) {
    const len = buf.readUInt32BE(p);
    if (buf.toString('ascii', p + 4, p + 8) === 'IDAT') parts.push(buf.subarray(p + 8, p + 8 + len));
    p += len + 12;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = w * bpp;
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const at = y * (stride + 1) + 1;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[y * stride + i - bpp] : 0;
      const b = y ? px[(y - 1) * stride + i] : 0;
      const c = i >= bpp && y ? px[(y - 1) * stride + i - bpp] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[y * stride + i] = raw[at + i] + add;
    }
  }
  if (bpp === 4) return px;
  const rgba = new Uint8Array(w * h * 4).fill(255);
  for (let i = 0; i < w * h; i++) rgba.set(px.subarray(i * 3, i * 3 + 3), i * 4);
  return rgba;
}

/** Writes text in the game's 3x5 font, `zoom` times enlarged. */
export function label(img: Img, x: number, y: number, text: string, rgb: number, zoom = 2) {
  [...fontSafe(text)].forEach((ch, i) =>
    (GLYPHS[ch] ?? []).slice(-5).forEach((row, gy) => [...row].forEach((c, gx) => c === '#' && img.rect(x + (i * 4 + gx) * zoom, y + gy * zoom, zoom, zoom, rgb))),
  );
}

/** A hollow box, to point at something without covering it. */
export function frameBox(img: Img, x: number, y: number, w: number, h: number, rgb: number, t = 2) {
  img.rect(x, y, w, t, rgb);
  img.rect(x, y + h - t, w, t, rgb);
  img.rect(x, y, t, h, rgb);
  img.rect(x + w - t, y, t, h, rgb);
}

// --- masks (1 = in), w × h

/** 3 × the distance (3-4 chamfer) from every pixel to the nearest one that is set. */
export function distance(mask: Uint8Array, w: number, h: number): Uint16Array {
  const d = new Uint16Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? 0 : 60000;
  const pass = (from: number, to: number, step: number) => {
    for (let y = from; y !== to; y += step)
      for (let x = step > 0 ? 0 : w - 1; x >= 0 && x < w; x += step) {
        const i = y * w + x;
        let v = d[i];
        if (x - step >= 0 && x - step < w) v = Math.min(v, d[i - step] + 3);
        const up = y - step;
        if (up >= 0 && up < h) {
          v = Math.min(v, d[up * w + x] + 3);
          if (x > 0) v = Math.min(v, d[up * w + x - 1] + 4);
          if (x < w - 1) v = Math.min(v, d[up * w + x + 1] + 4);
        }
        d[i] = v;
      }
  };
  pass(0, h, 1);
  pass(h - 1, -1, -1);
  return d;
}

/** The parts of a mask that a disc of radius `r` cannot reach: spikes, slivers, whiskers. */
export function thinParts(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const inner = distance(mask.map((v) => 1 - v), w, h).map((d) => (d > r * 3 ? 1 : 0));
  const reach = distance(Uint8Array.from(inner), w, h);
  return mask.map((v, i) => (v && reach[i] > r * 3 + 1 ? 1 : 0));
}

export interface Blob {
  area: number;
  x: number;
  y: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Index of one of its pixels. */
  at: number;
  touchesEdge: boolean;
  pixels: number[];
}

/** 4-connected groups of equal, non-zero value. */
export function blobs(v: Uint8Array, w: number, h: number): Blob[] {
  const seen = new Uint8Array(v.length);
  const out: Blob[] = [];
  for (let s = 0; s < v.length; s++) {
    if (!v[s] || seen[s]) continue;
    const pixels = [s];
    seen[s] = 1;
    let [sx, sy, x0, y0, x1, y1] = [0, 0, w, h, 0, 0];
    for (let k = 0; k < pixels.length; k++) {
      const i = pixels[k];
      const x = i % w;
      const y = (i - x) / w;
      sx += x;
      sy += y;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && !seen[i - 1] && v[i - 1] === v[s]) (seen[i - 1] = 1), pixels.push(i - 1);
      if (x < w - 1 && !seen[i + 1] && v[i + 1] === v[s]) (seen[i + 1] = 1), pixels.push(i + 1);
      if (y > 0 && !seen[i - w] && v[i - w] === v[s]) (seen[i - w] = 1), pixels.push(i - w);
      if (y < h - 1 && !seen[i + w] && v[i + w] === v[s]) (seen[i + w] = 1), pixels.push(i + w);
    }
    out.push({ area: pixels.length, x: sx / pixels.length, y: sy / pixels.length, x0, y0, x1, y1, at: s, touchesEdge: !x0 || !y0 || x1 === w - 1 || y1 === h - 1, pixels });
  }
  return out;
}
