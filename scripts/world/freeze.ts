// Bakes the ground as the live renderer draws it today (docs/rendering-redesign.md, migration step 2): one PNG per 512 px chunk of
// everything flat, and the surface of every pixel as a SurfaceGrid. Writes public/world/ (not in git), stamped with bakeKey(): the game
// uses it whenever it is fresh (see vite.config.ts, which also runs this in the background when it isn't).
// Usage: npm run bake            bake again
//        npm run bake -- --if-stale   only if public/world is missing or stale (the build runs this)
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { ROOT, git, withGame } from '../audit/render';
import { SURFACES } from '../../src/game/surfaces';
import type { Surface } from '../../src/game/tiles';
import { chunkFile, type BakeMeta } from '../../src/world/BakedGround';
import { SurfaceGrid } from '../../src/world/SurfaceGrid';
import { bakeKey, bakedKey } from './inputs';

const CHUNK = 512;
const OUT = join(ROOT, 'public/world');
const PART = `${OUT}.part`;

const key = bakeKey(ROOT);
if (process.argv.includes('--if-stale') && bakedKey(ROOT) === key) {
  console.log(`public/world is fresh (${key})`);
  process.exit(0);
}

const names = Object.keys(SURFACES) as Surface[];
const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: ROOT, encoding: 'utf8' }).trim() !== '';
const t0 = Date.now();

rmSync(PART, { recursive: true, force: true });
mkdirSync(join(PART, 'chunks'), { recursive: true });

const meta = await withGame(ROOT, async (evaluate) => {
  await evaluate(readFileSync(join(ROOT, 'scripts/world/freeze-page.js'), 'utf8'));
  const { width, height, baked } = await evaluate<{ width: number; height: number; baked: boolean }>(`window.__freeze.setup(${JSON.stringify(names)})`);
  if (baked) throw new Error('the page runs on a bake; the freeze must draw live');
  const cols = Math.ceil(width / CHUNK);
  const rows = Math.ceil(height / CHUNK);
  const codes = new Uint8Array(width * height);
  for (let cy = 0; cy < rows; cy++)
    for (let cx = 0; cx < cols; cx++) {
      const f = await evaluate<{ png: string; surface: string }>(`window.__freeze.frame(${cx}, ${cy})`);
      writeFileSync(join(PART, chunkFile(cx, cy)), Buffer.from(f.png, 'base64'));
      const px = gunzipSync(Buffer.from(f.surface, 'base64'));
      const w = Math.min(CHUNK, width - cx * CHUNK);
      for (let y = 0; y < CHUNK && cy * CHUNK + y < height; y++) codes.set(px.subarray(y * CHUNK, y * CHUNK + w), (cy * CHUNK + y) * width + cx * CHUNK);
      if (process.stderr.isTTY) process.stderr.write(`\r  chunk ${cy * cols + cx + 1} of ${cols * rows}`);
    }
  if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');
  const grid = SurfaceGrid.encode(codes, width, height);
  const gz = gzipSync(grid, { level: 9 });
  writeFileSync(join(PART, 'surface.grid'), gz);
  const blocks = new DataView(grid.buffer).getUint32(8, true);
  console.log(`surface grid: ${(grid.byteLength / 1e6).toFixed(1)} MB in memory (${blocks} mixed cells), ${(gz.byteLength / 1e6).toFixed(2)} MB gzipped`);
  const m: BakeMeta = {
    version: 2,
    kind: 'freeze',
    width,
    height,
    chunkPx: CHUNK,
    cols,
    rows,
    surfaces: names,
    commit: `${git('rev-parse', '--short', 'HEAD')}${dirty ? '+' : ''}`,
    key,
  };
  return m;
}, '?world=live');

// The page read the files while it drew; if any changed meanwhile, the pictures may mix two versions, so this bake can't carry `key`.
if (bakeKey(ROOT) !== key) {
  rmSync(PART, { recursive: true, force: true });
  console.error('the map or renderer changed while baking; the bake was thrown away (run it again)');
  process.exit(1);
}

writeFileSync(join(PART, 'meta.json'), JSON.stringify(meta, null, 1));
rmSync(OUT, { recursive: true, force: true });
renameSync(PART, OUT);
const bytes = execFileSync('du', ['-sk', OUT], { encoding: 'utf8' }).split('\t')[0];
console.log(`baked ${meta.cols * meta.rows} chunks of ${meta.commit} (key ${key}) to public/world (${(Number(bytes) / 1024).toFixed(1)} MB) in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
