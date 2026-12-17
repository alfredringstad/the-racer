#!/usr/bin/env -S node --experimental-websocket --no-warnings
// Drives the real game in its own headless Chrome with real key events. `racer.mjs help` lists the commands; SKILL.md explains them.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = resolve(SKILL, '../../..');
const RUNS = join(tmpdir(), 'racer-verify');
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const HELP = `racer.mjs <command> [--run ID]   (--run or RACER_RUN is only needed while several runs are up)
  start [--headed]                 own Vite server + own Chrome, waits for the title screen
  doctor                           is this instance worth driving? exit 1 if not
  state                            what is on screen and where the car is (JSON)
  press KEY... [--times N]         real key presses, in order
  press KEY --until COND           keep pressing (every 350 ms) until COND holds
  hold KEY[+KEY] MS [--shot NAME]  hold keys down together for MS; the shot is taken before release
  drive [--timeout S]              steer the van with the arrow keys along the GPS route to the current delivery
  type TEXT                        text into the focused DOM field (the flag note)
  wait COND [--timeout S]          COND: text:SUBSTRING | gone:SUBSTRING | scene:KEY | step:N | js:EXPR
  setup EXPR                       run a dev shortcut, e.g. "approach(500)" (van on the GPS route, 500 px before the goal); logged as SETUP, never proof
  eval EXPR                        read a value (game, race, story, car are in scope)
  shot NAME                        screenshot + state into the evidence folder
  reload [PATH]                    load the page again (keeps localStorage, picks up source edits)
  logs                             console errors and uncaught exceptions since the page loaded
  stop                             tear down this run; evidence stays`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const die = (msg) => {
  console.error(msg);
  process.exit(1);
};

// --- arguments

const argv = process.argv.slice(2);
const opts = {};
const args = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--headed') opts.headed = true;
  else if (argv[i].startsWith('--')) opts[argv[i].slice(2)] = argv[++i];
  else args.push(argv[i]);
}
const cmd = args.shift() ?? 'help';

// --- runs

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** The process is still the one this run started (pids get reused): its command line names the run's folder. */
const ours = (pid, dir) => {
  try {
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).includes(dir);
  } catch {
    return false;
  }
};
function currentRun() {
  const id = opts.run ?? process.env.RACER_RUN;
  const all = existsSync(RUNS) ? readdirSync(RUNS).filter((d) => existsSync(join(RUNS, d, 'run.json'))) : [];
  if (id ? !all.includes(id) : all.length !== 1) die(all.length ? `pick a run with --run: ${all.join(', ')}` : 'no run is up: racer.mjs start');
  return JSON.parse(readFileSync(join(RUNS, id ?? all[0], 'run.json'), 'utf8'));
}

// --- Chrome DevTools protocol

async function connect(run) {
  const pages = await (await fetch(`http://127.0.0.1:${run.debugPort}/json/list`)).json();
  const page = pages.find((p) => p.type === 'page' && p.url.startsWith(run.url));
  if (!page) die(`no page on ${run.url}; open: ${pages.map((p) => p.url).join(', ')}`);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, bad) => ((ws.onopen = ok), (ws.onerror = () => bad(new Error('cannot attach to Chrome')))));
  let seq = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (!d.id) return void events.push(d);
    const { ok, bad } = pending.get(d.id);
    pending.delete(d.id);
    d.error ? bad(new Error(d.error.message)) : ok(d.result);
  };
  const send = (method, params = {}) => new Promise((ok, bad) => (pending.set(++seq, { ok, bad }), ws.send(JSON.stringify({ id: seq, method, params }))));
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression: `(() => { ${PRELUDE}\n return (${expression}); })()`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { send, evaluate, events, close: () => ws.close() };
}

