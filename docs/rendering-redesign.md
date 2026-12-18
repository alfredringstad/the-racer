# Rendering redesign: draw the city once

Status: proposal (17 Dec 2026). Nothing is implemented. This document comes out of a design arena: two independent
candidate designs were compared, one was chosen as the base and the best parts of the other were added to it (see
"How this was decided" at the end).

## The idea

Today the world exists twice: as 16 px tiles and as vector shapes. The two are reconciled pixel by pixel, one chunk at a
time, at runtime. Almost every quirk comes from one of four root causes:

- (a) two representations of the same world;
- (b) tiles turn every angle into a staircase;
- (c) each road is a separately stroked centreline, so every join needs its own geometry fix;
- (d) per-chunk runtime rasterisation, so answers depend on which chunks are built and where the chunk borders are.

The new pipeline:

1. `fetch-map` emits **vector features only**: a street graph with shared node ids, area and building outlines, wall
   features, props and marking intents, all keyed for edits.
2. A build-time **bake** (Node, deterministic, whole map at once) paints them into **one global 1 px material raster**.
   Every pixel rule runs once, on that raster: priority painting, junction rounding, sliver removal, decks, facades,
   roofs, kerbs and markings. There are no chunk margins.
3. The bake writes two products **from the same array**: the **picture** (512 px chunk PNGs) and the **material grid**
   (one byte per pixel, compressed).
4. At runtime the game does no geometry work. It streams chunk images, answers `world.materialAt(x, y)` with two
   typed-array reads, and draws everything that has height as one y-sorted sprite band.

What you see and what you drive on cannot disagree, because one function wrote both.

## Requirement changes

| # | Change | Why | What is lost |
|---|---|---|---|
| R1 | **The 16 px tile grid stops being the ground truth, and the tile-id contract goes with it.** Tiles survive only as art: material swatches, facade strips and edge ramps. | Root causes (a) and (b). | Opening the map in Tiled. Autotile art (road masks, diagonal tiles, bridge-rail masks): kerbs, quays and rails become edge profiles. |
| R2 | **Buildings are polygons (their real OSM outlines), not tiles.** | 36–39 % of wall length is more than 2–3° off-axis even after the rotation. Every one of those walls is a staircase today. That is where BuildingEdges and the 447 `facade-no-roof` faults come from. | Today's hand-placed per-tile facades. The 20 tint banks become a palette remap at bake time. |
| R3 | **Keep the compressed 3/4 view: the facade is drawn inside the footprint, worked out per pixel column.** No overhang. | Nothing a building draws leaves its footprint, so buildings never need depth sorting and the picture equals the hitbox. | True extrusion, with roofs overhanging the street to the north. It would look more "3D", but it hides streets and cars and needs per-pixel depth. |
| R4 | **Keep the 15.1° world rotation.** | 40–57 % of road and wall length is within 1–2° of an axis after rotation, so those edges stay crisp pixel lines. Rotation is a projection, not a source of quirks. | Nothing. |
| R5 | **Rasterise at build time, globally, instead of per chunk at runtime.** | Root cause (d): no margins, no seams, no answers that depend on chunk state, no hitches. | Art and map changes need a re-bake, about 10–40 s for the whole map. |
| R6 | **Physics at 1 px everywhere, at all times.** Trees, posts and furniture collide with their footprints. | Render equals physics by construction. NPCs and WalkGrid see the same world as the player. | It changes how it feels to drive past trees: a car can pass under a crown, north of the trunk. |
| R7 | **Everything flat and static is baked into the picture. Everything with height is a y-sorted sprite.** | This removes about 10 decorator canvases per chunk and the "one depth per canvas" workarounds. | Toggling flat decorations at runtime. Story `Dressings` stay runtime sprites and dynamic solids. |
| R8 | **Split the outputs.** `features.json` (source of truth and edit target) is committed. The bake output goes in `.cache/world/<input-hash>/`, is not committed, and is built by `npm run bake` (a Vite plugin runs it in dev and build). | 441 chunk PNGs would bloat git history on every map change, and they are reproducible. | A build step becomes mandatory. |

