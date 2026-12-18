# Rendering redesign: progress log

Branch `rendering-redesign` in /Users/alfred/Code/Alfred/the-racer-redesign (separate checkout; the main checkout
has the user's own uncommitted TrackMap.ts change and is left alone). Plan: docs/rendering-redesign.md, steps 0–2.

## State
- [x] Step 0: timing around buildChunk and each decorator (ChunkStats; audit meta.json records `chunkStats`)
- [x] Step 1 (code): src/world/World.ts; TrackMap implements it; Car, People, Cyclists, CarTraffic, Waterway typed against World (typecheck ok). Confirmed: `audit-map -- diff 27195fb 5c85111` = 0 places changed.
- [x] Step 2: freeze ground band into baked chunks + surface grid; game reads them with `?world=baked` (0 px difference)
- [x] Automatic bake: fingerprinted inputs, stale bakes hidden and rebaked in the background, build bakes first; baked is the default
- [x] Step 3 (drawing): one y-sorted band for everything with height; solids unchanged (see below)
- [x] Step 3 (trees): trunk-only tree collision (the user's answer to open question 3: "Trunk only")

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

### Step 3, props as y-sorted sprites (done, 18 Dec; drawing only)
- src/world/depth.ts: `standDepth(footY)` = 10 + footY × 1e-5 for everything that stands up; shadows 6, skids 5, bubbles 12.
  Player, NPC cars, trams, cyclists, people, parked cars, story characters, police cars and officers, lamps, signs, flagpole tops
  and decor tiles all use it. Deleted: the decor and rails tile layers, the pole re-depthing against the player in RaceScene, the
  Furniture tops canvas (now one sprite per flagpole), the fixed depths 8/9/9.5/9.6/9.8/10/10.5/11/20.
- Decor tiles are Images of a `TILE_SHEET` spritesheet (the tileset loaded a second time: adding frames to the tilemap's own
  'tiles' texture makes Phaser read the first frame as the whole tileset image). Each tile sorts by its object's foot
  (`decorRowsBelow`). A baked chunk no longer makes a tilemap: chunk build on the bake 0.15 ms mean (was 0.55).
- Decision: **solids are unchanged.** The design's step 3 also turns tree solidity into trunk footprints, but that is open
  question 3 (it changes how driving through parks feels), so trees still block with their whole tile. `ParkedCars.solidAt` and the
  lamp case in `Car.collides` stay too: a post a few px wide stamped into the grid would slip between the car's 8 probe points, so
  removing the special case needs denser probing first.
- Verified: the rebake (new key) is byte-identical to the step-2 bake (chunks and grid), so nothing standing leaked into the ground.
  `audit-map -- diff 264cb14` vs working tree: 69 places changed, 0 faults added or gone; all are lamps and signs now drawn in front
  of (or behind) tree crowns and each other by their foot, checked by eye on every sheet. verify-racer (baked default): drove with
  no errors; a car placed just north of a flagpole is covered by the flag, just south of it it covers the lamp post (placement was
  setup, not proof). `?world=live` drives without errors; the editor loads.

### Crossings: one zebra per crossing, no round cap (done, 18 Dec)
- The trunk change uncovered `zebra-short` at 2314,3917: three road shapes met where one footway crosses, each made a zebra, and the
  one from the 80 px road that ends 15 px short of the footway set the merged zebra's width, so it ran 6 px onto the cobbled squares.
- Cherry-picked main's 2322a3b ("One zebra per crossing": `joinZebras`, zebras beside bike crossings), which merged the three.
- The cause of the stray zebra: `pathCrossings` measured "on the road" as distance to the centreline, i.e. a capsule with a round cap
  past every end, while every drawn road ends flat. Now: flat ends from the real end cuts, end-to-end shapes joined into one
  carriageway (a path crossing at a joint used to be caught only by the cap), and a crossing must enter and leave over kerbs.
- Map: 7 duplicate bike crossings drawn on top of each other are one; zebras floating mid-junction (3784,1936; 9024,1976), into the
  river (4248,5448), round dead ends (7371,3092; 9915,8476) and bike-crossing squares running along lanes past side-road ends
  (1096,5912; 8424,3040; 9928,5936; 416,7608) are gone; one node zebra added across a cobbled street (5683,9937). Pictures checked.
- Audit: 0 new, 12 gone since the accepted list (783 -> 771, incl. the trunk change), accepted. Rebake + check-freeze: 0 px.
- Left: a stub zebra at the dead end at 3640,9000 (a gravel path running along the road's end cut) is slightly wider; it was there
  before and the audit doesn't count it.

### Step 3, trunk-only trees (done, 18 Dec)
- `treeTrunk(id)` in tiles.ts is the one definition of a trunk: gen-placeholders draws exactly those pixels (11 tree tiles changed,
  4–8 px each: a 1–2 px stub now shows under the 2×2 and 3×3 crowns, the one-tile trees already had theirs) and TrackMap's
  `surfaceAt` answers `tree` only there. Tree decor no longer makes its whole tile solid; steeples and statues still do.
- Car collision probes are a grid over the whole box, at most 2 px apart (`PROBE_STEP`), edges first. A 2 px trunk can't slip
  between probes or get inside the box in one step. The hatchback has ~60 probes instead of 8.
- Verified: `audit-map -- diff 2377609` vs working tree: 489 places changed (the trunk stubs; checked by eye), 4 faults gone
  (`thin-path` at 4856..5107,256: "slivers" of road between tree tiles that only existed because crowns were solid) and
  **1 fault added, not accepted**: `zebra-short` at 2314,3917, a zebra whose end runs into the cobbled square by the tram
  platform; the solid crown of the tree beside it used to hide that from the check. The picture there is unchanged. Needs a
  decision: fix the zebra rule/generator, or accept it as a fault that was always there.
  Rebake + `check-freeze`: 0 px differ. verify-racer: a car placed under a crown (setup) and driven south with the arrow keys
  stops with its nose exactly at the trunk's top edge (y 58.0); reversed and steered round it, it drives through the crown
  freely; no errors.
- Not done yet (rest of the step 3 physics half): lamp/sign posts and parked cars into the grid, then delete the lamp case in
  `Car.collides` and `ParkedCars.solidAt` (now possible, since the probes are dense enough).

## Next (not started; see docs/rendering-redesign.md)
- Rest of step 3: lamp/sign posts and parked cars stamped into the grid, then delete `ParkedCars.solidAt` and the lamp case in
  `Car.collides`.
- Shrink the bake (indexed PNG / re-deflate: 17.5 MB now) and drop the now-unused live objects from baked boot (GroundShapes,
  SurfaceFields, VectorOverlay, BuildingEdges are still constructed).
