import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Img } from '../lib/png';
import { RULES, type Finding } from './checks';
import { blobs, frameBox, label, type Render } from './raster';

const PAPER = 0xf4f1e8;
const TEXT = 0x2b2a3a;
const MARK = 0xff2bd6;

interface Cell {
  x: number;
  y: number;
  title: string;
}

/** Numbered crops of the map on one picture, each centred on its spot. With two renders every cell shows before and after. */
function sheet(renders: Render[], cells: Cell[], first: number, crop: number, zoom: number, cols: number): Buffer {
  const s = crop * zoom;
  const cw = (s + 4) * renders.length + 8;
  const ch = s + 20;
  const img = new Img(cols * cw + 4, Math.ceil(cells.length / cols) * ch + 4);
  img.rect(0, 0, img.width, img.height, PAPER);
  cells.forEach((c, i) => {
    const [tx, ty] = [(i % cols) * cw + 4, Math.floor(i / cols) * ch + 4];
    label(img, tx, ty, `${first + i}  ${c.title}`.slice(0, Math.floor(cw / 8)), TEXT);
    renders.forEach((r, k) => {
      const x = tx + k * (s + 4);
      r.blit(img, x, ty + 14, Math.round(c.x - crop / 2), Math.round(c.y - crop / 2), crop, crop, zoom);
      if (renders.length === 1) frameBox(img, x + s / 2 - 24, ty + 14 + s / 2 - 24, 48, 48, MARK);
    });
  });
  return img.toPNG();
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>${esc(title)}</title><style>body{font:15px/1.5 system-ui;margin:24px auto;max-width:1560px;padding:0 16px;background:#f4f1e8;color:#2b2a3a}img{max-width:100%;image-rendering:pixelated;display:block}table{border-collapse:collapse;margin:8px 0 24px}td{padding:2px 12px 2px 0;vertical-align:top;font-variant-numeric:tabular-nums}summary{cursor:pointer}</style><h1>${esc(title)}</h1>${body}</html>`;

/** Writes `report/`: per rule the worst spots as numbered pictures, and the full list. */
export function writeReport(r: Render, findings: Finding[], fresh: Set<Finding>, perRule = 48): string {
  const dir = join(r.dir, 'report');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const parts: string[] = [];
  for (const [rule, title] of Object.entries(RULES)) {
    const list = findings.filter((f) => f.rule === rule);
    if (!list.length) continue;
    const isNew = list.filter((f) => fresh.has(f)).length;
    parts.push(`<h2>${esc(title)}: ${list.length}${isNew ? ` (${isNew} new)` : ''}</h2>`);
    const shown = [...list].sort((a, b) => Number(fresh.has(b)) - Number(fresh.has(a))).slice(0, perRule);
    for (let i = 0; i < shown.length; i += 24) {
      const file = `${rule}-${i / 24 + 1}.png`;
      writeFileSync(join(dir, file), sheet([r], shown.slice(i, i + 24).map((f) => ({ x: f.x, y: f.y, title: `${f.x},${f.y}${fresh.has(f) ? ' new' : ''}` })), i + 1, 128, 2, 6));
      parts.push(`<img src="${file}" alt="${esc(title)}, pictures ${i + 1} and on">`);
    }
    parts.push(`<details><summary>All ${list.length}</summary><table>${list.map((f) => `<tr><td>${f.x},${f.y}<td>${esc(f.what)}${fresh.has(f) ? '<td>new' : ''}`).join('')}</table></details>`);
  }
  writeFileSync(join(dir, 'index.html'), page(`Map audit of ${r.meta.commit}`, parts.join('\n') || '<p>No faults found.</p>'));
  return join(dir, 'index.html');
}

export interface Change {
  x: number;
  y: number;
  w: number;
  h: number;
  pixels: number;
}

/** Where two renders differ, as boxes; changes closer than about 48 px are one. */
export function changes(a: Render, b: Render): Change[] {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`the maps differ in size (${a.width}x${a.height} and ${b.width}x${b.height}), so positions cannot be compared`);
  const CELL = 16;
  const [cw, chh] = [Math.ceil(a.width / CELL), Math.ceil(a.height / CELL)];
  const count = new Uint32Array(cw * chh);
  const { size } = a.meta;
  const both = new Set(b.meta.frames.map(String));
  for (const [c, r] of a.meta.frames) {
    if (!both.has(String([c, r]))) continue;
    const [fa, fb] = [a.frame(c, r)!, b.frame(c, r)!];
    if (Buffer.compare(fa, fb) === 0) continue;
    const [pa, pb] = [new Uint32Array(fa.buffer, fa.byteOffset, size * size), new Uint32Array(fb.buffer, fb.byteOffset, size * size)];
    for (let i = 0; i < pa.length; i++) {
      if (pa[i] === pb[i]) continue;
      const [x, y] = [c * size + (i % size), r * size + Math.floor(i / size)];
      if (x < a.width && y < a.height) count[Math.floor(y / CELL) * cw + Math.floor(x / CELL)]++;
    }
  }
  const near = new Uint8Array(cw * chh);
  for (let i = 0; i < count.length; i++)
    if (count[i]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const [x, y] = [(i % cw) + dx, Math.floor(i / cw) + dy];
      if (x >= 0 && y >= 0 && x < cw && y < chh) near[y * cw + x] = 1;
    }
  return blobs(near, cw, chh)
    .map((g) => {
      const hit = g.pixels.filter((i) => count[i]);
      const xs = hit.map((i) => i % cw);
      const ys = hit.map((i) => Math.floor(i / cw));
      const [x0, y0, x1, y1] = [xs.reduce((p, v) => Math.min(p, v)), ys.reduce((p, v) => Math.min(p, v)), xs.reduce((p, v) => Math.max(p, v)) + 1, ys.reduce((p, v) => Math.max(p, v)) + 1];
      return { x: ((x0 + x1) / 2) * CELL, y: ((y0 + y1) / 2) * CELL, w: (x1 - x0) * CELL, h: (y1 - y0) * CELL, pixels: hit.reduce((p, i) => p + count[i], 0) };
    })
    .sort((p, q) => q.pixels - p.pixels);
}

/** Writes the comparison: every changed place, before on the left and after on the right. Big changes are cut into several pictures. */
export function writeDiff(dir: string, a: Render, b: Render, list: Change[], added: Finding[], gone: Finding[]): string {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const CROP = 192;
  const cells: Cell[] = list.flatMap((c) => {
    const [nx, ny] = [Math.max(1, Math.ceil(c.w / CROP)), Math.max(1, Math.ceil(c.h / CROP))];
    return Array.from({ length: nx * ny }, (_, i) => ({ x: c.x - c.w / 2 + ((i % nx) + 0.5) * (c.w / nx), y: c.y - c.h / 2 + (Math.floor(i / nx) + 0.5) * (c.h / ny), title: '' })).map((p) => ({ ...p, title: `${Math.round(p.x)},${Math.round(p.y)}` }));
  });
  const parts = [`<p>${list.length} places changed, ${added.length} faults added, ${gone.length} faults gone. Before is on the left, after on the right.</p>`];
  for (const [name, fs] of [['Faults added', added], ['Faults gone', gone]] as const)
    if (fs.length) parts.push(`<h2>${name}</h2><table>${fs.map((f) => `<tr><td>${f.x},${f.y}<td>${esc(RULES[f.rule])}<td>${esc(f.what)}`).join('')}</table>`);
  for (let i = 0; i < cells.length; i += 12) {
    const file = `changes-${i / 12 + 1}.png`;
    writeFileSync(join(dir, file), sheet([a, b], cells.slice(i, i + 12), i + 1, CROP, 2, 2));
    parts.push(`<img src="${file}" alt="Changes ${i + 1} and on, before and after">`);
  }
  writeFileSync(join(dir, 'index.html'), page(`Map changes: ${a.meta.commit} to ${b.meta.commit}`, parts.join('\n')));
  return join(dir, 'index.html');
}