## Architecture

### Pipeline and owners

```
OSM cache ─fetch-map─▶ features.json (committed) ─bake(+edit log, +art)─▶ .cache/world/<hash>/
                       graph, areas, buildings,                          world.json     runtime data (graph, props, markings, glows)
                       props, marking intents                            materials.bin  material grid
                                                                         chunks/cx_cy.png  the picture
```

| State | Single owner | Read by |
|---|---|---|
| Node positions, way topology, widths, classes | `WorldGraph` in features.json (fetch-map) | bake (road shapes), Router, CarTraffic, RoutePlanner, Cyclists, StreetIndex |
| Area and building outlines, wall features | features.json | bake |
| What material each pixel is | the bake's global raster → `materials.bin` | `World` (physics, AI, story, audit) |
| What each pixel looks like | the bake's `picture()` → chunk PNGs | `GroundView`, editor, audit |
| Final marking geometry (snapped zebras, stalls) | bake → world.json | Crowd, CarTraffic, editor |
| Props (trees, lamps, signs, furniture, parked cars) | features.json (position, kind); the bake stamps their solid footprint into the raster | `PropView` |
| Glow points (windows, shops, doors) | bake, emitted while it paints facades | `NightLighting` |
| What a material means (surface, solid, walkable, paint priority, edge profile) | `src/world/materials.ts` | bake and runtime both import it |

Two rules follow from this table. Only the bake rasterises. Only the generator moves geometry, and it does so by moving
**nodes**, never copies of ways.

### Shared types (`src/world/`, no Phaser; imported by scripts and the game)

```ts
// src/world/materials.ts: the only table of ground kinds
export const enum M {
  None, Paving, Grass, Water, Platform, SquareAsphalt, SquareCobble, Parking, Footway, Gravel,
  Steps, Boardwalk, Lane, Cobble, Asphalt, Island, Building, Barrier, Hedge, Solid,
}
export interface MaterialSpec { surface: Surface; solid: boolean; walk: 0 | 1 | 2; paint: number; swatch: string }
export const MATERIALS: Record<M, MaterialSpec>;
/** Grid byte: bits 0–4 material, bit 5 DECK (over water), bit 6 CROSSING (zebra or bike crossing), bit 7 RAIL. */
export const DECK = 32, CROSSING = 64, RAIL = 128;

// src/world/features.ts: the committed generator output and the edit target
interface Provenance { key: string; rule: string; osm: string }       // keys unchanged: 'lamp:way/9#7', 'building:way/88598838'
export interface WorldGraph { nodes: { id: number; x: number; y: number }[]; ways: GraphWay[] }
export interface GraphWay extends Provenance {
  nodes: number[]; material: M; widthPx: number; cls: RoadClass; name?: string;
  bridge?: boolean; oneway?: boolean; roundabout?: boolean; noCars?: boolean;
  alongside?: boolean;          // a bike or foot way running inside a carriageway: paints over it (replaces raised copies)
  tram?: { lines: string[] };
}
export interface AreaFeature extends Provenance { material: M; rings: Pt[][] }            // even-odd
export interface BuildingFeature extends Provenance {
  rings: Pt[][]; style: Style; wallTint: number; roofTint: number; floors: number;
  roof: 'flat' | 'gabled' | 'hipped' | 'skillion' | 'plain'; dormers: boolean; walls: WallFeature[];
}
export interface WallFeature { ring: number; edge: number; u0: number; u1: number; kind: 'door' | 'storefront' | 'plate' | 'shopsign' | 'shop'; text?: string }
export interface PropFeature extends Provenance { kind: PropKind; x: number; y: number; facing?: number; variant?: number }
export interface MarkingIntent extends Provenance { kind: 'zebra' | 'bikeCrossing' | 'line' | 'stopLine' | 'slots'; at: Pt; dir: Pt; path?: Pt[] }
export interface Features { meta: MapMeta; graph: WorldGraph; areas: AreaFeature[]; buildings: BuildingFeature[]; props: PropFeature[]; markings: MarkingIntent[]; lots: AreaFeature[] }
```

