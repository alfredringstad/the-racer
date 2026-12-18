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

const lost = [...run.stdout.matchAll(/^ {2}orphaned .*$/gm)].map((m) => m[0].trim());
console.log(`${lost.length ? 'FAIL' : 'ok  '} every edit still finds its target`);
if (lost.length) {
  failed++;
  for (const line of lost) console.log(`       ${line}`);
  console.log('     → edits target generated objects by key: keep the generator\'s keys stable for the same OSM source, or ask the user before orphaning hand-made edits.');
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
