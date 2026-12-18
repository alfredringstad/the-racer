# Rendering redesign: progress log

Branch `rendering-redesign` in /Users/alfred/Code/Alfred/the-racer-redesign (separate checkout; the main checkout
has the user's own uncommitted TrackMap.ts change and is left alone). Plan: docs/rendering-redesign.md, steps 0–2.

## State
- [x] Step 0: timing around buildChunk and each decorator (ChunkStats; audit meta.json records `chunkStats`)
- [x] Step 1 (code): src/world/World.ts; TrackMap implements it; Car, People, Cyclists, CarTraffic, Waterway typed against World (typecheck ok). Confirmed: `audit-map -- diff 27195fb 5c85111` = 0 places changed.
- [x] Step 2: freeze ground band into baked chunks + surface grid; game reads them with `?world=baked` (0 px difference)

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

## Next (not started; see docs/rendering-redesign.md)
- Make the bake automatic (Vite plugin or `predev`/`prebuild`, keyed by a hash of the map and the renderer sources) and then make
  baked the default; until then `?world=baked` is opt-in and the live path stays.
- Step 3: props as y-sorted sprites (trees out of the decor tile layer, lamps/signs/parked cars into one depth band).
- Shrink the bake (indexed PNG / re-deflate: 17.5 MB now) and drop the now-unused live objects from baked boot (GroundShapes,
  SurfaceFields, VectorOverlay, BuildingEdges are still constructed).