### fetch-map: OSM → features only

- **Kept, as operations on nodes:** classification (`buildings.ts`, road kinds, bike ways, footways, steps, boardwalks, POIs,
  tints), `straighten(graph)` (a 0.3 m wobble is still a 2 px kink on a long kerb), `snapLooseEnds(graph)` (inserts a
  node into the way the loose end approaches), and `extendBridges(graph, water)` (only for a bridge that really dead-ends
  in water).
- **Can no longer happen:** shared ends share a node, so they cannot come apart. `weldEnds` and `ends-apart` have nothing
  left to do.
- **No longer written:** tile layers, `vecRoad`/`laneVector`/`vecArea`, flat-end flags, cut normals, raised copies, stubs,
  trims.
- **Storefronts and doors** become `WallFeature`s, positioned along a building edge. Nobody searches for south-facing
  tiles any more.

### The bake (`scripts/world/bake/`, Node, worker_threads for the picture)

```ts
export function bake(f: Features, edits: Edit[], art: ArtSheet): BakeOutput;

function roadShapes(g: WorldGraph): Shape[];                              // arms + junction hulls
function paintMaterials(f: Features, shapes: Shape[]): { mat: Uint8Array; bid: Uint16Array };
function closeCarriageways(mat: Uint8Array): void;                        // one global closing, r ≈ 7 px
function removeSlivers(mat: Uint8Array): Merge[];                         // opening + small-component merge per class, logged
function layoutLots(mat: Uint8Array, lots: AreaFeature[], decisions: LotDecisions): Stall[];
function snapMarkings(mat: Uint8Array, m: MarkingIntent[]): Marking[];    // a zebra = the road run along its line
function bakeProps(mat: Uint8Array, props: PropFeature[]): Prop[];        // stamps solid footprints; snaps props off roads
function picture(r: Rasters, f: Features, art: ArtSheet, rect: Rect): { rgba: Uint8ClampedArray; glows: Glow[] };
function encodeGrid(mat: Uint8Array): { cells: Uint32Array; blocks: Uint8Array };
```

- **One rule for every road join.**
  - Each way is cut back from each junction node (degree ≥ 3, or a change of width or material) by
    `max(half-width of the other arms) / sin(min arm angle)`, capped.
  - Arms are buffered with butt caps, and the junction is the convex hull of the arms' cut lines.
  - The junction's material comes from the through street (two arms of one way, or a continuing name), else from the
    highest class.
  - This one rule replaces `capAt` mitres, flat ends and cut normals, fork-leg offsets (the hull of one wide cut and two
    narrow ones *is* the taper), the gentle-bend rule and the asphalt-into-cobble pull-back.
- **Painting.**
  - Scanline fill at pixel centres, in `paint` priority: water < grass < squares < footway < gravel < building < lane <
    cobble < asphalt < steps/boardwalk < island < barrier/solid.
  - A road pixel painted over `Water` gets `DECK`. Over the exact OSM water polygon, that *is* the bridge deck: no deck
    growth and no shoreline wedges.
  - An `alongside` lane outranks the carriageway. A crossing lane does not; its marking supplies the `CROSSING` band.
- **Global morphology.**
  - One closing of carriageways for the whole map: measured at 2.4 s in Node.
  - A sliver pass per class at the audit's own thresholds; every merge is logged, so nothing disappears silently.
  - The audit's `thin-*` and `patch` rules become postconditions of the bake.
