// Checks that the game on the baked world (?world=baked) looks and drives exactly like the live renderer: renders every audit
// square with the bake and compares picture and surface, pixel for pixel, with a live audit render (default .audit/work, made by
// `npm run audit-map`). Exit 1 on any difference.
// Usage: npm run check-freeze [-- <live render dir>]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { decodePng } from '../audit/raster';
import { OUT, ROOT, withGame, type RenderMeta } from '../audit/render';

const liveDir = process.argv[2] ?? join(OUT, 'work');
if (!existsSync(join(liveDir, 'meta.json'))) throw new Error(`no live render in ${liveDir}: run npm run audit-map first`);
if (!existsSync(join(ROOT, 'public/world/meta.json'))) throw new Error('no bake: run npm run bake:freeze first');
const live = JSON.parse(readFileSync(join(liveDir, 'meta.json'), 'utf8')) as RenderMeta;
const liveSurface = gunzipSync(readFileSync(join(liveDir, 'pixels.gz'))).subarray(0, live.width * live.height);

let picture = 0;
let surface = 0;
const bad: string[] = [];
await withGame(
  ROOT,
  async (evaluate) => {
    await evaluate(readFileSync(join(ROOT, 'scripts/audit/page.js'), 'utf8'));
    const meta = await evaluate<RenderMeta>('window.__audit.setup()');
    if (meta.fields) throw new Error('the page draws live chunks; expected the bake');
    if (meta.width !== live.width || meta.height !== live.height || meta.size !== live.size) throw new Error('the live render is of another map');
    const { size, width, height } = meta;
    for (const [c, r] of live.frames) {
      const [x0, y0] = [c * size, r * size];
      const f = await evaluate<{ png: string; pixels: string }>(`window.__audit.frame(${x0}, ${y0})`);
      const a = decodePng(readFileSync(join(liveDir, `${c}-${r}.png`)));
      const b = decodePng(Buffer.from(f.png, 'base64'));
      let p = 0;
      let box = [Infinity, Infinity, -1, -1];
      for (let i = 0; i < a.length; i += 4)
        if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
          p++;
          const x = (i / 4) % size;
          const y = Math.floor(i / 4 / size);
          box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
        }
      const px = gunzipSync(Buffer.from(f.pixels, 'base64'));
      let s = 0;
      for (let y = 0; y < size && y0 + y < height; y++)
        for (let x = 0; x < size && x0 + x < width; x++) if (px[y * size + x] !== liveSurface[(y0 + y) * width + x0 + x]) s++;
      picture += p;
      surface += s;
      if (p || s) bad.push(`  square ${c}-${r} (x ${x0}, y ${y0}): ${p} picture px${p ? ` in [${box.map((v, k) => v + (k % 2 ? y0 : x0)).join(', ')}]` : ''}, ${s} surface px`);
      if (process.stderr.isTTY) process.stderr.write(`\r  square ${c}-${r}`);
    }
    if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');
  },
  '?world=baked',
);
console.log(bad.join('\n'));
console.log(`${live.frames.length} squares: ${picture} picture px and ${surface} surface px differ from the live render`);
process.exit(picture || surface ? 1 : 0);
