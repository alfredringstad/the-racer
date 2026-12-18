/** Repository invariants. Run with `npm run check` (which also typechecks and runs test-story). */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

let failed = 0;
function check(name: string, problems: string[], fix: string) {
  if (problems.length) failed++;
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name}`);
  for (const p of problems.slice(0, 20)) console.log(`       ${p}`);
  if (problems.length > 20) console.log(`       ... and ${problems.length - 20} more`);
  if (problems.length) console.log(`     → ${fix}`);
}

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((n) => {
    const p = join(dir, n);
    return statSync(join(ROOT, p)).isDirectory() ? files(p, ext) : ext.test(n) ? [p] : [];
  });
}

// --- ODbL (OpenStreetMap) and CC BY 4.0 (Lantmäteriet heights) attribution
{
  const need: Record<string, string[]> = {
    'index.html': ['OpenStreetMap contributors', 'ODbL'],
    'README.md': ['OpenStreetMap contributors', 'ODbL', 'Lantmäteriet'],
    'src/scenes/RaceScene.ts': ['OPENSTREETMAP CONTRIBUTORS'],
    'src/scenes/CreditsScene.ts': ['OPENSTREETMAP', 'ODBL', 'LANTMÄTERIET'],
  };
  const missing = Object.entries(need).flatMap(([f, ss]) => ss.filter((s) => !read(f).includes(s)).map((s) => `${f}: "${s}"`));
  check('map and height data attribution', missing, 'the licences require this attribution in the HUD corner, the credits, index.html and README: put it back');
}

// --- the generated map: shape conflicts and object keys
{
  const conflicts = JSON.parse(read('data/map-conflicts.json')) as { rule: string; at: [number, number] }[];
  check('no shape conflicts in data/map-conflicts.json', conflicts.map((c) => `${c.rule} at ${c.at.map(Math.round).join(',')}`),
    'fix each in the generator (scripts/fetch-map.ts), not with another pixel rule in SurfaceField, then npm run fetch-map');

  const map = JSON.parse(read('public/assets/maps/norrkoping.json')) as { layers: { name: string; objects?: { properties?: { name: string; value: unknown }[] }[] }[] };
  const seen = new Map<string, string>();
  const dups: string[] = [];
  const unsourced: string[] = [];
  for (const l of map.layers)
    for (const [i, o] of (l.objects ?? []).entries()) {
      const prop = (n: string) => o.properties?.find((p) => p.name === n)?.value as string | undefined;
      const key = prop('key');
      if (['lights', 'signs', 'markings'].includes(l.name) && !key?.startsWith('edit:') && (!key || !prop('rule') || !prop('osm'))) unsourced.push(`${l.name}[${i}] ${key ?? ''}`);
      if (!key) continue;
      if (seen.has(key)) dups.push(`${key} (${seen.get(key)} and ${l.name})`);
      else seen.set(key, l.name);
    }
  check('generated object keys are unique', dups, 'edits in data/edits/log.jsonl target objects by key: make the generator\'s key deterministic and unique');
  check('lamps, signs and markings carry key, rule and osm', unsourced, 'the editor and the edit log read this provenance: set all three properties in the generator');
}

// --- colours come from the palette
{
  // Dev tools' own UI (the editor, the audit's report sheets) and the CSS colour names that OSM `building:colour` tags use are not game colours.
  const exempt = ['src/game/palette.ts', 'src/editor/', 'scripts/audit/', 'scripts/lib/buildings.ts', 'scripts/check-repo.ts'];
  const neutral = /^(0xffffff|0x000000|#fff|#000|#ffffff|#000000)$/i; // blend and mask colours
  const literal = /\b0x[0-9a-f]{6}\b|(?<=['"`])#[0-9a-f]{3}(?:[0-9a-f]{3})?(?=['"`])/gi;
  const found: string[] = [];
  for (const f of [...files('src', /\.ts$/), ...files('scripts', /\.ts$/)]) {
    if (exempt.some((e) => f.startsWith(e))) continue;
    read(f).split('\n').forEach((line, i) => {
      for (const m of line.matchAll(literal)) if (!neutral.test(m[0])) found.push(`${f}:${i + 1} ${m[0]}`);
    });
  }
  check('colour literals only in src/game/palette.ts', found, 'reuse a PALETTE entry, or add a named one to src/game/palette.ts and reference it');
}

// --- the bake's fingerprint follows imports from src/world/chunkLayers.ts: a chunk decorator registered elsewhere would not rebake
{
  const outside = files('src', /\.ts$/)
    .filter((f) => !['src/world/chunkLayers.ts', 'src/game/TrackMap.ts'].includes(f) && !f.startsWith('src/editor/'))
    .filter((f) => /\.addChunkDecorator\(/.test(read(f)));
  check('chunk decorators registered in src/world/chunkLayers.ts', outside, 'move the addChunkDecorator call into src/world/chunkLayers.ts, so a change to what it draws rebakes the ground');
}

// --- dependencies: physics, audio and rendering are hand-rolled on Phaser
{
  const ALLOWED = ['phaser', '@types/node', '@types/proj4', 'geotiff', 'proj4', 'tsx', 'typescript', 'vite'];
  const pkg = JSON.parse(read('package.json')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const added = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((d) => !ALLOWED.includes(d));
  check('no new dependencies', added, 'ask the user before adding a dependency; once agreed, add it to ALLOWED in scripts/check-repo.ts');

  const engine = /\bphysics\s*:\s*\{|this\.physics\b|\.matter\b|matter-js/;
  const uses = files('src', /\.ts$/).filter((f) => engine.test(read(f)));
  check('no Phaser physics engine (Arcade/Matter)', uses, 'vehicle physics is hand-rolled in src/game/Car.ts: extend that instead');

  const audio = files('public', /\.(mp3|ogg|wav|m4a|flac|aac)$/i);
  check('no audio files', audio, 'sounds are synthesised: add a tone/thud call in src/game/GameAudio.ts or src/story/StoryAudio.ts');
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