- **Buildings in perspective along any wall** (replaces BuildingEdges, `facadeOf`, `roofSlopeAt`):
  - For a building pixel, let `s` be the distance south to the first pixel that is not `Building`, read from the final
    raster, so passages and abutting buildings are handled.
  - The pixel is facade when `s < Hcol`: storey `⌊s/16⌋`, row `s mod 16`, column `u` along the polygon edge under the
    foot point. That gives correct foreshortening on oblique walls, and window rows follow the wall.
  - `H = min(floors × 16, P25(column depth) − 8)`. Each column is capped so that it keeps at least
    `max(ROOF_MIN, ROOF_SHARE × depth)` of roof (taken from candidate 2: `ROOF_SHARE` ≈ 0.4–0.5 is tuned on art). A facade
    with no roof above it cannot occur.
  - Roofs are shaded by the nearest footprint edge shifted north by `H`: lit when it faces N/W, dark when S/E, a ridge
    where two edges tie. For any polygon that is the hipped straight-skeleton roof. Gabled roofs use only the long sides
    of the oriented box, so the ridge follows the building's own axis, not the world grid. Flat roofs get gravel and a
    parapet.
  - Wall features are drawn at their `u` ranges. Window texels marked lit in an emissive art mask become glow points
    (hashed to 40 %), so a glowing window is always a painted one.
- **Picture.**
  - Each pixel is its material's swatch, sampled world-anchored, then passed through **one edge-profile table**
    `EDGE[(inside, outsideClass)] = { width, ramp, lit }`. That table covers kerbs, quay wall and shadow, deck railings,
    gravel and footway rims, the platform's tactile edge and hedges.
  - Then markings, tram rails, stalls, stoops, barrier art and the Kaktus bed are drawn.
  - `picture()` reads the global rasters, so a chunk is a crop, not a computation with margins.

### Runtime

```ts
export class World {                                  // the query half of today's TrackMap; no Phaser
  static async load(base: string): Promise<World>;
  readonly graph: WorldGraph; readonly markings: Marking[];
  readonly props: PointIndex<Prop>; readonly lamps: PointIndex<Lamp>; readonly signs: PointIndex<SignPost>; readonly glows: PointIndex<Glow>;
  materialAt(x: number, y: number): M;                // 16 px cell: uniform byte, or index into a 256-byte block
  surfaceAt(x: number, y: number): Surface;           // MATERIALS[m].surface (the deck when DECK is set)
  waterAt(x: number, y: number): boolean;             // Water or DECK: boats pass under bridges
  isSolidAt(x: number, y: number): boolean;           // MATERIALS[m].solid || dynamic.solidAt
  walkKindAt(x: number, y: number): 0 | 1 | 2;
  bikeLaneAt(x: number, y: number): boolean;
  onRailsAt(x: number, y: number): boolean;           // RAIL bit, per pixel
  readonly dynamic: DynamicSolids;                    // story cordon cars only
}
export class GroundView { update(view: Rect): void; invalidate(r: Rect): void; destroy(): void }  // one Image per chunk, async decode, LRU of 16
export class PropView   { update(view: Rect, t: number): void; destroy(): void }                  // pooled sprites, signal heads animate
```

- **Depth.**
  - 0: ground chunk images. 5: skid marks. 6: shadows.
  - `10 + footY × 1e-5` for **everything with height**: player, NPC cars, trams, cyclists, people, parked cars, trees,
    lamps, signs, flagpoles, steeples.
  - 12: speech bubbles. 90/91: lightmap/glowmap. 98 and up: HUD and story UI.
  - Buildings need no depth, because nothing is ever inside their footprint.
- **Night.** `NightLighting` is unchanged, fed by `world.lamps` and the baked `world.glows`.
- **Consumers.**
  - `Car` makes 8 probes against `isSolidAt`/`surfaceAt`. The lamp-post special case goes, because posts are solid discs
    in the raster.
  - `WalkGrid` uses `walkKindAt` plus live trams and night, with no `chunkBuilt`.
  - CarTraffic, RoutePlanner, the GPS Router and StreetIndex read `world.graph` with explicit node ids, so `NodeSnapper`
    goes.
  - Story `goTo` spots work anywhere on the map.
