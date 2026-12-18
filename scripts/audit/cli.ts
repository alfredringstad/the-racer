/**
 * Whole-map audit. Draws the entire city the way the game does (no cars, people or HUD), looks for faults, and compares versions.
 * `npm run audit-map -- help` lists the commands.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RULES, runChecks, type Finding } from './checks';
import { Render } from './raster';
import { OUT, ROOT, git, isComplete, render } from './render';
import { changes, writeDiff, writeReport } from './report';

const HELP = `npm run audit-map [-- command]
  (none)                render the working tree, check it, compare with the accepted faults; exit 1 if there are new ones
  accept                the same, and then accept what is there now (writes ${'data/map-audit.json'}), so the count only goes down;
                        it refuses while there are new faults (accepting those is the user's call: accept --new)
  recheck [name]        run the checks again on a finished render, without rendering (default: work)
  diff [a] [b]          what changed on the map from a to b: commits, or 'work' for the working tree (default: HEAD work)
  at X,Y [radius]       render only around a spot (map px, as on the HUD) and check it
  sample N [seed]       render if needed, and print N random map squares to review by eye`;

const BASELINE = join(ROOT, 'data/map-audit.json');
const rel = (p: string) => p.replace(`${ROOT}/`, '');

/** Ways that really do run through or under a building, from the OSM cache. */
function passages(): Set<string> {
  const file = join(ROOT, 'data/osm-cache.json');
  if (!existsSync(file)) return new Set();
  const { features } = JSON.parse(readFileSync(file, 'utf8')) as { features: { elements: { type: string; id: number; tags?: Record<string, string> }[] } };
  return new Set(features.elements.filter((e) => e.type === 'way' && (e.tags?.tunnel || e.tags?.covered === 'yes')).map((e) => `way/${e.id}`));
}

/** The same fault in two versions: same rule, nearly the same place. Each is used once. */
function unmatched(list: Finding[], known: Finding[]): Finding[] {
  const free = new Set(known);
  return list.filter((f) => {
    for (const k of free)
      if (k.rule === f.rule && Math.hypot(k.x - f.x, k.y - f.y) <= 16) {
        free.delete(k);
        return false;
      }
    return true;
  });
}

const commitOf = (ref: string) => git('rev-parse', '--short=10', `${ref}^{commit}`);
/** A render of `ref`; commits never change, so theirs are kept. The working tree is always drawn afresh. */
async function open(ref: string): Promise<Render> {
  const name = ref === 'work' ? 'work' : commitOf(ref);
  const dir = join(OUT, name);
  if (ref === 'work' || !isComplete(dir)) {
    console.log(`drawing the map of ${ref === 'work' ? 'the working tree' : name} ...`);
    await render(name, ref === 'work' ? undefined : name);
  }
  return new Render(dir);
}

function summary(list: Finding[], fresh: Finding[]) {
  for (const rule of Object.keys(RULES)) {
    const n = list.filter((f) => f.rule === rule).length;
    const k = fresh.filter((f) => f.rule === rule).length;
    if (n) console.log(`  ${String(n).padStart(4)}  ${RULES[rule]}${k ? `  (${k} new)` : ''}`);
  }
  console.log(`  ${String(list.length).padStart(4)}  in all`);
}

const [cmd = 'audit', ...args] = process.argv.slice(2);
const started = Date.now();

if (cmd === 'audit' || cmd === 'accept' || cmd === 'recheck') {
  const r = cmd === 'recheck' ? new Render(join(OUT, args[0] ?? 'work')) : await open('work');
  const found = runChecks(r, passages());
  const known = existsSync(BASELINE) ? (JSON.parse(readFileSync(BASELINE, 'utf8')) as Finding[]) : [];
  const fresh = unmatched(found, known);
  summary(found, known.length ? fresh : []);
  console.log(`report: ${rel(writeReport(r, found, new Set(known.length ? fresh : [])))}  (${Math.round((Date.now() - started) / 1000)} s)`);
  if (cmd === 'accept' && known.length && fresh.length && !args.includes('--new')) {
    console.log(`not accepted: ${fresh.length} new faults. Fix them; accepting new faults is the user's call (accept --new).`);
    for (const f of fresh.slice(0, 20)) console.log(`  NEW ${f.x},${f.y}  ${f.rule}: ${f.what}`);
    process.exitCode = 1;
  } else if (cmd === 'accept') {
    writeFileSync(BASELINE, `[\n${found.map((f) => JSON.stringify(f)).join(',\n')}\n]\n`);
    console.log(`accepted ${found.length} faults in ${rel(BASELINE)}`);
  } else if (known.length) {
    console.log(`${fresh.length} new, ${unmatched(known, found).length} gone since ${rel(BASELINE)}`);
    for (const f of fresh.slice(0, 20)) console.log(`  NEW ${f.x},${f.y}  ${f.rule}: ${f.what}`);
    if (fresh.length) process.exitCode = 1;
  }
} else if (cmd === 'diff') {
  const a = await open(args[0] ?? 'HEAD');
  const b = await open(args[1] ?? 'work');
  const list = changes(a, b);
  const p = passages();
  const [fa, fb] = [runChecks(a, p), runChecks(b, p)];
  const [added, gone] = [unmatched(fb, fa), unmatched(fa, fb)];
  console.log(`${list.length} places changed, ${added.length} faults added, ${gone.length} gone`);
  for (const c of list.slice(0, 20)) console.log(`  ${c.x},${c.y}  ${c.w}x${c.h} px, ${c.pixels} pixels`);
  for (const f of added.slice(0, 20)) console.log(`  ADDED ${f.x},${f.y}  ${f.rule}: ${f.what}`);
  console.log(`pictures: ${rel(writeDiff(join(OUT, 'diff'), a, b, list, added, gone))}  (${Math.round((Date.now() - started) / 1000)} s)`);
  if (added.length) process.exitCode = 1;
} else if (cmd === 'at') {
  const [x, y] = (args[0] ?? '').split(',').map(Number);
  const radius = Number(args[1] ?? 150);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('at X,Y [radius]');
  const r = new Render(await render('at', undefined, [x - radius, y - radius, x + radius, y + radius]));
  const found = runChecks(r, passages()).filter((f) => Math.hypot(f.x - x, f.y - y) <= radius);
  for (const f of found) console.log(`  ${f.x},${f.y}  ${f.rule}: ${f.what}`);
  console.log(`${found.length} faults within ${radius} px; squares: ${r.meta.frames.map(([c, row]) => rel(join(r.dir, `${c}-${row}.png`))).join(' ')}`);
} else if (cmd === 'sample') {
  const r = isComplete(join(OUT, 'work')) ? new Render(join(OUT, 'work')) : await open('work');
  let seed = Number(args[1] ?? Date.now() % 1e6);
  const next = () => (seed = (seed * 48271 + 11) % 2147483647) / 2147483647;
  const inner = r.meta.frames.filter(([c, row]) => (c + 1) * 1024 <= r.width && (row + 1) * 1024 <= r.height);
  const pick = inner.map((f) => ({ f, k: next() })).sort((a, b) => a.k - b.k).slice(0, Number(args[0] ?? 4));
  for (const { f: [c, row] } of pick) console.log(`${c * 1024},${row * 1024}  ${rel(join(r.dir, `${c}-${row}.png`))}`);
} else console.log(HELP);
