# Rendering redesign: progress log

Branch `rendering-redesign` in /Users/alfred/Code/Alfred/the-racer-redesign (separate checkout; the main checkout
has the user's own uncommitted TrackMap.ts change and is left alone). Plan: docs/rendering-redesign.md, steps 0–2.

## State
- [x] Step 0: timing around buildChunk and each decorator (ChunkStats; audit meta.json records `chunkStats`)
- [x] Step 1 (code): src/world/World.ts; TrackMap implements it; Car, People, Cyclists, CarTraffic, Waterway typed against World (typecheck ok). TODO: confirm `npm run audit-map -- diff` is 0 px (the step-0 audit ran while step 1 was being written).
- [ ] Step 2: freeze ground band into baked chunks + surface grid; game reads them (audit diff 0 px)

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