- **Editor.**
  - It loads `World`, `GroundView` and `PropView` exactly like the game, so there is no separate decorator set.
  - `applyEdits(features, log)` runs at the start of the bake. Keys, `reason`, `note` and `source` are kept, and the
    existing log entries are converted once.
  - Building reshapes, floors and parking decisions need only a re-bake, not a fetch-map rebuild.
- **Audit.**
  - It runs in Node on the bake products, with no headless Chrome for map checks.
  - `diff A B` bakes both versions (cached by input hash), skips chunks with identical hashes and diffs the rest.
  - "Draws the city the way the game does" holds by construction.

## Quirk accounting

| Today | Verdict |
|---|---|
| Tiles vs shapes (`vecRoad`, `laneVector`, `vecArea`, `wasWater`, `ROAD_TILE`, tile-road fallback, `laneCoreAt`) | **Impossible**: there are no tiles |
| `surfaceAt` depends on chunk state; the `chunkBuilt` bug; WalkGrid's "unbuilt = blocked" | **Impossible**: the whole grid is loaded at boot |
| Chunk margins and seams (shop signs clipped, quay fallback) | **Impossible**: a chunk is a crop |
| Render ≠ physics (BuildingEdges triangles, tree = solid tile, markings' own ShapeIndex, `false-road` 8, `false-water` 12) | **Impossible**: one array |
| Deck growth, shoreline wedges, GroundShapes `BAND`, `fenceBridges` | **Impossible**: exact water polygon, `DECK` on paint, rails from the edge table |
| BuildingEdges, staircase walls, spike/dent tidying, `facade-no-roof` 447 | **Impossible**: polygons, column rule, roof share |
| `weldEnds`, `ends-apart` | **Impossible**: shared nodes |
| `zebra-short` 53, `snapZebras` | **Impossible**: a zebra is the road run along its line |
| Poles sorted against the player only; Furniture "tops" canvas; one depth per canvas | **Impossible**: one y-sorted band |
| Gap closing per chunk | **Simpler**: one global closing |
| Mitres, flat ends, cut normals, fork offsets, gentle bends, asphalt into cobble | **Simpler**: one junction-hull rule |
| Raised-lane copies, stubs, trims | **Simpler**: an `alongside` flag plus paint priority (deciding what counts as alongside stays) |
| `thin-path` 75, `thin-grass` 35, `thin-water` 34, `patch` 45 | **Impossible above the thresholds**: they become bake asserts |
| `object-in-road` 68 | **Simpler**: snapped against the final raster; deliberate cases stay |
| `straighten`, `snapLooseEnds`, `path-gap` 7, `zebra-double` 20, `OMIT_BUILDINGS`, `road-into-building` 1 | **Stays**: these are data and semantics, not rendering |

**New quirks this design brings:**
- Junction hulls will misjudge some dual-carriageway or very skewed junctions, so expect a short tuning list.
- Facades on oblique walls are sheared (window rows step 1 px every few columns), which needs an art review.
- Every art change needs a re-bake.
- Sliver thresholds can eat a real narrow feature (the 1-tile Lekbäcken must be whitelisted), so the bake logs every merge.
- A build step becomes mandatory.

**Guard against patches growing back** (from candidate 2):
- A new rule must be either a whole-map raster operation or a graph operation, with a name, logging, and a postcondition
  the bake asserts.
- A rule keyed to one place goes in the edit log, not in code.

## Numbers

All measured on today's map and audit renders unless marked as an estimate.

| | Today | New |
|---|---|---|
| Work when a chunk comes into view | Synchronous in `update`: ~20 per-pixel passes and ~11 canvas fills and uploads | async fetch and decode, one 1 MB upload (≈1 ms), 20–60 pooled sprites |
| Ground GPU and canvas memory | ~10 × 1 MB canvases per chunk × 9–25 live chunks (estimated 70–500 MB) | 16 textures = **16 MB** |
| Surface lookup | string key, Map lookup, ShapeIndex | 2 typed-array reads |
| Material grid | n/a | **≈10.5 MB RAM** (92 % of 16 px cells are a single material), **0.3 MB brotli** |
| Download | 7 MB JSON up front | world.json ≈2–3 MB; pictures ≈8–10 MB in all, streamed at ~20–25 KB per chunk |
| Bake | n/a | global closing 2.4 s, deflate ~15 s for the map; **~25–40 s single-threaded, ~10 s on 4 workers** (estimate); peak ≈0.8 GB |

## Migration

Each step typechecks, passes verify-racer and is checked with `npm run audit-map -- diff`. The bar: fault counts never
go up, and the diff changes only what the step means to change.

0. **Measure.** Add timing around `buildChunk` and each decorator, and count live canvases. This is the baseline the
   redesign must beat. Deletes nothing.
1. **The `World` query facade.**
   - `surfaceAt`, `isSolidAt`, `walkKindAt`, `waterAt`, `bikeLaneAt` and `onRailsAt` are still implemented by TrackMap
     underneath.
   - Car, People/WalkGrid, CarTraffic, Cyclists, Waterway, story and the editor all go through it.
   - Audit diff: 0 px.
2. **Freeze today's look into baked products** (from candidate 2).
   - The audit page already renders every square of the city and reads `surfaceAt` per pixel. A `bake:freeze` mode
     captures only the **ground band** (objects at depth < 5) as chunk PNGs, and `surfaceAt` as the material grid.
   - The capture must be split by depth. Today the audit picture also includes decor trees, lamp and sign Images, and
     parked cars, so those stay live objects in this step.
   - The game switches to `GroundView` and `World` on the grid.
   - Verify: the audit diff is pixel-identical.
   - Removed from the game bundle: SurfaceField, VectorOverlay, GroundShapes, BuildingEdges and the flat decorators
     (they still run inside the freeze page), the per-chunk build path, `chunkBuilt` and WalkGrid's unbuilt rule.
   - **This step alone removes the hitches and the chunk-state answers**, before any geometry changes.
3. **Props as y-sorted sprites.**
   - Trees, lamps, signs, signal heads, flagpoles and parked cars move to `PropView`, with their solids as footprints.
   - Deleted: the decor and rails tile layers, the pole re-depthing, the Furniture tops canvas, `ParkedCars.solidAt`,
     and the lamp case in `Car.collides`.
   - The diff shows only the new tree solidity.
4. **The Node bake for ground and areas.**
   - `src/world/materials.ts`, `fillPoly`, the edge table, and water/grass/paving/squares/parking from OSM rings.
     Roads and buildings still come from the frozen layer, composited.
   - Expect `thin-water`, `false-water` and `thin-grass` to drop.
   - From here the audit renders new commits from the bake and old commits from the freeze output, in the same frame
     format.
5. **Buildings as polygons.**
   - The column rule, skeleton roofs, wall features and glow points.
   - Expect `facade-no-roof` to go from 447 to 0. Every building changes, so review by eye with `-- sample 40`.
   - Deleted: building tile ids and tint banks, `facadeOf`, `roofSlopeAt`, the storefront tile search, spike/dent
     tidying, BuildingEdges, AddressPlates and ShopSigns.
   - Do an art spike on the three most oblique blocks along Motala ström first.
6. **fetch-map emits `features.json`**: the graph with shared nodes, junction hulls, `alongside`, the global closing and
   the sliver pass.
   - Deleted: `weldEnds`, `capAt`, fork offsets, the asphalt pull-back, raised copies, stubs and trims, flat ends and
     normals, `vecRoad`/`laneVector`/`vecArea`, the Tiled JSON, most of `tiles.ts`, `NodeSnapper`, `ends-apart`.
   - **The riskiest step:** review the junction diffs by eye.
7. **Flat decorations into the bake**: markings with raster-snapped zebras, `layoutLot` after the raster, tram rails and
   `RAIL`, barriers and hedges as materials, furniture footprints, stoops, the Kaktus bed.
   - Deleted: RoadMarkings, Barriers and SegmentGrid, Furniture's flat canvas, Entrances drawing, TramNetwork drawing,
     `snapZebras`, `chunkDecorators`.
   - Expect `zebra-short` to drop to 0.
8. **The editor and the audit on the new path**: re-bake from the dev server, `GroundView.invalidate`, and a Node-only
   audit.
   - Deleted: the freeze page, the Chrome half of the audit's render, and the editor's decorator wiring.

Steps 0–3 are cheap and fix the runtime half. Steps 4–7 fix the generator half.

## Open questions for you

1. **Buildings change look** (R2/R3): real outlines, sheared facades on angled walls, ridges along each building's own
   axis, no overhang. OK?
2. **A build step** (R8): `npm run bake`, ~10–40 s, run automatically, with output not in git. OK?
3. **Trees collide with their trunk only** (R6): this changes driving through parks and along the Promenaden. Wanted?
4. **Art pipeline**: swatches, facade strips with a lit-window mask, roof swatches and edge ramps replace tiles. Does
   anyone use Tiled on the map?
5. **`cityStage`**: should the story's changes to the city (roadworks, landing pads) be baked variants of a few chunks
   (cheap here) or runtime overlay sprites?
6. **Optional realism later**: taller buildings behind lower ones showing their upper storeys, `area:highway` polygons
   where they are mapped, and a separate deck layer so boats pass under bridges.

## How this was decided

- **Runners.** A design arena with three runners was planned (Fable, Opus and the session model), all given the same
  brief.
  - **Dropout:** the Fable run failed (usage credits).
  - **Cross-judge:** skipped. The configured judge pool has only Claude models, the same vendor as the parent.
- **Convergence.** The two remaining candidates came out almost the same, which is strong agreement. Both chose:
  - vector features plus a whole-map build-time bake into one 1 px raster that yields both picture and physics;
  - polygon buildings in an in-footprint 3/4 view with a roof guarantee;
  - the rotation kept, flat statics baked, one y-sorted band for things with height;
  - a `World` facade as migration step 1.
- **Base: candidate 3**, scored on the rubric of quirk elimination, angled fidelity, runtime, migration, capabilities kept
  and simplicity. It runs pixel rules on a global raster, the domain this game already works in. Candidate 2 instead
  builds a Clipper2 polygon partition (vector booleans, offsets and closing), which adds a library and its own class of
  edge cases (needle slivers, offsets that are robust only in integer space) and moves every morphological rule into
  vector space. Candidate 3 also has the smaller runtime API (`MATERIALS` + `materialAt`), the single edge-profile table,
  measured numbers (closing time, uniform-cell share, compression) and keeps the bake output out of git.
- **Grafts from candidate 2:**
  - the "freeze today's renderer as the first baker" migration step, which gives the runtime win with a pixel-identical
    diff before any geometry changes;
  - the roof-share cap on wall height (candidate 3 alone kept only 4 px of roof);
  - the rule that new fixes must be whole-map raster or graph operations with asserted postconditions.
- **Rejected from candidate 2:** the Clipper2 partition (reasons above), committing baked images, and the CellCode
  combination table (bit flags on one material enum say the same with less).
- **Verification.**
  - **Checked:** the freeze step against `scripts/audit/page.js:37-43`. The audit picture includes all of a chunk's
    objects (decor trees, lamps, signs, parked cars), so the freeze capture must keep only the ground band. Step 2 says
    so.
  - **Accepted from the candidates' scratch measurements, not re-run:** 92 % uniform cells, 2.4 s closing, chunk sizes.
  - **Not verified (estimates):** bake time and today's memory use. Step 0 exists to measure them.
