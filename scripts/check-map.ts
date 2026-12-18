/**
 * Rebuilds the map and fails if the rebuild changes the generated files on disk (fetch-map must be deterministic, and its output is
 * regenerated, never hand-edited) or if an edit in data/edits/log.jsonl lost its target. Run with `npm run check-map` after touching
 * scripts/, data/ or the edit model; it takes as long as `npm run fetch-map`.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const OUTPUTS = ['public/assets/maps/norrkoping.json', 'data/map-preview.png', 'data/map-conflicts.json'];
/** Edits whose targets went with the old marking generator (99dfeee). Whether to drop them from the log is the user's call. */
const KNOWN_ORPHANS = new Set([
  '20261002103831-h5wat', '20261002103840-bwalc', '20261002103853-9krm6', '20261002103853-grum9', '20261002111105-bsky8',
  '20261002111105-egu5c', '20261002111112-4f3ii', '20261002111137-ti2hv', '20261002111147-ctim3', '20261002111148-qsdsl',
  '20261002112719-puc21', '20261002112719-z64u5', '20261002112946-g4du5', '20261002112946-txxwg', '20261002112946-a9d23',
]);

const hash = (f: string) => (existsSync(join(ROOT, f)) ? createHash('sha1').update(readFileSync(join(ROOT, f))).digest('hex') : 'missing');
const before = OUTPUTS.map(hash);
const run = spawnSync('npx', ['tsx', 'scripts/fetch-map.ts'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
if (run.status !== 0) {
  console.log(run.stdout, run.stderr, '\nFAIL fetch-map exited with', run.status);
  process.exit(1);
}

let failed = 0;
const changed = OUTPUTS.filter((f, i) => hash(f) !== before[i]);
console.log(`${changed.length ? 'FAIL' : 'ok  '} a rebuild leaves the generated map unchanged`);
if (changed.length) {
  failed++;
  console.log(`       changed: ${changed.join(', ')}`);
  console.log('     → commit the rebuilt files with the generator change that caused them. If nothing changed in scripts/ or data/, the output is not deterministic (iteration order, Math.random, Date): fix that.');
}

const orphans = [...run.stdout.matchAll(/^ {2}orphaned .* (\S+)$/gm)].map((m) => m[1]);
const lost = orphans.filter((id) => !KNOWN_ORPHANS.has(id));
console.log(`${lost.length ? 'FAIL' : 'ok  '} every edit still finds its target`);
if (lost.length) {
  failed++;
  for (const id of lost) console.log(`       ${run.stdout.match(new RegExp(`^ {2}orphaned .* ${id}$`, 'm'))![0].trim()}`);
  console.log('     → edits target generated objects by key: keep the generator\'s keys stable for the same OSM source, or ask the user before orphaning hand-made edits.');
}
const fixed = [...KNOWN_ORPHANS].filter((id) => !orphans.includes(id));
if (fixed.length) console.log(`     note: no longer orphaned, remove from KNOWN_ORPHANS: ${fixed.join(' ')}`);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
