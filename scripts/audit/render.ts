import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const OUT = join(ROOT, '.audit');
const SERVER = join(ROOT, '.claude/skills/verify-racer/scripts/server.mjs'); // the write-guarded dev server of the verify-racer skill
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MAP = 'public/assets/maps/norrkoping.json';

export interface RenderMeta {
  width: number;
  height: number;
  size: number;
  surfaces: string[];
  /** False for versions of the game from before SurfaceField: the level raster is empty then. */
  fields: boolean;
  commit: string;
  /** Frames that were rendered, as [column, row]. */
  frames: [number, number][];
  /** Chunk build timings during the render (versions with ChunkStats only). */
  chunkStats?: { chunks: number; maxChunkMs: number; stages: { stage: string; n: number; meanMs: number; maxMs: number; totalMs: number }[] };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const git = (...a: string[]) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 }).trim();

async function eventually<T>(seconds: number, what: string, probe: () => Promise<T | undefined | false>): Promise<T> {
  const end = Date.now() + seconds * 1000;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await probe();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(50);
  }
  throw new Error(`${what} (waited ${seconds} s)${last ? `: ${(last as Error).message}` : ''}`);
}

const freePort = () =>
  new Promise<number>((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    });
  });

/**
 * Runs `use` with a function that evaluates an expression in a private copy of the game, and always takes the copy down again.
 * `query` is appended to the page's URL (e.g. `?world=baked`).
 */