/** In scope for every expression evaluated in the page. Reads only, except `approach`, which is for `setup`. */
const PRELUDE = `
  const game = window.game;
  const race = game?.scene?.getScene('Race');
  const car = race?.car;
  const story = race?.story ? window.story : undefined;
  const scenes = () => game.scene.getScenes(false).filter((s) => s.sys.isActive() || s.sys.isPaused() && s.sys.isVisible());
  // Every string the pixel font is showing: the closest thing the canvas has to an accessibility tree.
  const texts = () => {
    const out = new Set();
    const walk = (list, ox, oy, cam, fixed) => {
      for (const o of list) {
        if (!o.visible || o.alpha < 0.05) continue;
        const isFixed = fixed || o.scrollFactorX === 0;
        const x = ox + o.x, y = oy + o.y;
        if (o.list) walk(o.list, x, y, cam, isFixed);
        else if (o.type === 'BitmapText' && o.text) {
          const sx = isFixed ? x : x - cam.worldView.x, sy = isFixed ? y : y - cam.worldView.y;
          if (sx > -o.width && sy > -6 && sx < game.scale.width && sy < game.scale.height) out.add(o.text.replace(/\\n/g, ' / '));
        }
      }
    };
    for (const s of scenes()) walk(s.children.list, 0, 0, s.cameras.main, false);
    return [...out];
  };
  // Ticks on the open delivery list that have finished popping in (DeliveryList draws them as Graphics at depth 127).
  const ticks = () => race.children.list.filter((o) => o.type === 'Graphics' && o.depth === 127 && o.alpha === 1 && o.scale === 1).length;
  const deg = (r) => Math.round(((r * 180) / Math.PI + 540) % 360 - 180);
  // What a player sees ahead: the best direction near \`angle\`, and how many px of it are free (Infinity = all of \`reach\`).
  const clearest = (angle, reach) => {
    const moving = [
      ...race.traffic.cars.map((o) => ({ x: o.x, y: o.y, r: 22 })),
      ...race.cyclists.riders.map((o) => ({ x: o.x, y: o.y, r: 15 })),
      ...race.crowd.people.map((o) => ({ x: o.x, y: o.y, r: 13 })),
    ].filter((o) => Math.hypot(o.x - car.x, o.y - car.y) < reach + 30);
    const free = (a) => {
      for (let d = 6; d <= reach; d += 4) {
        const x = car.x + Math.cos(a) * d, y = car.y + Math.sin(a) * d;
        if (moving.some((o) => Math.hypot(o.x - x, o.y - y) < o.r && Math.hypot(o.x - car.x, o.y - car.y) > Math.hypot(o.x - x, o.y - y))) return d;
        // The car's own test, not track.isSolidAt: lamp posts and trams only count there.
        for (const side of [-3, 3]) if (car.collides(x - Math.sin(a) * side, y + Math.cos(a) * side, a)) return d;
      }
      return Infinity;
    };
    let best;
    for (const off of [0, 0.15, -0.15, 0.3, -0.3, 0.5, -0.5, 0.75, -0.75, 1.05, -1.05, 1.4, -1.4]) {
      const f = free(angle + off);
      const score = Math.min(f, reach) - Math.abs(off) * 50;
      if (!best || score > best.score) best = { score, angle: angle + off, free: f === Infinity ? -1 : f };
    }
    return best;
  };
  // Setup: the van on the GPS route, px from the goal, in the right-hand lane and facing it.
  const approach = (px) => {
    const g = race.story.places.get(race.story.goalNow.place);
    const pts = [...story.route().map((l) => { const [x, y] = l.split(' ')[0].split(',').map(Number); return { x, y }; }), { x: g.x, y: g.y }];
    let i = pts.length - 1, left = px;
    const len = () => Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    while (i > 1 && left > len()) left -= len(), i--;
    const k = Math.min(1, left / len()), a = Math.atan2(pts[i].y - pts[i - 1].y, pts[i].x - pts[i - 1].x);
    car.x = pts[i].x + (pts[i - 1].x - pts[i].x) * k - Math.sin(a) * 15;
    car.y = pts[i].y + (pts[i - 1].y - pts[i].y) * k + Math.cos(a) * 15;
    car.heading = a;
    car.vx = car.vy = 0;
    race.cameras.main.centerOn(car.x, car.y);
  };
  const snapshot = () => {
    const s = { scenes: scenes().map((x) => x.sys.settings.key + (x.sys.isPaused() ? ' (paused)' : '')), fps: Math.round(game.loop.actualFps), texts: texts() };
    if (race?.attract || !car) return s;
    s.car = { vehicle: car.spec.id, x: Math.round(car.x), y: Math.round(car.y), heading: deg(car.heading), kmh: Math.round(Math.abs(car.forwardSpeed) * race.track.metresPerTile / 16 * 3.6), surface: car.surface.label, down: car.down > 0 };
    s.street = race.streetName;
    s.night = race.lighting.isNight;
    if (story) {
      const d = story.state.data, run = story.runner.run;
      s.story = { mission: d.mission, step: d.step, flags: d.flags, done: d.done, locked: race.story.locked, goal: race.story.goalNow?.place ?? null };
      if (run) s.story.run = { secondsLeft: Math.round(run.left * 10) / 10, health: Math.round(race.story.health) };
      const g = story.guide();
      if (g) s.story.gps = g.text + ' (' + g.metres + ' m)';
    }
    const saved = localStorage.getItem('racer-story');
    if (saved) { const d = JSON.parse(saved); s.save = { mission: d.mission, step: d.step }; }
    return s;
  };
`;

