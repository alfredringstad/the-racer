import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { bakeKey, bakedKey } from './scripts/world/inputs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const EDITS_FILE = resolve(ROOT, 'data/edits/log.jsonl');
const FLAGS_DIR = resolve(ROOT, 'data/flags');
const FLAGS_FILE = resolve(FLAGS_DIR, 'flags.jsonl');

/**
 * Dev-server API for the map editor (editor.html):
 *   GET  /__editor/edits    the edit log (JSONL)
 *   POST /__editor/edits    append edits (JSON array) to data/edits/log.jsonl
 *   POST /__editor/rebuild  run scripts/fetch-map.ts so the map includes all edits
 *   GET  /__editor/osm      the raw OSM elements behind the map (data/osm-cache.json + osm-extras.json)
 *   GET  /__editor/flags    the in-game flags (JSONL)
 *   POST /__editor/flag     save a flag ({flag, png: data URL}) to data/flags/flags.jsonl + <id>.png
 * Only exists in `npm run dev`; the built game has no editor.
 */
function mapEditorApi(): Plugin {
  const body = (req: import('node:http').IncomingMessage) =>
    new Promise<string>((ok, fail) => {
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => ok(data));
      req.on('error', fail);
    });
  return {
    name: 'map-editor-api',
    configureServer(server) {
      server.middlewares.use('/__editor/edits', async (req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.method === 'GET') {
          res.setHeader('content-type', 'text/plain');
          return res.end(existsSync(EDITS_FILE) ? readFileSync(EDITS_FILE, 'utf8') : '');
        }
        if (req.method !== 'POST') return void ((res.statusCode = 405), res.end('{}'));
        try {
          const edits = JSON.parse(await body(req)) as { id?: string; op?: string; layer?: string }[];
          if (!Array.isArray(edits) || edits.some((e) => !e.id || !e.op || !e.layer)) throw new Error('expected an array of edits');
          mkdirSync(dirname(EDITS_FILE), { recursive: true });
          appendFileSync(EDITS_FILE, edits.map((e) => JSON.stringify(e) + '\n').join(''));
          res.end(JSON.stringify({ saved: edits.length }));
        } catch (e) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: (e as Error).message }));
        }
      });
      // The raw OSM elements the map was built from (main cache + extras), for the editor's OSM overlay.
      server.middlewares.use('/__editor/osm', (_req, res) => {
        res.setHeader('content-type', 'application/json');
        const read = (file: string) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined);
        const main = read(resolve(ROOT, 'data/osm-cache.json'));
        const extras = read(resolve(ROOT, 'data/osm-extras.json'));
        res.end(JSON.stringify({ elements: main?.features?.elements ?? [], extras: extras?.response?.elements ?? [] }));
      });
      server.middlewares.use('/__editor/flags', (_req, res) => {
        res.setHeader('content-type', 'text/plain');
        res.end(existsSync(FLAGS_FILE) ? readFileSync(FLAGS_FILE, 'utf8') : '');
      });
      server.middlewares.use('/__editor/flag', async (req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.method !== 'POST') return void ((res.statusCode = 405), res.end('{}'));
        try {
          const { flag, png } = JSON.parse(await body(req)) as { flag: { id?: string }; png?: string };
          if (!flag?.id || !/^[\w-]+$/.test(flag.id)) throw new Error('flag needs a plain id');
          mkdirSync(FLAGS_DIR, { recursive: true });
          const n = (existsSync(FLAGS_FILE) ? readFileSync(FLAGS_FILE, 'utf8').split('\n').filter(Boolean).length : 0) + 1;
          const shot = png?.startsWith('data:image/png;base64,') ? `${flag.id}.png` : undefined;
          if (shot) writeFileSync(resolve(FLAGS_DIR, shot), Buffer.from(png!.split(',')[1], 'base64'));
          appendFileSync(FLAGS_FILE, JSON.stringify({ n, ...flag, ...(shot ? { screenshot: shot } : {}) }) + '\n');
          res.end(JSON.stringify({ n }));
        } catch (e) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: (e as Error).message }));
        }
      });
      server.middlewares.use('/__editor/rebuild', (req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.method !== 'POST') return void ((res.statusCode = 405), res.end('{}'));
        execFile('npx', ['tsx', 'scripts/fetch-map.ts'], { cwd: ROOT, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
          if (!err) bakeIfStale?.('the map was rebuilt');
          res.statusCode = err ? 500 : 200;
          res.end(JSON.stringify({ ok: !err, output: `${stdout}${stderr}` }));
        });
      });
    },
  };
}