export async function withGame<T>(root: string, use: (evaluate: <R>(expression: string) => Promise<R>) => Promise<T>, query = ''): Promise<T> {
  if (!existsSync(CHROME)) throw new Error(`no Chrome at ${CHROME}; set CHROME_PATH`);
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'racer-audit-'));
  const groups: number[] = [];
  const launch = (bin: string, args: string[], log: string) => {
    const fd = openSync(join(dir, log), 'w');
    const p = spawn(bin, args, { cwd: root, detached: true, stdio: ['ignore', fd, fd] });
    if (p.pid) groups.push(p.pid);
  };
  const signal = (s: NodeJS.Signals) => {
    for (const pid of groups)
      try {
        process.kill(-pid, s);
      } catch {
        /* already gone */
      }
  };
  const interrupted = () => {
    signal('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
    process.exit(130);
  };
  process.once('SIGINT', interrupted).once('SIGTERM', interrupted);
  let ws: WebSocket | undefined;
  try {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}/`;
    launch(process.execPath, [SERVER, root, dir, String(port)], 'server.log');
    await eventually(30, 'the dev server did not come up', async () => (await fetch(`${url}__verify`)).ok);
    launch(CHROME, ['--headless=new', `--user-data-dir=${join(dir, 'profile')}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--mute-audio', '--window-size=1100,1100', '--force-device-scale-factor=1', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', url + query], 'chrome.log');
    const debugPort = await eventually(30, 'Chrome did not open its debug port', async () => Number(readFileSync(join(dir, 'profile/DevToolsActivePort'), 'utf8').split('\n')[0]));
    const page = await eventually(20, 'the page did not open', async () => ((await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[]).find((p) => p.type === 'page' && p.url.startsWith(url)));
    const socket = (ws = new WebSocket(page.webSocketDebuggerUrl));
    const pending = new Map<number, { ok: (v: never) => void; bad: (e: Error) => void }>();
    const gone = () => {
      for (const p of pending.values()) p.bad(new Error('Chrome went away'));
      pending.clear();
    };
    socket.onclose = gone;
    await new Promise<void>((ok, bad) => ((socket.onopen = () => ok()), (socket.onerror = () => bad(new Error('cannot attach to Chrome')))));
    socket.onmessage = (m) => {
      const d = JSON.parse(String(m.data));
      const p = pending.get(d.id);
      if (!p) return;
      pending.delete(d.id);
      const thrown = d.result?.exceptionDetails;
      if (d.error || thrown) p.bad(new Error(d.error?.message ?? thrown.exception?.description ?? thrown.text));
      else p.ok(d.result.result.value as never);
    };
    let seq = 0;
    const evaluate = <R>(expression: string) =>
      new Promise<R>((ok, bad) => {
        pending.set(++seq, { ok: ok as (v: never) => void, bad });
        socket.send(JSON.stringify({ id: seq, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
      });
    await eventually(60, 'the game did not show the map', () => evaluate<boolean>("(() => { const r = window.game?.scene?.getScene('Race'); return !!r?.track?.chunks?.size && r.sys.isActive(); })()"));
    return await use(evaluate);
  } catch (e) {
    const tail = ['server.log', 'chrome.log'].filter((f) => existsSync(join(dir, f))).map((f) => `--- ${f}\n${readFileSync(join(dir, f), 'utf8').slice(-600)}`);
    throw new Error(`${(e as Error).message}\n${tail.join('\n')}`);
  } finally {
    process.off('SIGINT', interrupted).off('SIGTERM', interrupted);
    ws?.close();
    signal('SIGTERM');
    const alive = () => groups.some((pid) => { try { process.kill(-pid, 0); return true; } catch { return false; } });
    for (let i = 0; i < 100 && alive(); i++) await sleep(50);
    if (alive()) signal('SIGKILL');
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/** Runs `use` on the files of a commit, unpacked to a temporary folder (no git worktree, so the repository isn't touched). */
async function withCommit<T>(commit: string, use: (root: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'racer-audit-src-'));
  try {
    const tar = join(dir, 'src.tar');
    execFileSync('git', ['archive', '-o', tar, commit], { cwd: ROOT });
    execFileSync('tar', ['-xf', tar, '-C', dir]);
    rmSync(tar);
    symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
    return await use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const isComplete = (dir: string) => existsSync(join(dir, 'meta.json'));

/**
 * Renders the map to `.audit/<name>/`: one PNG per 1024 px square, `pixels.gz` (surface and level of every pixel of the map) and the map JSON it used.
 * `commit` renders that version instead of the working tree; `around` limits it to the squares that touch a box [x0, y0, x1, y1].
 */
export async function render(name: string, commit?: string, around?: [number, number, number, number]): Promise<string> {
  const dir = join(OUT, name);
  const part = `${dir}.part`; // renamed when finished, so a run that was cut short is never mistaken for a whole one
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true });
  const shoot = (root: string) =>
    withGame(root, async (evaluate) => {
      await evaluate(readFileSync(join(ROOT, 'scripts/audit/page.js'), 'utf8'));
      const meta: RenderMeta = { ...(await evaluate<RenderMeta>('window.__audit.setup()')), commit: commit ?? `${git('rev-parse', '--short', 'HEAD')}+`, frames: [] };
      const { width, height, size } = meta;
      const surface = new Uint8Array(width * height);
      const level = new Uint8Array(width * height);
      for (let r = 0; r * size < height; r++)
        for (let c = 0; c * size < width; c++) {
          const [x0, y0] = [c * size, r * size];
          if (around && (x0 + size <= around[0] || y0 + size <= around[1] || x0 >= around[2] || y0 >= around[3])) continue;
          const f = await evaluate<{ png: string; pixels: string }>(`window.__audit.frame(${x0}, ${y0})`);
          writeFileSync(join(part, `${c}-${r}.png`), Buffer.from(f.png, 'base64'));
          const px = gunzipSync(Buffer.from(f.pixels, 'base64'));
          const w = Math.min(size, width - x0);
          for (let y = 0; y < size && y0 + y < height; y++) {
            surface.set(px.subarray(y * size, y * size + w), (y0 + y) * width + x0);
            level.set(px.subarray((size + y) * size, (size + y) * size + w), (y0 + y) * width + x0);
          }
          meta.frames.push([c, r]);
          if (process.stderr.isTTY) process.stderr.write(`\r  ${meta.frames.length} frames`);
        }
      if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');
      meta.chunkStats = await evaluate<RenderMeta['chunkStats']>('window.__audit.stats?.()');
      writeFileSync(join(part, 'pixels.gz'), gzipSync(Buffer.concat([surface, level]), { level: 3 }));
      writeFileSync(join(part, 'map.json'), readFileSync(join(root, MAP)));
      writeFileSync(join(part, 'meta.json'), JSON.stringify(meta));
    }, '?world=live'); // the audit checks the renderer itself, never a bake
  try {
    await (commit ? withCommit(commit, shoot) : shoot(ROOT));
  } catch (e) {
    rmSync(part, { recursive: true, force: true });
    throw e;
  }
  rmSync(dir, { recursive: true, force: true });
  renameSync(part, dir);
  return dir;
}

export function listRenders(): string[] {
  return existsSync(OUT) ? readdirSync(OUT).filter((d) => isComplete(join(OUT, d))) : [];
}
