// What the bake (public/world) is made from, as one fingerprint: the game's assets, the source files the ground picture is drawn
// by (everything TrackMap and the chunk layers import, followed through every import), the freeze page and Phaser's version.
// A bake whose meta.json `key` differs from bakeKey() is stale: the dev server then hides it and bakes again (vite.config.ts), and
// a build refuses it. Used by vite.config.ts and scripts/world/freeze.ts, so keep it free of anything but Node built-ins.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** Where the source walk starts. A module that draws into the baked picture must be reachable from one of these. */
const ENTRIES = ['src/game/TrackMap.ts', 'src/world/chunkLayers.ts', 'scripts/world/freeze-page.js'];
/** Hashed, but their imports are not followed: main.ts holds the renderer settings (pixelArt, size) but imports every scene. */
const LEAVES = ['src/main.ts'];
/** Folders hashed whole. */
const ASSET_DIRS = ['public/assets'];
/** Bump to force every bake to be redone (e.g. after changing the bake's own format). */
const FORMAT = 2;

const memo = new Map<string, { mtime: number; size: number; hash: string; imports: string[] }>();

function read(file: string) {
  const st = statSync(file);
  const old = memo.get(file);
  if (old && old.mtime === st.mtimeMs && old.size === st.size) return old;
  const text = readFileSync(file);
  const imports: string[] = [];
  if (/\.(ts|js|mjs)$/.test(file))
    for (const m of text.toString('utf8').matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const base = resolve(dirname(file), m[1]);
      const hit = [base, `${base}.ts`, `${base}.js`, join(base, 'index.ts')].find((f) => existsSync(f) && statSync(f).isFile());
      if (hit) imports.push(hit);
    }
  const entry = { mtime: st.mtimeMs, size: st.size, hash: createHash('sha256').update(text).digest('hex'), imports };
  memo.set(file, entry);
  return entry;
}

function walk(dir: string, out: string[]) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (!name.startsWith('.')) out.push(p);
  }
}

/** Every file the bake depends on, relative to `root`, sorted. */
export function bakeInputs(root: string): string[] {
  const seen = new Set<string>();
  const queue = ENTRIES.map((f) => resolve(root, f));
  while (queue.length) {
    const f = queue.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    queue.push(...read(f).imports);
  }
  for (const f of LEAVES) seen.add(resolve(root, f));
  for (const d of ASSET_DIRS) {
    const files: string[] = [];
    walk(resolve(root, d), files);
    for (const f of files) seen.add(f);
  }
  return [...seen].map((f) => relative(root, f)).sort();
}

/** The fingerprint of everything in bakeInputs(), plus Phaser's version and FORMAT. Cheap to call again: unchanged files aren't re-read. */
export function bakeKey(root: string): string {
  const h = createHash('sha256').update(`format ${FORMAT}\n`);
  const phaser = resolve(root, 'node_modules/phaser/package.json');
  h.update(`phaser ${existsSync(phaser) ? JSON.parse(readFileSync(phaser, 'utf8')).version : '?'}\n`);
  for (const f of bakeInputs(root)) h.update(`${f} ${read(resolve(root, f)).hash}\n`);
  return h.digest('hex').slice(0, 16);
}

/** The key of the bake in public/world, or undefined if there is none (or it predates keys). */
export function bakedKey(root: string): string | undefined {
  try {
    return JSON.parse(readFileSync(resolve(root, 'public/world/meta.json'), 'utf8')).key;
  } catch {
    return undefined;
  }
}