/** Set by bakedWorld() in the dev server: starts a background bake if public/world is stale. */
let bakeIfStale: ((why: string) => void) | undefined;

/**
 * Keeps the baked ground (public/world, made by `npm run bake`) in step with the map and the renderer (docs/rendering-redesign.md):
 * - dev: a stale or missing bake's meta.json answers 404, so the game draws the ground live (src/world/BakedGround.ts), and a
 *   bake starts in the background (at startup, when a game boots on a stale bake, after an editor rebuild). When it is done the
 *   next page load is baked. RACER_BAKE=off never starts one (the verify/audit server sets it).
 * - build: `npm run build` bakes first if needed; a stale bake fails the build. RACER_BAKE=off builds a live-only game instead.
 * Stale = its meta.json `key` is not bakeKey() (scripts/world/inputs.ts) any more.
 */
function bakedWorld(): Plugin {
  const auto = process.env.RACER_BAKE !== 'off';
  const fresh = () => bakedKey(ROOT) === bakeKey(ROOT);
  let building = false; // buildStart and closeBundle run in the dev server too
  let outDir = '';
  return {
    name: 'baked-world',
    configResolved(config) {
      building = config.command === 'build';
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      const log = server.config.logger;
      let child: ChildProcess | undefined;
      let failed: string | undefined; // the key a bake failed for; not retried until the inputs change
      bakeIfStale = (why) => {
        if (!auto || child || fresh()) return;
        const key = bakeKey(ROOT);
        if (failed === key) return;
        log.info(`[bake] ${why}; baking the ground in the background (about 2 min), the game draws it live meanwhile`, { timestamp: true });
        const started = Date.now();
        child = spawn('npm', ['run', '--silent', 'bake'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
        const out: string[] = [];
        child.stdout?.on('data', (d) => out.push(String(d)));
        child.stderr?.on('data', (d) => out.push(String(d)));
        child.on('exit', (code) => {
          child = undefined;
          const secs = Math.round((Date.now() - started) / 1000);
          if (code === 0 && fresh()) log.info(`[bake] done in ${secs} s: reload the page to play on it`, { timestamp: true });
          else if (code === 0) log.info(`[bake] done in ${secs} s, but the inputs have changed since; it bakes again on the next page load`, { timestamp: true });
          else {
            failed = key;
            log.warn(`[bake] failed after ${secs} s (exit ${code}); the game stays live until the map or renderer changes again\n${out.join('').slice(-1500)}`, { timestamp: true });
          }
        });
      };
      server.httpServer?.once('listening', () => bakeIfStale?.(existsSync(resolve(ROOT, 'public/world/meta.json')) ? 'the bake is stale' : 'there is no bake'));
      server.httpServer?.once('close', () => child?.kill('SIGTERM'));
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? '').split('?')[0] !== '/world/meta.json' || fresh()) return next();
        bakeIfStale?.('a game asked for the stale bake');
        res.statusCode = 404;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ stale: true, baking: !!child }));
      });
    },
    buildStart() {
      if (building && auto && !fresh()) this.error('public/world is missing or stale: run `npm run bake` (or build with RACER_BAKE=off for a game that draws the ground live)');
    },
    closeBundle() {
      if (building && !auto) rmSync(resolve(outDir, 'world'), { recursive: true, force: true });
    },
  };
}

export default defineConfig({
  base: './',
  server: {
    port: Number(process.env.PORT) || 5173,
    // The editor rebuilds the map; don't let the regenerated map JSON trigger reloads of open pages.
    // The bake (public/world) is replaced while the server runs; open pages pick it up on their next load, not mid-drive.
    watch: { ignored: ['**/public/assets/maps/**', '**/data/**', '**/public/world/**', '**/public/world.part/**'] },
  },
  plugins: [mapEditorApi(), bakedWorld()],
  build: {
    // Phaser alone is ~1.6 MB minified; one chunk is fine for this game.
    chunkSizeWarningLimit: 2000,
    // Only the game is built; the editor (editor.html) needs the dev server's API and stays dev-only.
  },
});
