# Rendering redesign: progress log

Branch `rendering-redesign` in /Users/alfred/Code/Alfred/the-racer-redesign (separate checkout; the main checkout
has the user's own uncommitted TrackMap.ts change and is left alone). Plan: docs/rendering-redesign.md, steps 0–2.

## State
- [x] Step 0: timing around buildChunk and each decorator (ChunkStats; audit meta.json records `chunkStats`)
- [x] Step 1 (code): src/world/World.ts; TrackMap implements it; Car, People, Cyclists, CarTraffic, Waterway typed against World (typecheck ok). Confirmed: `audit-map -- diff 27195fb 5c85111` = 0 places changed.
- [x] Step 2: freeze ground band into baked chunks + surface grid; game reads them with `?world=baked` (0 px difference)
- [x] Automatic bake: fingerprinted inputs, stale bakes hidden and rebaked in the background, build bakes first; baked is the default

## Notes / decisions

### Baseline (step 0, full audit render, headless Chrome, 861 chunk builds)
Chunk build mean 59.5 ms, max 113 ms (synchronous, inside update: several frames lost per border crossing).
surfaceField 31.0 ms mean (max 76.5), vectorOverlay 12.9, buildingEdges 11.0 (max 60), tramRails 2.2; all the rest < 1.2 ms each.
So the field + overlay + building edges are ~92 % of the cost. The audit itself: 805 faults, 0 new.

### Step 2 plan (decided, not started)
- Freeze script (scripts/world/freeze.ts + a page script, reusing the audit's withGame; export it from render.ts): 512 px frames,
  only the ground band visible (chunk tilemap `ground` layer, chunk objects with depth < 5, kaktusbed), one PNG per chunk to
  public/world/ (gitignored), plus surfaceAt per pixel as a two-level grid (16 px cells: uniform code or a 256-byte block), gzipped,
  surface names in meta.json.
- TrackMap baked mode (opt-in with `?world=baked` until an automatic bake exists, so a stale bake can never show silently):
  buildChunk skips ground layer, GroundShapes/SurfaceField/VectorOverlay/BuildingEdges and decorators flagged flat; adds one Image
  of the chunk PNG at depth 0; keeps rails/decor tile layers, poles, parked cars, furniture tops live. surfaceAt = grid lookup;
  readyAt = true. Landmarks sprite not created (it is in the picture). Flat decorators: markings, barriers, furniture, entrances,
  plates, shopSigns, tramRails, terrain.
- Verify: render live vs baked (render() with a URL param) and compare every frame's PNG and surface array: must be identical.

### Step 2 (done, 18 Dec night run)
- `npm run bake:freeze` (scripts/world/freeze.ts + freeze-page.js): 441 chunks in 98 s; public/world/ = 17.5 MB (Chrome's
  unoptimised PNGs); surface grid 16.9 MB in memory (59 231 of 427 k cells mixed, 14 %), 0.58 MB gzipped.
- Game: `?world=baked` (BootScene loads public/world/meta.json + surface.grid; TrackMap gets a BakedGround). Baked chunks skip
  the ground tile layer, GroundShapes, SurfaceField, VectorOverlay, BuildingEdges and every decorator flagged `flat`; one Image
  per chunk (decoded off-thread with img.decode()); `surfaceAt` = grid lookup; `readyAt` = true; no Kaktus bed sprite.
- `npm run check-freeze`: renders every audit square on the bake and compares picture + surface with a live `.audit/work`.
- Decisions: baked stays opt-in until the bake runs by itself (a stale bake would otherwise show silently). The grid samples
  `surfaceAt` at pixel centres, so the analytic sub-pixel answers (islands, lane cores, diagonal water tiles) become per pixel.
- Verified: `npm run check-freeze` against a fresh live `.audit/work`: **121 squares, 0 picture px and 0 surface px differ**.
  The live audit is unchanged (805 faults, 0 new). verify-racer on `?world=baked`: free drive into a building wall (stops),
  a 5.7 km GPS delivery drive across 27 chunk builds (the drive bot ran out of clock, "late"; physics reads the same surfaces
  as live, so this is the bot, not the bake), screenshots look like live, `logs`: no errors.
- **Chunk build cost on the bake: mean 0.73 ms, max 2.4 ms** (tilemap for rails/decor 0.35, furniture tops 0.19, image 0.08),
  against 59.5 ms / 113 ms live: about 80x cheaper, no more lost frames at chunk borders.

### Automatic bake (done, 18 Dec)
- `bakeKey()` (scripts/world/inputs.ts): sha256 over `public/assets/**`, the source files reachable by imports from TrackMap.ts,
  src/world/chunkLayers.ts and freeze-page.js (34 files; main.ts hashed without following its imports), Phaser's version and a FORMAT
  number. 13 ms cold, 1.6 ms warm (files re-read only when mtime/size change). Stamped into meta.json as `key` (BakeMeta version 2).
- Decision: the chunk decorators moved from RaceScene to src/world/chunkLayers.ts, so the walk finds them without pulling in RaceScene
  (which imports the whole game and changes often; every HUD edit would have meant a 100 s rebake).
- Decision: freshness is decided by the server, not the page. The `baked-world` Vite plugin answers 404 for a stale meta.json; the game
  then draws live (`fetchBaked`), which is identical, just slower per chunk. A build checks the same key and refuses a stale bake.
- Dev: one background bake at a time (startup, a boot on a stale bake, an editor rebuild); a bake whose inputs changed mid-run is thrown
  away; a failed key is not retried until the inputs change. Watch ignores public/world, so finishing a bake never reloads an open page.
- `RACER_BAKE=off` (set by the verify/audit server): no background bakes, and a build without public/world.
- Verified: `npm run check-freeze` with the new bake against the earlier live render: 121 squares, 0 px differ (so moving the decorators
  changed nothing). Dev server: fresh 200, stale 404 `{stale, baking}`, back to 200 when reverted; with no bake it baked on its own in
  98 s and the result was byte-identical to the manual bake. Builds: fresh bake shipped in dist/world, stale bake fails the build,
  `RACER_BAKE=off` builds without it. verify-racer: default URL boots baked (key matches), drove on it, chunk build 0.55 ms, no errors;
  `?world=live` boots live.

## Next (not started; see docs/rendering-redesign.md)
- Step 3: props as y-sorted sprites (trees out of the decor tile layer, lamps/signs/parked cars into one depth band).
- Shrink the bake (indexed PNG / re-deflate: 17.5 MB now) and drop the now-unused live objects from baked boot (GroundShapes,
  SurfaceFields, VectorOverlay, BuildingEdges are still constructed).