const condition = (c) => {
  const i = c.indexOf(':');
  const kind = c.slice(0, i);
  const v = c.slice(i + 1);
  if (kind === 'text') return `texts().some((t) => t.includes(${JSON.stringify(v)}))`;
  if (kind === 'gone') return `!texts().some((t) => t.includes(${JSON.stringify(v)}))`;
  if (kind === 'scene') return `game.scene.isActive(${JSON.stringify(v)})`;
  if (kind === 'step') return `story?.state.data.step === ${Number(v)}`;
  if (kind === 'js') return `!!(${v})`;
  return die(`unknown condition ${c} (text: gone: scene: step: js:)`);
};
async function until(cdp, cond, seconds, each = async () => {}) {
  const expr = condition(cond);
  const end = Date.now() + seconds * 1000;
  for (;;) {
    if (await cdp.evaluate(expr).catch(() => false)) return true; // an error means the page is still loading
    if (Date.now() > end) return false;
    await each();
    await sleep(50);
  }
}

// --- keys

const NAMED = { up: ['ArrowUp', 38], down: ['ArrowDown', 40], left: ['ArrowLeft', 37], right: ['ArrowRight', 39], space: ['Space', 32, ' '], enter: ['Enter', 13], esc: ['Escape', 27], backtick: ['Backquote', 192, '`'], shift: ['ShiftLeft', 16, 'Shift'] };
function key(name) {
  const n = name.toLowerCase();
  if (NAMED[n]) return { code: NAMED[n][0], key: NAMED[n][2] ?? NAMED[n][0], windowsVirtualKeyCode: NAMED[n][1] };
  if (/^[a-z]$/.test(n)) return { code: `Key${n.toUpperCase()}`, key: n, windowsVirtualKeyCode: n.toUpperCase().charCodeAt(0) };
  return die(`unknown key ${name} (a-z, ${Object.keys(NAMED).join(', ')})`);
}
const modifiers = (keys) => (keys.some((k) => k.code === 'ShiftLeft') ? 8 : 0);
const keyDown = async (cdp, keys) => {
  for (const k of keys) await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: modifiers(keys), ...k });
};
const keyUp = async (cdp, keys) => {
  for (const k of [...keys].reverse()) await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
};
async function press(cdp, name) {
  const keys = name.split('+').map(key);
  await keyDown(cdp, keys);
  await sleep(60); // a few frames, so Key.isDown readers see it as well
  await keyUp(cdp, keys);
}

// --- evidence

const brief = (s) =>
  [s.scenes.join('+'), s.car && `${s.car.vehicle} ${s.car.x},${s.car.y} ${s.car.kmh}km/h ${s.car.surface}`, s.story && `${s.story.mission} step ${s.story.step}${s.story.run ? ` ${s.story.run.secondsLeft}s hp${s.story.run.health}` : ''}`].filter(Boolean).join(' | ');
async function record(run, cdp, what) {
  const s = await cdp.evaluate('snapshot()');
  appendFileSync(join(run.evidence, 'actions.log'), `${new Date().toISOString()}  ${what}  ->  ${brief(s)}\n`);
  return s;
}
async function shot(run, cdp, name) {
  if (!/^[\w-]+$/.test(name ?? '')) die('a shot needs a plain name');
  const s = await cdp.evaluate('snapshot()');
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(run.evidence, `${name}.png`), Buffer.from(data, 'base64'));
  writeFileSync(join(run.evidence, `${name}.json`), JSON.stringify(s, null, 2));
  appendFileSync(join(run.evidence, 'actions.log'), `${new Date().toISOString()}  shot ${name}  ->  ${brief(s)}\n`);
  console.log(join(run.evidence, `${name}.png`));
}

// --- commands

const freePort = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

async function start() {
  if (!existsSync(CHROME)) die(`no Chrome at ${CHROME}; set CHROME_PATH`);
  if (!existsSync(join(ROOT, 'node_modules/vite'))) die('node_modules is missing: run npm install first');
  const id = opts.run ?? process.env.RACER_RUN ?? new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  if (!/^[\w-]+$/.test(id)) die('a run id is letters, digits, - and _');
  const dir = join(RUNS, id);
  if (existsSync(dir)) die(`run ${id} already exists`);
  mkdirSync(dir, { recursive: true });
  const evidence = join(SKILL, 'evidence', id);
  mkdirSync(evidence, { recursive: true });
  const port = await freePort();
  const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
  const run = { id, dir, evidence, url: `http://127.0.0.1:${port}/`, commit: git('rev-parse', '--short', 'HEAD'), dirty: git('status', '--short', '--', 'src', 'public', 'index.html') };
  const save = () => writeFileSync(join(dir, 'run.json'), JSON.stringify(run, null, 2));
  const launch = (bin, a, log) => {
    const fd = openSync(join(dir, log), 'w');
    const p = spawn(bin, a, { cwd: ROOT, detached: true, stdio: ['ignore', fd, fd] });
    p.on('error', (e) => die(`cannot start ${bin}: ${e.message}`));
    p.unref();
    return p.pid;
  };
  const fail = async (msg, log) => {
    const tail = readFileSync(join(dir, log), 'utf8').slice(-2000);
    await teardown(run);
    die(`${msg}\n${tail}`);
  };
  const eventually = async (seconds, probe) => {
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end) {
      const v = await probe().catch(() => undefined);
      if (v) return v;
      await sleep(50);
    }
  };

  run.serverPid = launch(process.execPath, [join(SKILL, 'scripts/server.mjs'), ROOT, dir, String(port)], 'server.log');
  save();
  if (!(await eventually(30, async () => (await fetch(`${run.url}__verify`)).ok))) await fail('the dev server did not come up', 'server.log');
  run.chromePid = launch(CHROME, [
    ...(opts.headed ? [] : ['--headless=new']),
    `--user-data-dir=${join(dir, 'profile')}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--mute-audio',
    '--window-size=1200,960', '--force-device-scale-factor=1', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    run.url,
  ], 'chrome.log');
  save();
  const portFile = join(dir, 'profile/DevToolsActivePort');
  run.debugPort = await eventually(30, async () => Number(readFileSync(portFile, 'utf8').split('\n')[0]));
  if (!run.debugPort) await fail('Chrome did not open its debug port', 'chrome.log');
  save();
  const up = await eventually(20, async () => (await (await fetch(`http://127.0.0.1:${run.debugPort}/json/list`)).json()).some((p) => p.type === 'page' && p.url.startsWith(run.url)));
  if (!up) await fail('the page did not open', 'chrome.log');
  const cdp = await connect(run);
  if (!(await until(cdp, 'scene:Title', 60))) {
    cdp.close();
    await fail('the title screen did not appear', 'server.log');
  }
  await record(run, cdp, `start ${run.commit}${run.dirty ? ' + local changes' : ''}`);
  cdp.close();
  console.log(JSON.stringify({ run: id, url: run.url, evidence, commit: run.commit, localChanges: run.dirty ? run.dirty.split('\n') : [] }, null, 2));
}

async function teardown(run) {
  for (const pid of [run.chromePid, run.serverPid]) {
    if (!pid || !alive(pid)) continue;
    if (!ours(pid, run.dir)) {
      console.error(`pid ${pid} is no longer this run's process; left alone`);
      continue;
    }
    process.kill(-pid, 'SIGTERM'); // both were started detached, so the pid is also the process group
    for (let i = 0; i < 100 && alive(pid); i++) await sleep(50);
    if (alive(pid)) process.kill(-pid, 'SIGKILL');
  }
  for (const f of existsSync(run.dir) ? readdirSync(run.dir) : []) if (/^flag/.test(f)) copyFileSync(join(run.dir, f), join(run.evidence, f));
  rmSync(run.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

/** Errors the page logged since it loaded (Chrome replays them when the domain is enabled). */
async function errors(cdp) {
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Runtime.evaluate', { expression: '1' }); // the replayed events arrive before this answer
  return cdp.events.flatMap((e) => {
    if (e.method === 'Runtime.exceptionThrown') return [`EXCEPTION ${e.params.exceptionDetails.exception?.description ?? e.params.exceptionDetails.text}`];
    if (e.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(e.params.type)) return [`console.${e.params.type} ${e.params.args.map((a) => a.value ?? a.description).join(' ')}`];
    // Chrome asks for a favicon on its own; the game has none.
    if (e.method === 'Log.entryAdded' && e.params.entry.level === 'error' && !e.params.entry.url?.endsWith('/favicon.ico')) return [`${e.params.entry.source} ${e.params.entry.text} ${e.params.entry.url ?? ''}`];
    return [];
  });
}

async function doctor(run) {
  const checks = [];
  const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
  check('server process is ours', alive(run.serverPid) && ours(run.serverPid, run.dir), `pid ${run.serverPid}`);
  check('chrome process is ours', alive(run.chromePid) && ours(run.chromePid, run.dir), `pid ${run.chromePid}`);
  const v = await fetch(`${run.url}__verify`).then((r) => r.json()).catch(() => undefined);
  check('write guard answers', v?.runDir === run.dir && v?.root === ROOT, run.url);
  const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  check('same commit as at start', head === run.commit, `${run.commit} -> ${head} (reload after a source change)`);
  if (checks.slice(0, 3).every((c) => c.ok)) {
    const cdp = await connect(run);
    const a = await cdp.evaluate('({ frame: game.loop.frame, scenes: scenes().map((s) => s.sys.settings.key), focus: document.hasFocus(), hidden: document.hidden })').catch((e) => ({ error: e.message }));
    check('game is running', a.scenes?.length, a.error ?? a.scenes.join('+'));
    if (a.scenes) {
      check('page is visible and focused', a.focus && !a.hidden);
      const moved = await until(cdp, `js:game.loop.frame > ${a.frame + 10}`, 3);
      check('frames advance', moved, `${await cdp.evaluate('Math.round(game.loop.actualFps)')} fps`);
      const errs = await errors(cdp);
      check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
    }
    cdp.close();
  }
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.detail ? `  (${c.detail})` : ''}`);
  if (checks.some((c) => !c.ok)) process.exit(1);
}

/**
 * Follows the in-game GPS route to the current goal with the arrow keys, like a player would. Best effort: it steers
 * round what it sees and brakes for it, but plans no further than that. It backs off and plans again when it is stuck. Ends when the delivery step is over, whichever way it ended.
 */
async function drive(run, cdp) {
  const goal = await cdp.evaluate('race.story?.goalNow?.place ?? null');
  if (!goal) die('there is no delivery to drive to right now (see `state`)');
  const step = await cdp.evaluate('story.state.data.step');
  const end = Date.now() + Number(opts.timeout ?? 150) * 1000;
  const LANE = 15; // px right of the centreline
  const KEYS = { up: key('up'), down: key('down'), left: key('left'), right: key('right') };
  let held = new Set();
  const set = async (names) => {
    const want = new Set(names);
    for (const k of held) if (!want.has(k)) await keyUp(cdp, [KEYS[k]]);
    for (const k of want) if (!held.has(k)) await keyDown(cdp, [KEYS[k]]);
    held = want;
  };
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const plan = async () => {
    const mid = await cdp.evaluate(`(() => { const g = race.story.places.get(race.story.goalNow.place); return [...(story.route() ?? []).map((l) => { const [x, y] = l.split(' ')[0].split(',').map(Number); return { x, y }; }), { x: g.x, y: g.y }]; })()`);
    // The route is the middle of the street, where the pedestrian refuges stand: keep to the right, like the traffic. The goal itself stays put.
    return mid.map((p, k) => {
      if (k === mid.length - 1) return p;
      const a = mid[Math.max(0, k - 1)];
      const b = mid[k + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { x: p.x - ((b.y - a.y) / len) * LANE, y: p.y + ((b.x - a.x) / len) * LANE };
    });
  };
  let path = await plan();
  let i = 0;
  let slowSince = Date.now();
  const stuckAt = [];
  let health = 100;
  let result = 'timeout';
  try {
    while (Date.now() < end) {
      const c = await cdp.evaluate('({ x: car.x, y: car.y, h: car.heading, v: car.forwardSpeed, step: story.state.data.step, locked: race.story.locked, failing: !!story.runner.failing, health: race.story.health, left: story.runner.run?.left })');
      if (c.step !== step) { result = 'arrived'; break; }
      if (c.failing) { result = health <= 10 ? 'wrecked' : 'late'; break; }
      health = c.health;
      if (c.locked) {
        // The remark about the police cordon: a player reads it and presses Enter.
        await set([]);
        await press(cdp, 'enter');
        slowSince = Date.now();
        await sleep(200);
        continue;
      }
      while (i < path.length - 1 && Math.hypot(path[i].x - c.x, path[i].y - c.y) < 26) i++;
      const t = path[i];
      const sight = Math.max(60, c.v * 0.8 + 30);
      const aim = await cdp.evaluate(`clearest(${Math.atan2(t.y - c.y, t.x - c.x)}, ${Math.min(sight, Math.max(20, Math.hypot(t.x - c.x, t.y - c.y)))})`);
      const err = wrap(aim.angle - c.h);
      // As fast as still lets the van slow down for every bend ahead (px/s, braking at about 110 px/s²).
      let want = Math.abs(err) > 0.6 ? 28 : 150;
      for (let k = i, from = c, d = 0; k < path.length - 1 && d < 160; from = path[k++]) {
        d += Math.hypot(path[k].x - from.x, path[k].y - from.y);
        const bend = Math.abs(wrap(Math.atan2(path[k + 1].y - path[k].y, path[k + 1].x - path[k].x) - Math.atan2(path[k].y - from.y, path[k].x - from.x)));
        if (bend > 0.25) want = Math.min(want, Math.hypot(bend > 0.6 ? 38 : 75, Math.sqrt(2 * 110 * Math.max(0, d - 26))));
      }
      if (aim.free >= 0) want = Math.min(want, Math.max(12, Math.sqrt(2 * 110 * Math.max(0, aim.free - 16))));
      if (c.v > 8) slowSince = Date.now();
      if (Date.now() - slowSince > 1600) {
        await set(['down', err > 0 ? 'left' : 'right']);
        await sleep(900 + 250 * (stuckAt.length % 3));
        stuckAt.push(`${Math.round(c.x)},${Math.round(c.y)}`);
        path = await plan();
        i = 0;
        slowSince = Date.now();
        continue;
      }
      await set([...(c.v < want ? ['up'] : c.v > want + 15 ? ['down'] : []), ...(err > 0.1 ? ['right'] : err < -0.1 ? ['left'] : [])]);
      await sleep(40);
    }
  } finally {
    await set([]);
  }
  console.log(JSON.stringify({ goal, result, health: Math.round(health), stuckAt }));
  return result === 'arrived';
}

if (cmd === 'help') console.log(HELP);
else if (cmd === 'start') await start();
else {
  const run = currentRun();
  if (cmd === 'stop') {
    await teardown(run);
    console.log(`stopped; evidence: ${run.evidence}`);
  } else if (cmd === 'doctor') await doctor(run);
  else {
    const cdp = await connect(run);
    let ok = true;
    const log = async (what) => console.log(brief(await record(run, cdp, what)));
    const line = argv.join(' ');
    if (cmd === 'state') console.log(JSON.stringify(await cdp.evaluate('snapshot()'), null, 2));
    else if (cmd === 'eval') console.log(JSON.stringify(await cdp.evaluate(args[0]), null, 2));
    else if (cmd === 'shot') await shot(run, cdp, args[0]);
    else if (cmd === 'logs') console.log((await errors(cdp)).join('\n') || 'no errors');
    else if (cmd === 'setup') {
      await cdp.evaluate(`(${args[0]}, true)`);
      await log(`SETUP (not proof) ${args[0]}`);
    } else if (cmd === 'press') {
      if (opts.until) ok = await until(cdp, opts.until, Number(opts.timeout ?? 60), async () => (await press(cdp, args[0]), await sleep(290)));
      else for (let n = 0; n < Number(opts.times ?? 1); n++) for (const k of args) await press(cdp, k);
      await log(line);
      if (!ok) console.error(`TIMEOUT ${opts.until}`);
    } else if (cmd === 'hold') {
      const keys = args[0].split('+').map(key);
      const ms = Number(args[1]);
      if (!(ms > 0)) die('hold KEY[+KEY] MS');
      await record(run, cdp, `before ${line}`);
      await keyDown(cdp, keys);
      try {
        await sleep(ms);
        if (opts.shot) await shot(run, cdp, opts.shot);
        await log(line);
      } finally {
        await keyUp(cdp, keys);
      }
    } else if (cmd === 'drive') {
      ok = await drive(run, cdp);
      await log(line);
    } else if (cmd === 'type') {
      await cdp.send('Input.insertText', { text: args.join(' ') });
      await log(line);
    } else if (cmd === 'wait') {
      ok = await until(cdp, args[0], Number(opts.timeout ?? 30));
      await log(`${line} ${ok ? 'OK' : 'TIMEOUT'}`);
      if (!ok) console.error(`TIMEOUT ${args[0]}\n${JSON.stringify(await cdp.evaluate('texts()'))}`);
    } else if (cmd === 'reload') {
      await cdp.send('Page.navigate', { url: new URL(args[0] ?? '/', run.url).href });
      ok = await until(cdp, 'scene:Title', 60);
      await log(line);
    } else die(`unknown command ${cmd}\n${HELP}`);
    cdp.close();
    if (!ok) process.exitCode = 1;
  }
}
