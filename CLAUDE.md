# The Racer — CLAUDE.md

2D top-down arcade racing game set in central Norrköping, Sweden. Runs in the browser.

## Stack
- **Phaser 4** (v4.2.x) + **Vite** + **TypeScript** (strict). Scripts run with `tsx`.
- `pixelArt: true`, internal resolution **384×288**, `Scale.NONE` + `MAX_ZOOM` (integer zoom, recomputed on resize).
- Cosy Game Boy / Pokémon-style palette, defined once in `src/game/palette.ts`. Reuse it rather than adding
  one-off colours.
- Phaser ships LLM-oriented docs in `node_modules/phaser/skills/*/SKILL.md` (v4 migration, tilemaps, etc.).
  Check them before relying on v3 knowledge.

## Layout
```
scripts/fetch-map.ts        OSM (Overpass) → rotated tile grid → Tiled JSON + data/map-preview.png
scripts/gen-placeholders.ts Writes placeholder PNGs (tileset, car, font) if missing; --force overwrites
scripts/lib/                overpass client, projection/rotation + multipolygon rings, rasterizer, PNG encoder,
                            buildings.ts (OSM tags → building style / storefront; tweak classification here)
data/osm-cache.json         Cached Overpass responses (committed, so builds work offline)
data/osm-extras.json        Second cache, same bbox: entrances, barriers, street furniture, artwork etc. (`extrasQuery`; `-- --refresh-extras`
                            re-queries only this, so the base map and the edit log stay put). Read into `cache.extras`, kept apart from `els`.
public/assets/maps/         Generated norrkoping.json. Don't hand-edit; regenerate it.
public/assets/{tiles,sprites,fonts}/  Placeholder art, meant to be replaced in Aseprite
src/main.ts                 Phaser config; exposes window.game in dev
src/scenes/                 Boot (load + RetroFont), Race (gameplay + HUD), Credits (overlay)
src/game/                   Car physics + vehicles.ts (VehicleSpec per vehicle), TrackMap (chunked rendering), StreetIndex, surfaces, tiles (index
                            contract), palette, font, input
```

## Map pipeline
- Data comes only from **OpenStreetMap via Overpass**. Never use Google Maps (its ToS forbid deriving data). ODbL attribution
  ("© OpenStreetMap contributors") must stay in the HUD corner, the credits scene, index.html and README.
- The frame is derived from the boundary streets: Kungsgatan (W), Södra Promenaden (S), Östra Promenaden (E) and
  Norra Promenaden (N; only the part west of where Östra ends). OSM names are capitalised "Promenaden". Motala ström
  runs diagonally through the northern half of the frame.
- The world is **rotated by the dominant street-grid angle (~15.1°)** so streets are axis-aligned. Projection
  parameters are stored as map properties (`originLat/Lon`, `gridRotationDeg`, `frameMinU/MaxV`, `metresPerTile`),
  so lat/lon → tile conversions can be reproduced later (see `scripts/lib/geo.ts`).
- 16 px tile = 2.25 m (`METRES_PER_TILE`). Road widths are set in metres (`ROAD_WIDTH_M`): 5 tiles for
  primary–tertiary roads, 4 for residential/living/pedestrian streets. A one-way street with a single lane (`lanes=1` or no
  `lanes` tag; not a roundabout ring) is `ONE_LANE_TILES` (3) wide (`roadWidth`), so the cycle paths and footways mapped beside it aren't buried.
  Paint order: paving (default) → green → water → parking/squares → buildings → roads (roads win, which gives bridges).
- Service ways: every `highway=service` way (parking aisles, driveways, alleys, yard lanes; ~200 on the map) is drawn as a road 2 tiles wide (`ROAD_WIDTH_M.service`, `isDrawnRoad` in fetch-map), except `indoor` ones and ones mostly inside a building or car park (`buriedService`; parking aisles only against car parks, since `layoutLot` makes its own aisles and a drawn one costs stalls). Transit streets are still remapped to residential. `service` ways stay out of the grid-angle estimate (counting them moved the rotation 0.012° and shifted the map).
- Straight streets: OSM centrelines wobble by a few decimetres, which made a carriageway step one tile sideways (diagonal kerb
  beside a junction). `straightenLines` (`scripts/lib/straighten.ts`) pulls chains of near-axis segments (connected end to end,
  across ways) onto one line before roads are stroked. A street that drifts more than a tile is straightened piece by piece
  between junctions (the one-tile jog then sits under the crossing street).
- Unpaved ground: `surface=gravel|fine_gravel|compacted|dirt|ground|unpaved|…` (`UNPAVED` in fetch-map). Roads with such a surface are still painted as roads into `ground` but their
  `roadshapes` shape has `kind: gravel`; unpaved footways, paths, bridleways and tracks that aren't bike ways (and not private, bridges or tunnels) become `gravel:way/ID` shapes
  of `GRAVEL_PATH_M` (3 m, or the `width` tag) in the same layer, over open ground only, changing nothing in `ground`. `gravel` is a `Surface` (SURFACES: low grip, rumble; per-vehicle overrides in vehicles.ts),
  cover level 2 in SurfaceField's COVER (above walkway, below lane/cobble/asphalt; not part of the junction closing), texture `T.GRAVEL` (tile 15) with a darker pebble rim instead of a curb in
  VectorOverlay. Tiles under a gravel shape stay paving/grass (`TrackMap.vectorSurface` ignores gravel), so the pixel field decides. Zebra clipping ignores it. Only ~60 shapes exist, almost all park paths.
- Streams: `waterway=stream|canal|ditch|drain` lines (`STREAM_KINDS`; only Lekbäcken in Strömparken today, a culvert section stays dry) are in the extras cache (`way["waterway"…]`, refresh with `-- --refresh-extras`) and drawn as
  water `STREAM_WIDTH_TILES` (1) wide: one small rectangle per segment (own `group`, so bends union), stamped into `ground` and kept as `areashapes` water outlines (`stream/ID#n`). OSM maps the brook 1–2 m from the paths beside it, so samples
  closer than `STREAM_PATH_CLEAR_TILES` to a footway/path/steps are pushed sideways (`steerClear`), except within `STREAM_BRIDGE_REACH_TILES` of a footbridge. A wooden footbridge (`isBoardwalk`) over a stream only stays a `boardwalk` plank deck, flagged `bridge`
  so it is drawn over the water; `crossesWater(w, false)` ignores streams, so wooden bridges over the river/lakes remain stone `walkway` decks. Other paths that cross the stream without a bridge are cut by the water (none do today).
- Paved footways: `highway=footway|path` ways that aren't bike ways, unpaved, bridges, tunnels, crossings or private (~275 on the map; underground only if tagged `tunnel`/`indoor`/`covered`/`location=underground`, a bare `layer=-1` is drawn) are `footway` shapes in `roadshapes` (`FOOTWAY_M` = `GRAVEL_PATH_M`, 3 m, or the `width` tag),
  strips over open ground only (cover level between walkway and gravel, paving surface for physics but its own look: small warm setts from `footTexel` in VectorOverlay, palette `footway*`, no curb, a darker rim), so a path across grass shows and over paving is invisible.
  Like gravel they change nothing in `ground`, are left out of marking clipping and the validation, and `TrackMap.vectorSurface` ignores them (the pixel field decides).
  A footway/path with `bridge` that crosses no water (`crossesWater` in fetch-map; a footbridge over a ditch or slope, e.g. in Strömparken) is one of these strips too, not a `walkway` deck (decks are only drawn over water),
  except wooden ones (`surface=wood`, not bike ways; `isBoardwalk`): those are `boardwalk` shapes (6 on the map), plank decks across the path with a handrail along each edge. Width = the widest gravel path/footway sharing an end node
  (else a gravel path's), and each end snaps to that path's end (`BOARDWALK_SNAP_PX`) so the deck continues it flush; where exactly one path of the same width carries on, deck and path are both cut along the bisector (mitre, `startNormal`/`endNormal`), otherwise the deck ends square.
  `crossesWater` also tests the water outlines (`areaShapes`), so a footbridge over a canal narrower than a tile is a `walkway` deck, not a boardwalk. Level 7 like steps (but also stamps over gravel); `Field.treads` 3 = seam, 4/5 = plank shade.
- Steps: `highway=steps` ways (~30 on the map) are `steps` shapes in `roadshapes` (`STEPS_M` 2 m or the `width` tag; key `steps:way/ID#n`), over open ground only, like footways but drawn with tread stripes:
  `SurfaceField` gives them level 7 (last in `COVER`, but they stamp only over open ground and footways, never over roads, lanes or gravel) and fills `Field.treads` (riser line / lit nosing every 3 px along the flight from its first
  end); `VectorOverlay` paints them with a dark rim. Paving surface for physics; left out of marking clipping and validation. Steps on a bridge over water are drawn as `bridge` decks with treads over the water.
- Bike lanes: `highway=cycleway` ways, `path`/`footway` with `bicycle=designated`, and plain paved `highway=path` ways (`isBikeWay` in
  fetch-map: not `bicycle=no`, foot-only, access-restricted or unpaved) are vector lanes (`BIKE_LANE_MIN_TILES` = 2 wide, or the mapped `width`),
  drawn by the game from their centreline (see `VectorOverlay`/`SurfaceField` below), flush with roads, tinted (`PALETTE.bikeLane`), surface
  `asphalt`. `cycleway=lane` tags on roads are still just the painted dashed marking (`scripts/lib/markings.ts`), not a lane shape.
  Bike paths are drawn on top of the carriageways they overlap, not under them: every stretch that runs alongside a street (within ~30°) with its band overlapping the carriageway gets a `raised` copy in the `lanes` layer
  (`raisedRuns` in fetch-map, samples include the path's exact end point (`samplePolylineWithDir(..., true)`) so a stub reaches its end node; narrower, `RAISED_WIDTH_TILES` 1.5; key `lane:way/ID#n+raisedK`, square-ended; ~75 in the frame; not given to markings or validation). Each run is extended along the path to where it leaves the
  road (at most `RAISED_REACH_PX`, so it runs through a junction and joins the visible path on open ground at both ends); a path that only crosses a street stays under it. The exception is a path that meets a street square-on at a node where another footway/path/cycleway carries on (`continuesAt`): it gets a `raised` stub from the kerb to its end (`raisedStubs`, the street's centreline) so the path visibly continues across. A path that simply stops at a street gets no stub and ends at the kerb. A run end left deep inside a carriageway (a path that ends at a node on the street) is trimmed back toward the kerb (`RAISED_TRIM_PX`), and a short run that still ends there is dropped, so no lane stub ends mid-road. `SurfaceField` step 2b stamps the copy over
  asphalt/cobble and over a junction's road tiles (the `raised` mask lets it be drawn there). Paths keep their OSM line (there is no sideways nudging any more).
  `CyclistTraffic` riders (except rebels) ease sideways onto a lane that starts within `LANE_REACH` px of the road edge (probed per frame
  with `TrackMap.bikeLaneAt`) and back to the kerb line when it ends.
- Tile roads are gone: every road, lane, walkway, bridge and tram deck is a vector shape and the map has no road tiles (`ROAD_*` and `BIKE_LANE*`
  tile ids remain for their art, which `VectorOverlay` samples for textures and curbs, and for the editor). Squares and car parks never paint
  over water.
- Buildings are drawn in 3/4 view: the bottom row is the street-level facade (`lower`), then storeys of `mid` tiles, then the top storey with the eave (`upper`), and the rest is roof.
  Facade rows (2 to `MAX_FACADE_ROWS` = 5) come from `building:levels` (else `height` / 3 m; untagged apartments 3, others 2) via `facadeRows` in
  `scripts/lib/buildings.ts`, capped so a roof row stays where the building is deep enough. fetch-map's `facadeOf(c, r)` gives a tile's place in the facade
  (rows south of it, and the facade height of the building at the southern end of that run); `BuildingEdges` reads the rows off the tiles beside a cut.
  Style comes from `scripts/lib/buildings.ts`. POI nodes put storefront facades on the nearest south-facing facade
  (`STOREFRONT_SEARCH_M`) or outdoor tables. Churches get a steeple decor tile.
  Landmarks matched by `name` in `buildingStyle`: Strykjärnet and Strykbrädan (Industrilandskapet) have their own styles
  (`strykjarnet`, `strykbradan`): yellow plaster, white-framed windows, black roof.
- Building colours: each building gets a wall tint and a roof tint (`wallTintOf`/`roofTintOf` in `scripts/lib/buildings.ts`): OSM `building:colour`/`roof:colour`
  (CSS names or hex, snapped to the nearest tint), then `building:material`/`roof:material`, else a hash of the OSM id (plain houses only, weighted
  plaster colours; civic/church/industrial/commercial stay as drawn unless tagged; landmarks never). Tint 0 = the style's own tiles; tints k > 0 are
  banks of tiles from id 304 (rows 19–38), the same art recoloured in gen-placeholders (`recolour`, `wallColours`, `roofColours`). Names live in
  `WALL_TINTS`/`ROOF_TINTS` (tiles.ts), colours in palette.ts. Use `buildingTile(id)` to decode any building tile id (part, style index, tint) instead of
  range checks; `roofId/upperWallId/lowerWallId/roofDetailId` take the tint as last argument. `BuildingEdges` keeps the neighbours' tints when it redraws cut corners.
- Roof shapes: `roofLookOf` (`scripts/lib/buildings.ts`) gives each building a shape from `roof:shape` (gabled/gambrel, hipped/pyramidal, skillion, flat; domes
  and complex roofs keep the plain texture), else `roof:levels` (0 = flat, 1+ = pitched with dormers), else untagged houses with a footprint at most
  `MAX_PITCHED_DEPTH` tiles wide and churches get a pitched roof by hash (`DEFAULT_GABLED`, `DEFAULT_HIPPED`, `DEFAULT_DORMERS`; tweak there). fetch-map's
  `roofSlopeAt` picks a piece per roof tile: `ROOF_SLOPES` (light = north/west slope, dark = south/east, `ridgeH`/`ridgeV`, `dormer`; `slopeId(v, style, tint)`,
  tiles from the end of the mid-storey tiles, every roof tint included). The ridge runs along the roof's longer side, through the middle of each tile's own run across it
  (L-shaped roofs get a ridge per wing); hipped ridges end in a lit and a shaded tile; a skillion's high edge is a ridge. Flat roofs use the commercial gravel roof.
  Shading is a blend over the tinted style roof (gen-placeholders `roofSlope`). Pitched roofs get no chimney/ridge detail tiles. `BuildingEdges` keeps a roof tile's own piece.
- Underground: `underground()` in fetch-map skips ways with `location=underground`, `parking=underground` or a negative `layer`, unless `location=surface` (two apartment blocks mapped at `layer=-1` below a bridge). Paved footways are only skipped for `tunnel`/`indoor`/`covered`/`location=underground`.
- Entrances (`cache.extras`, `entrance=*` nodes): each one within `ENTRANCE_REACH_TILES` of a south-facing street-level tile gives that tile a door (`entranceAt`); about 50 of the 287 are on
  south walls, the rest are hidden by the 3/4 view. Houses use the `plain` lower facade (windows only) unless the tile has an entrance, or the building has none mapped and the tile hashes
  into `DOOR_SHARE`. Other styles keep their own doors. `STOREFRONTS` (tiles.ts) lists the shopfront facades (night glow).
- Barriers (`cache.extras`, `barrier=*`): fences, walls (incl. retaining and city walls), hedges and guard rails as polylines, bollards and blocks as points, gates as either (layer `barriers`,
  props `kind`, key `barrier:way/ID[#n]`, rule `barrier.osm`). fetch-map walks each line in 2 px steps and keeps only the runs on open ground (paving, grass, platform, bike lane, or a
  square/car park no street crosses): a line over a road, water or a building is cut, so a mapped fence can't block a street. `Barriers` (src/game/Barriers.ts, owned by `TrackMap`) draws them per chunk
  (depth 0.4, flat, under vehicles) and `TrackMap.isSolidAt` also asks `Barriers.solidAt`: a band of 2.5 px either side of a line (hedges 3), circles for bollards (3) and blocks (4); people are blocked
  too. Gates are drawn but never solid (many are access gates across paths and drives). Top speed is under the band width per frame, so point probes don't tunnel except on lag spikes.
- Street furniture (`cache.extras`): benches, bins (`waste_basket`/`waste_disposal`), shelters, bike racks, post boxes, recycling, fountains (+ drinking water), vending machines, charging stations,
  flagpoles, picnic tables and playgrounds (`leisure=playground` nodes: a sandpit with a swing set, solid; `furnitureKind` in fetch-map; layer `furniture`, points with `kind`, `horizontal`, optional `length`/`backrest`, key `furniture:node/ID`, rule `furniture.osm`).
  Only on open ground (same test as barriers), except that a piece just off it snaps to the nearest open pixel within `FURNITURE_SNAP_PX` (10; bus stops 56), things on a bridge deck or its rail (`bridge` shapes and lanes, 4 px margin) stay on it (flagpoles are moved sideways to the deck's outer edge, `toBridgeRail`), art and fountains may stand in water, and flagpoles may stand on road ground (a row stands in a boulevard median). `DEBUG_FURNITURE=1 npm run fetch-map` lists why each remaining piece was dropped (113 of the ~130 are outside the map); areas (bike racks, bench ways, fountains) become their centre, `length` = long side. `horizontal` comes from the nearest platform tiles' run, else the nearest
  street's direction, so benches and shelters lie along them. `Furniture` (src/game/Furniture.ts, owned by `TrackMap`, chunk decorator in RaceScene, depth 0.45) draws each kind as a tiny pixel sprite and
  makes everything but bike racks solid (capsules/circles in `SOLID`, via the `SegmentGrid` shared with `Barriers`). Drawn flat under vehicles, except the parts that stand tall (`TALL` in Furniture.ts: a flagpole's pole, ball and flag) as one sprite per flagpole in the standing band (`drawTops`, decorator in src/world/chunkLayers.ts), so a flag covers a car north of its pole; no night glow yet.
- Entrance stoops: every `entrance=*` node within `ENTRANCE_REACH_TILES` of a wall edge (building tile next to non-building ground, whichever way) becomes an object in layer `entrances`
  (point on the wall edge, `facing` = the side it opens to, `kind` main/staircase/yes, key `entrance:node/ID`, rule `entrance.osm`); dropped when the ground outside isn't open (`openAt`). About 143 on the map
  (118 of the 287 are outside it). `Entrances` (src/game/Entrances.ts, owned by `TrackMap`, chunk decorator in RaceScene, depth 0.36) draws a stoop on the ground outside and, for walls the 3/4 view hides
  (N/E/W), a canopy with a lamp on the roof edge; `main` ones are wider. Each door has a warm night glow (`entrances.glows()` joins `TrackMap.glows`). South doors keep their door tile art (see above).
- Bus stops: `highway=bus_stop` nodes are street furniture of kind `busstop` (blue sign with a bus on a pole, solid post, `name` property for later). OSM puts them on the carriageway, so a node not on open
  ground looks `BUS_STOP_SNAP_PX` for the nearest kerb; ones outside the map are dropped.
- Artwork and memorials: `tourism=artwork` (statue/bust → `statue`, fountain → `fountain`, monument/obelisk → `monument`, else `sculpture`), `historic=memorial` (statue/bust → `statue`, else `stele`) and
  `historic=monument` are furniture kinds too (solid, drawn in `Furniture`: bronze statue on a plinth, three forms of abstract sculpture picked by position hash, stele with plaque, brick tower). They carry
  `name` and `artist` (first artist of `artist_name`). A statue within 3 tiles of a `T.STATUE` tile (Moa Martinson) is `labelOnly`: not drawn or solid, it only supplies the label.
- HUD sign for stops and sights: `Furniture.labelNear` (40 px) gives the top-right sign its text when no tram stop is near: bus stops show their name on an orange sign (`bus`), works of art
  `TITLE - ARTIST` (or the kind in Swedish and the artist when untitled) on a brown one (`art`, like Swedish sight signs). `SignKind`/`SIGN_STYLE` in RaceScene; priority tram stop > label > street.
- House-number plates: entrances with `addr:housenumber` + `addr:street` get a plate above their door (key `plate:node/ID`, `ax` = where across the tile it is centred); buildings without a plated
  entrance get one from their own `addr:*` tags on the street-level facade tile nearest the named street (`PLATE_REACH_TILES`; not at a corner, not on a storefront,
  not churches or landmarks; key `plate:way/ID`). Layer `plates`, point at the top-left of the facade tile, props `text`, `street`, `ax`, rule `plate.housenumber`. Street geometry comes from all `streetShapes`, including ones just off the map.
  `AddressPlates` (src/game/AddressPlates.ts, a chunk decorator in RaceScene) draws a blue plate with the 3×5 font glyphs into a canvas per chunk at depth 0.35.
- Named shops (`src/game/shops.ts`, `SHOPS`): 15 fictional shops along Drottninggatan, each standing in for a real one (its `osm` node sets the spot and the kind of shop; the name and icon are invented). The street runs north–south, so shop fronts face
  east/west and the 3/4 view never shows them; each shop is a decor strip (tileset rows 10–13, `T.SHOP + slot * SHOP_SPAN_MAX + part`)
  along the roof edge facing the street: striped awning plus a sign board with an icon (`SHOP_ICONS`) and the name in the 3×5 font, rotated. `facing` is the
  way the front looks ('E' for shops on the street's west side). fetch-map puts it on the nearest 3–4 roof tiles of one building
  with open ground on that side (`SHOP_SEARCH_TILES`) and warns if it can't; those OSM nodes skip the generic awning. Art is in
  `shopFront` (gen-placeholders). They glow at night (`TrackMap` glows). To add one, append to `SHOPS` (max `SHOP_SLOTS`; name must fit next to the icon: ~8
  chars for span 3, ~12 for span 4; the generator throws if not), then `gen-placeholders -- --force --only=tiles` and `fetch-map`.
- Tree placement (`plant`/`open` in fetch-map): OSM `natural=tree` nodes, `tree_row`s and the random lawn sprinkles only go on open grass/paving, and not under a gravel path, steps, boardwalk or (over grass) footway shape
  (`onPath`, `PATH_TREE_MARGIN_PX`), since those are drawn over `ground` without changing it; trees on sidewalks are fine.
- Shop signs (`shopsigns` layer, rule `shop.sign`): every storefront awning from a shop/restaurant/café/bar POI (about 200) gets a small board over the awning with what the place is in Swedish (`poiLabel` in `scripts/lib/buildings.ts`: RESTAURANG,
  CAFÉ, FRISÖR...; a shorter word from `SHORT_LABELS` when the run of storefront tiles is too narrow, none if nothing fits; never the OSM `name`, unlike the invented names of `SHOPS`). Objects are the top-left of the run's leftmost tile with `width` = run px, props `text`, `facade`.
  `ShopSigns` (src/game/ShopSigns.ts, chunk decorator in RaceScene, depth 0.35) draws them with the 3×5 font (Å/Ä/Ö make the board taller; É is folded to E by `fontSafe`), board colour by facade kind.
- Lindens: trees (nodes and tree rows) within `LINDEN_REACH_M` (14 m) of a Promenaden street (the alleys) get lime-tree decor instead of the
  generic ones: `lindenId(variant, part)` (3 big 2×2 variants in tileset ids 56–63 and 153–156, `T.LINDEN_SMALL` 157 when there's no room),
  variant picked by hash. Art in `lindenBig`/`lindenSmall` (gen-placeholders, palette `linden*`); like every tree, solid only at the trunk (below).
- Statues: not in OSM. `STATUE_SQUARES` in `scripts/fetch-map.ts` lists named squares that get a solid `T.STATUE` decor tile on the open cobble/paving tile nearest their centre (currently Moa Martinssons Plats).
- Trams: `railway=tram` ways go into the `tram` object layer as polylines (props `lines`, `service`, `bridge`,
  `osmId`) and `railway=tram_stop` nodes as points. Platforms (`railway/highway/public_transport=platform`) are a
  ground kind with their own autotile row. Stop-sign decor goes on the nearest platform or sidewalk. Tracks with
  `bridge=yes` get a paving deck over water. `highway=service` streets with rails or bus lanes are drawn as residential streets.
- Bridge railings: every tile in the `bridges` layer gets a decor tile `T.BRIDGE_RAIL + mask` (mask bit = that side faces
  water; rail at the water's edge, posts and balusters reaching in). `fenceBridges()` in `src/editor/edits.ts` builds them
  at the end of `applyEdits`, so decks painted over water in the editor are fenced too. Purely visual: water is already solid.
- Traffic signals: `highway=traffic_signals` nodes only identify signalised junctions (`scripts/lib/signals.ts`: the
  tagged node, or one within 30 m along a road of a junction). Every approach then gets a `signal` sign and a stop line,
  and each marked crossing within reach gets two `ped_signal` heads (smaller). Signs carry `group`/`groups`: parallel
  approaches share a phase group; a crossing runs with the group closest to perpendicular to its road. The game cycles
  them (`signalState`/`pedestrianState` in `src/game/signs.ts`: one 18 s slot per group, green → yellow → red, red +
  yellow before green, all-red gaps; offset per OSM node). Frames come after the other signs; heads glow at night.
  `Crowd` waits at the kerb (state `signal`) and `CyclistTraffic` brakes for red via `TrackMap.stopSignalAhead`; ~12% of
  adults and ~12% of riders (`rebel`, `redRunner`) ignore the lights. The player's vehicle is not stopped.
- Roundabouts: closed rings (`junction=roundabout|circular`) get a `roundabout` flag on their `streets` polylines (one-way, drawn counter-clockwise; even `rebel` cyclists keep to it) and a circle in the `roundabouts` layer (`r` = clear middle in px) that `Crowd` treats as unwalkable.
- The `streets` object layer holds named roads (polylines with `widthPx`) and squares (polygons). `StreetIndex` uses
  it for the HUD street sign.
- Zebra crossings (one per `highway=crossing` node) are de-duplicated in `mergeZebras` (`scripts/lib/markings.ts`): ones that run
  the same way, lie within ~28 px of each other along the road and overlap or nearly touch across it become one crossing
  spanning them all (key of the first, sorted). Near-axis crossings are made exactly axis-aligned. Ends are then snapped to the
  road edge in `applyEdits` (`snapZebras`), and the game clips stripes to road pixels.
- Parking stalls: `amenity=parking` ways (default and `parking=surface`; not multi-storey, underground or street-side) are painted
  asphalt, and `scripts/lib/parking.ts` (`layoutLot`) then packs each with back-to-back double rows of stalls and driving aisles,
  trying both orientations and every offset and keeping the layout with most stalls. Only plain asphalt tiles of the lot that no
  road stroke (`roadStroked`, so parking aisles stay open), bike lane or decor covers are used. Stalls are sized to the car's
  hitbox (`STALL_WIDTH/DEPTH`, `AISLE`), not real bays. Each row is one `slots` marking (back line a→b, `depth`, `pitch`;
  key `slots:way/ID#n`, rule `parking.slots`) drawn by `RoadMarkings`. Lots with fewer than 4 stalls get none.
  Every car park and every asphalt square (`place=square`/pedestrian area that isn't cobble) is also a polygon in the `parking`
  object layer (key `lot:way/ID`, props `status` stalls|skipped|candidate, `why`, `stalls`, `tiles`). The editor's "Parking lots"
  panel lists them with Yes/No buttons; a decision is a `set` edit on layer `parking` with `slots: true|false`. Unlike other edits,
  `fetch-map` reads these *before* laying out stalls (`decisions` in `buildMap`), so a rebuild is needed to repaint; `applyEdits`
  only records the decision as the lot's `slots` property for the editor preview. Default: tagged `parking=surface`/untagged → yes.
- Parked cars (`src/game/ParkedCars.ts`, owned by `TrackMap`, chunk decorator in src/world/chunkLayers.ts, in the standing band, shadow at `SHADOW_DEPTH`): every `slots` row is read at runtime (no map change). Each lot (a 160 px cell of the map)
  gets its own fill level (`FILL_MIN`..`FILL_MAX`), each stall is taken by position hash, the car picks a model (`CAR_MODELS` with `parked: true`, weighted by `share`) and one of its paints, and parks nose-in or nose-out (`NOSE_OUT`) with a little slack in the stall. About 1900 cars.
  Solid for everything as oriented boxes of the model's size (`solidAt`, via `TrackMap.isSolidAt`).
- Pedestrian goals (`Crowd` in src/game/People.ts, `WalkGrid` in src/game/WalkGrid.ts): grown-ups on their own (`independent`: not kids, dogs or followers) walk to a goal: a tram stop (20% by day, they wait there and board) or a spot 80-300 px away picked from the cells they can actually reach (`WalkGrid.wander`: one flood fill, then a random cell in the band, grass only sometimes), arriving, standing 1.5-5 s, then picking another. `WalkGrid` classifies 8 px cells once with `Crowd.walkKind` (static: solid, roundabout, lamp, cobbled carriageway unless a zebra, grass vs firm; cached, cells in unbuilt chunks count as blocked and are not cached; `TrackMap.chunkBuilt`) and runs 4-connected A* in a 81x81-cell window; trams and the night (parks are empty) are live checks. Routes are waypoint lists (`Person.path`); `steer` walks axis by axis, zebra crossings still use the old `cross`/`signal` states and replan from the far kerb. A walker blocked on a cell the grid thought open marks it blocked (`WalkGrid.block`) and replans; boxed-in walkers stroll at random and retry with growing pauses. At most `PLANS_PER_FRAME` (2) routes per frame, ~0.5 ms each. Kids on their own keep wandering at random.
- Car models (`src/game/npc-cars.ts`, `CAR_MODELS`): hatchback, Volvo V70, Volvo XC60, Kia Niro, Tesla Model X, sedan, van (Transporter), large van (Sprinter) and box truck, shared by parked and driving cars. Each has a sprite facing east
  (`public/assets/sprites/npc-<id>.png`, the hatchback is `car.png` at 1.2×; drawn by `drawCarModel` in gen-placeholders from `CAR_LAYOUTS`, so tweak a shape there and run `gen-placeholders -- --force --only=npc-`), a `length`/`width`
  (hitbox = body size × `scale`), `mass`, `speed` (cruise factor), traffic `share`, whether it fits the stalls (`parked`) and a weighted list of `paints` (indices into `CAR_PAINTS`). The sprites use the placeholder colours
  `PALETTE.carBody`/`carDark`; `ensureCarTextures` recolours them into one texture per model and paint (`paintKey`) at load. Add a model: an entry in `CAR_MODELS`, a layout, regenerate.
- Car traffic (`src/game/CarTraffic.ts`, built in RaceScene after `CyclistTraffic`): NPC cars (a model by `share` and one of its paints) on the `streets` network minus pedestrian streets, 10 by day and 4 at night around the camera, spawned
  off-screen at a random point on a street. Right-hand lane (quarter-width offset on two-way streets, centreline on one-way ones and roundabouts), cruise speed by road class (`CRUISE`), the next segment is chosen when one starts so cars slow for sharp turns
  (`SHARP_TURN_SPEED`); a one-way dead end despawns the car. Every car (and every cyclist, see `CyclistTraffic`: rebels get a second planner that ignores one-ways except on roundabouts) has a destination, planned by `RoutePlanner` (src/game/RoutePlanner.ts): a random street node `GOAL_MIN`..`GOAL_MAX` px away, routed once with A* over directed segments (`route`: one-ways, roundabouts and the no-U-turn rule hold; the last segment must have a way on, so nobody is sent into a dead end), kept in the traveller's `plan`/`goal`, and replanned on arrival or after a knock (`rejoin`). Only a traveller with no reachable goal picks random turns, and only a real dead end turns it round. ~0.3 ms per route. Junction nodes come from `NodeSnapper` (src/game/nodes.ts, vertices within 1.5 px are one node; shared with `Router`); `scripts/check-car-graph.ts` reports unlinked street ends (`-- 8 [dead|excluded]`). Streets flagged `noCars` (access destination/delivery/private) end the car network where they start: ~9 street ends are cut off that way and no route leads into them. Cars stop for the player, trams, cyclists, people on crossings, red lights (`stopSignalAhead`) and each other (aligned cars queue; at a crossing the lower `id` goes first, which cannot
  deadlock; a car that waited `PATIENCE` s for another drives through it for `GHOST_TIME` s). They honk ('TUUT!') at a player blocking them. The player is not blocked by them: `collide` tests the player's box against each car (separating axis), pushes the car clear and, above `GENTLE_HIT`, shares the momentum by mass (the player's `MASS`, the car's `model.mass`, restitution `RESTITUTION`):
  the car is `hit` (slides with `vx/vy`, spins `w`, bounces off anything `isSolidAt`, honks), the player loses speed and gets `car.impact` for the shake. A sliding car also hits other cars (`collideCars`: separated by weight, momentum shared, the car it hits is knocked too unless only brushed, so a shove can pass along a queue). A knocked car blocks other cars; after `REST_TIME` still it `rejoin`s the nearest street (removed if none within
  `REJOIN_REACH`). Parked cars are still static walls. `queueAt` makes cyclists queue behind cars going their way
  (`CyclistTraffic.cars`). Night: `CarLights` (`CarTraffic.lights`) → two beams and tail lights (brighter when braking) in `NightLighting.update`'s last parameter.
- Road markings (`scripts/lib/markings.ts`) are drawn by **rules** over the emitted vector shapes (`roadshapes`, `lanes`), not inferred from OSM tags. The old generator (centre lines, lane dividers, stop lines,
  give-way teeth, turn arrows, zebras from `highway=crossing` nodes, `mergeZebras`) was removed; new rules go in that file, each with its own `rule` name and a deterministic `key`. `Marking` types and the game's
  `RoadMarkings` still support all kinds. Parking `slots` come from `scripts/lib/parking.ts`, unchanged. Signs and signals (`signs.ts`, `signals.ts`) are separate and untouched.
  - `pathCrossings` (two rules from one function): where a path ends at a road and another path ends at the same road on the other side (or one path simply runs across it), cyclists or pedestrians cross there. A *contact* is a lane end at a road edge (within `EDGE_SLACK_PX`,
    heading into it), a lane running across, or an end inside the carriageway (OSM splits paths at a crossing node on the road's centreline, e.g. Bråddgatan/Kungsgatan; the contact is where the path entered the road). Two contacts on opposite sides of the same road within `MAX_OFFSET_PX` along it become one crossing; a footway beside a bike path doesn't make a second one (`SAME_ZEBRA_PX`). Only non-bridge asphalt/cobble road shapes; tram decks excluded.
    Roads end flat here as they are drawn (no round cap: `onRoad`/`beyond` test the real end cuts, `startNormal`/`endNormal` on `RuleRoad`), and road shapes that continue each other end to end
    (exactly two ends within `JOINT_PX`, turn under 45°) are one `Carriageway`, so a path crossing at the joint is one crossing; a path counts only if it enters and leaves over a kerb, not round a
    flat end. Each crossing is laid out on and keyed by the shape its middle is on. (`nodeCrossings`' clearance still keeps a round margin round other roads' ends on purpose: without it node
    zebras land on bike lanes where a street ends at a bike path.)
    - `marking.crossing.bike` (paths from the `lanes` layer): a Swedish cykelpassage, two rows of white squares (`BIKE_SQUARE_PX` 5, gap 7) as `line` markings with style `crossing` (polylines), drawn by `RoadMarkings.drawSquares`, which leaves out a square that doesn't fit on the road.
      The crossing's *centreline* is the path's own geometry inside the road: each contact carries `path` (the lane's vertices from the kerb on: all of them for a lane running across, up to its end for an end inside the carriageway such as the two half-lanes OSM splits at a node on the road), and
      `a.path + reverse(b.path)` is the centreline (only two kerb points, i.e. a gap in the path: a straight line square to the road, or along the contacts' directions up to 50° off). The rows are that line offset by ±(width/2 − half a square) (`offsetLine`, mitred), and a solid `raised` lane of the same
      centreline (key `lane:cross:...`, `BIKE_CROSSING_MAX_PX` 24 wide, 3 px over each kerb) is pushed into `raisedLanes`, so the band across the road and the squares come from the same vertices and follow bends together. Key `crossing:bike:<road key>:<lane keys>@<s>#0|1`. About 155 on the map.
    - `marking.zebra.foot` (paved `footway` and `gravel` path shapes): a zebra square to the road (or following the path where the road bends under the crossing, 10–50° off), edge to edge, depth 3 m. Where a bike crossing is at the same spot the zebra is moved along the road beside it (`clearOfBikes`, on the side that keeps it on the road). Key `zebra:foot:...`. About 100 on the map. `snapZebras` (edits.ts) still snaps zebra ends to the road edge.
  - `marking.zebra.node` (`nodeCrossings`): a `highway=crossing` node on a drawn road that no zebra covers within 26 px gets a zebra square to that road at the node (moved along the road until it clears other carriageways, and beside a bike crossing, never on one); `crossing:markings=no` and `crossing=unmarked` are skipped. A node shared by several roads (a junction) only counts for an arm that has a bike crossing within `NODE_BIKE_REACH_PX` of it: pedestrians cross beside the cyclists. About 85 on the map. `DEBUG_ZEBRA=1` logs why a node was skipped. A node zebra that still lies on a bike crossing's band (one bending round a corner, which `clearOfBikes` can't see) is moved along the road up to `NODE_BIKE_SHIFT_PX` (`besideBikes` in `src/game/zebras.ts`), else dropped. Where the path crosses 10–50° off the road's normal at the midpoint (a bend under the crossing), the zebra follows the path's direction instead, centred between the contacts and lengthened by 1/cos so it still reaches both edges. `snapZebras` (edits.ts) still snaps their ends to the road edge.
  - One zebra per crossing (`joinZebras`, run on all zebras at the end): a path over a street drawn as several road shapes (a dual carriageway's halves, a road way ending at the crossing) got one per shape. Zebras that `sameCrossing` (`src/game/zebras.ts`: near-parallel, end to end or overlapping across the road, under 12 px apart along it) links become one, kerb to kerb, keyed by the first key.
- Validation (`scripts/lib/validate.ts`, run at the end of `buildMap`): checks the emitted road and lane shapes against each other before anything is drawn and writes
  `data/map-conflicts.json` (committed). Rule `ends-apart`: where an end of one way's shape sits on an OSM node another way's shape also uses, it must continue the other
  (ends within 2 px, only checked at plain two-way joints; three or more ways meeting hide the ends under the crossing street) or lie inside its carriageway. Straightening, simplifying
  and bridge extension move points independently, which is how two ways stop meeting (flag 36); `weldEnds` (fetch-map) puts the shared end of streets, bike lanes and gravel paths where the way that
  straightening moved furthest put it (roads win over lanes; only at nodes no other drawn way passes through), and `extendBridgeEnds` only extends an end that touches no other
  street or bike way (`deadEnds`; a neighbour continues from the others). `snapLooseEnds` runs a loose street or lane end that stops up to 6 px short of another carriageway on to its edge (only when it approaches it). Rules: `ends-apart` (above),
  `deck-in-water` (a bridge end that touches no other way with water at its centre or a corner and land within 48 px ahead; a pier further out is fine) and `near-miss` (a loose,
  non-bridge end that stops 0.5–6 px short of a carriageway it runs towards). New rules go in `validateShapes`; fix a conflict in the generator, not with another pixel rule in `SurfaceField`.
  The map has 0 conflicts: keep it that way (fetch-map prints the count).
- Forks and lane joins: where a wide street ends at a node and two narrower one-lane carriageways leave it, each leg starts half the width difference to its own side (fork block after `snapLooseEnds` in fetch-map), so the kerb doesn't step in and flare. A bike lane end that stops inside another lane's band
  is moved onto that lane's centreline and cut square (`joined`), so no round cap pokes out.
- Gentle bends at junctions: where exactly one street of the same kind and width carries on from an end at a 3+ way node (turn under ~45°), both ends are mitred along the bisector (`capAt`), not squared,
  so no wedge shows on the outside of the turn (it was a bump in the Aurorerondellen island).
- Asphalt into cobbles: an asphalt street end (no other asphalt street ending at that node) that lies inside the carriageway of a cobbled street not ending there is pulled back to just inside its near edge (fetch-map, before `roadEnds`),
  so the cobbles run through the crossing. `ends-apart` accepts a gap that a third street's carriageway covers (`COVER_MARGIN_PX`).
- Overpass mirrors sometimes return 504 or an HTML "too busy" page. The client falls back across mirrors.
- Output must stay deterministic: the same cache gives the same JSON.

## Rendering
`TrackMap` parses the Tiled JSON itself (loaded with `load.json`, not `tilemapTiledJSON`) and builds small
32×32-tile Phaser tilemaps around the camera on demand. A single ~650×650 tilemap would be ~850k `Tile` objects.

Draw order (src/world/depth.ts): the ground lies flat below 5 (skid marks 5, shadows 6). Everything that stands up is in one band,
`standDepth(footY)` = 10 + footY × 1e-5, sorted by where it touches the ground: the player, NPC cars, trams, cyclists, people, parked
cars, story characters and police, lamp and sign posts, flagpole tops, and every decor tile (trees, lindens, steeples, shop strips,
café tables, tram stop signs, bridge rails), each drawn as an Image of the `TILE_SHEET` spritesheet at the depth of its object's foot
(`decorRowsBelow` in tiles.ts gives the rows of a 2×2 or 3×3 tree below a tile). There are no decor or rails tile layers, and a baked
chunk has no tilemap at all. Speech bubbles are at 12, lighting at 90/91. A single Graphics for many things (dog leads, the cordon
tape) can't sort and sits just under the band; the police light bars sit over it. Use `standDepth` for anything new with height.

`BuildingEdges` (src/game/BuildingEdges.ts) smooths buildings' staircase walls: convex corner tiles that sit on a staircase wall (two
or more 1-tile steps in the same direction; real corners and notches don't qualify) lose the half facing the corner, giving a
45° outline. The 3/4 view is then redone per pixel column around them (16 px above a column's southern edge = lower facade,
next 16 = upper facade, rest roof), so facades slide along the diagonal, with a dark eave line along the cut. Per-chunk canvas
at depth 0.3; where the cut exposes ground it takes the open neighbour tile's texels.
`OMIT_BUILDINGS` in `scripts/fetch-map.ts` drops OSM buildings that block passages open in reality
(the gatehouse between Strykjärnet and Strykbrädan).

`SurfaceField` (src/game/SurfaceField.ts) is the single answer to "what do the vector shapes make of this pixel?": per chunk (built in `TrackMap.buildChunk`, kept on the chunk) one byte per pixel with the cover level, deck, drawn, over-water and road-tile bits, after cover stamping, gap closing, deck growth and island carving. `VectorOverlay` only paints it and `TrackMap.surfaceAt` reads it (`fieldSurface`) for paving/grass/water tiles, so render and physics cannot disagree. It also holds the grass/paving/water outlines' per-pixel kinds (`GroundShapes.compute`, `Field.ground`): `GroundShapes.paint` draws them and `groundSurface` gives physics the same shoreline, and a pixel of a water tile that those kinds call land is a `shore` pixel roads may cover. Terrain's per-pixel deck shading goes through `surfaceAt` too, so the chunk is registered (field included) before the chunk decorators run. Add new pixel rules there, not in any consumer.

`GroundShapes` (src/game/GroundShapes.ts) draws the grass/paving/water boundary from the OSM outlines (layer `areashapes`: one polygon per
ring, `group` = the OSM element, even-odd) instead of the tile staircase: per chunk the polygons are scanline-rasterised, and in tiles where
two of the three kinds meet each pixel takes the kind the polygons say (water over grass over paving), but only a kind a neighbouring tile
has and only within `BAND` px of it, so tile-level decisions not from the polygons (carved sidewalks, bridge decks) survive. Tiles with
water are redrawn whole, with the stone quay edge and its shadow along north-facing shores. Per-chunk canvas at depth 0.26.
`fetch-map` also tidies the data: building outlines lose 1-tile spikes and gain 1-tile dents fill-ins, tiny road components are
removed, and small asphalt patches inside cobble squares become cobble.

`VectorOverlay` (src/game/VectorOverlay.ts) draws roads and bike lanes as vectors. Tiles can only make a staircase of an oblique
street, and mixing tile and vector runs of one way gave mismatched ends and chevrons, so fetch-map writes every non-bridge road and bike way
(after straightening; bike ways also simplified, `splitOblique` = whole way) as a centreline polyline with `widthPx` to the `roadshapes` layer
(`kind` asphalt/cobble; keys `road:way/ID#n`, rule `road.vector`; `flatStart`/`flatEnd` on every end: no street ends in a half-circle. Dead ends and junction ends are cut square to the street, a bend or a surface change between two streets is a mitre along the bisector, and a fork's legs are cut along the other surface's end line; the cut normals are `startNx/Ny`/`endNx/Ny`) or
the `lanes` layer (`lane:way/ID#n`, rule `bikelane.vector`). Cells where a road crosses water without a `bridge` tag stay tile roads.
Pedestrian bridges (footway/path with `bridge`, not bike lanes) are drawn too (`WALKWAY_TILES` wide) as `walkway` vector shapes (paving texture, drawn only over water, rails at the
edges, `TrackMap.surfaceAt` says paving on them). `EDITS_FILE=path npm run fetch-map` builds with another edit log. The four 2 Oct `paint` edits
(hand-painted bridge sidewalks) were removed from `data/edits/log.jsonl` for this (still in git history).
Bike paths: a path whose centreline runs through a building opens the building tiles along it (passage); a path that squeezes past a
wall or the quay stays drivable within 10 px of its centreline (`ShapeIndex.laneCoreAt`, used by `TrackMap.surfaceAt`), because the tile
grid is coarser than the path. Dead-end streets and lanes end square (`flatStart`/`flatEnd`); tile bridges and tile lanes are square-ended too.
Squares and car parks (`place=square`, pedestrian areas, `amenity=parking`) are vector areas too: their outlines go to the `squareshapes`
layer (`kind` asphalt/cobble via `type`, rings of one `group` filled even-odd, rule `area.square`/`area.parking`), the cells are still
painted into `ground` (so stalls, lots and tidying work on tiles) but emit the paving/grass under them (`vecArea`), and the overlay fills the
polygons per pixel into the same coverage as the roads (same curb, flush with roads; `ShapeIndex` areas answer `kindAt`). Parking stalls only
use cells whose corners are inside the lot polygon (`free` in fetch-map). Every bridge (road, bike way, footway, tram deck: anything with `bridge`) is a vector deck flagged `bridge` (a tile deck met the vector road at each end in a seam), and a segregated shared path on a bridge also gets a walkway deck beside its lane, on the side away from the carriageway: the water
tiles under them stay water (`wasWater`, the `bridges` layer and `fenceBridges` don't see them), the overlay draws the deck over
water pixels with a railing along the edge (`RAIL` bands), `ShapeIndex.bridgeAt` makes `TrackMap.surfaceAt` return asphalt there while
`baseSurfaceAt` still says water (boats pass under: `Waterway`), and `RaceScene.bridgeMask` adds their cells for the terrain. Road cells are still painted into `ground` (so all later generator steps see a road, trees and lamps stay off),
but where that covers paving, grass or a building the emitted tile is the paving/grass underneath (`vecRoad`, `laneVector`). Each chunk strokes the
shapes per pixel (depth 0.27) over open ground only, closes concave gaps narrower than 2 × `CLOSE_RADIUS` px between road shapes (rounds junction
corners, removes slivers between approach roads), and puts a curb on edges that don't meet a road tile or another shape; asphalt wins over
cobble over lane. Physics asks the same `ShapeIndex` (src/game/ShapeIndex.ts): `TrackMap.surfaceAt` (asphalt/cobble on a shape), `bikeLaneAt`;
zebra clipping (`RoadMarkings`), `snapZebra` and the generator's marking clipping test it too. A cobble street never overwrites asphalt cells
(it stops flush against the road). This is the pattern for other oblique features: emit geometry, rasterise at pixel resolution in the game.
Pedestrian refuges (`crossing:island=yes` on a drawn road): two blunt paving islands in the middle of the carriageway, one either side of the crossing's gap (`REFUGE_*` constants in fetch-map; key `island:node/ID#a|b`, rule `crossing.island`),
in the same `islands` layer. Skipped on bridges, narrow roads, junctions (shortened near them), beside tram rails, outside the map, and over roads drawn from tiles (the overlay only carves vector roads). They are solid for everything (`TrackMap.isSolidAt` asks `inIsland`, so the gap at the zebra is the way through) and paving for `surfaceAt`.
Road islands (layer `islands`, rule `road.island`/`crossing.island`): the overlay carves them out of the road coverage after the gap closing (so the curb runs along them), `ShapeIndex.inIsland` makes them
paving for physics, and markings are not painted on them. The generator no longer makes roundabout splitter islands (removed; they gave duplicates where arms sit close together, see git history).

`TramNetwork` draws rails per chunk into a CanvasTexture with Bresenham lines (offset ±gauge/2 from the
centreline, mitred), via `TrackMap.chunkOverlay`. `TrackMap.destroy()` frees those textures and runs on scene
shutdown. Restarting without it fails on duplicate texture keys. `railTiles` reduces grip (`withRails`).

## Baked world (rendering redesign, in progress)
Plan in `docs/rendering-redesign.md`, state in `docs/redesign-progress.md`. Gameplay asks the map through `World` (src/world/World.ts:
`surfaceAt`, `groundAt`, `isSolidAt`, `bikeLaneAt`, `onRailsAt`, `cobbleCarriagewayAt`, `readyAt`, lamps, signals); TrackMap implements it.
`npm run bake` captures what the live renderer draws below depth 5 (ground tiles, GroundShapes, VectorOverlay, BuildingEdges and every
decorator added with `flat: true`, plus the Kaktus bed) as one PNG per 512 px chunk, and `surfaceAt` per pixel as a `SurfaceGrid`
(src/world/SurfaceGrid.ts: 16 px cells, uniform or a 256-byte block), into `public/world/` (not in git, ~100 s). On a bake TrackMap shows
those pictures and reads the grid instead of building the flat layers per chunk (chunk build ~0.7 ms instead of ~60 ms).
- The bake is automatic. Its `meta.json` carries `key`, a fingerprint of its inputs (`bakeKey` in scripts/world/inputs.ts: `public/assets`,
  every source file reachable by imports from TrackMap.ts, src/world/chunkLayers.ts and the freeze page, main.ts, Phaser's version). The
  `baked-world` plugin in vite.config.ts answers 404 for a stale bake's meta.json in dev, so the game draws live, and bakes in the background
  (at startup, when a page boots on a stale bake, after an editor rebuild; the next page load is baked). `npm run build` bakes first if
  needed (`bake -- --if-stale`) and fails on a stale bake; `RACER_BAKE=off` turns background bakes off and builds a live-only game. The
  verify/audit server sets it, so drives and audit renders never share the machine with a bake.
- The game uses a fresh bake by default (`fetchBaked` in BootScene). `?world=live` draws live; `?world=baked` logs an error if there is none.
  Audit renders and the bake itself always use `?world=live`.
- Anything that draws into the ground picture must be reachable from those entry files, or a change to it won't rebake. Chunk decorators
  are registered in src/world/chunkLayers.ts for this reason, not in RaceScene.
- `npm run check-freeze` compares the baked game with a live `.audit/work` render, pixel for pixel; it must report 0. Chunk build timings:
  `track.buildStats` (ChunkStats), also stored in every audit render's `meta.json`.

## Tile indices are a contract
`src/game/tiles.ts` is imported by both the generator scripts and the game. Road tile id = base + 4-bit mask
(N=1, E=2, S=4, W=8). Tileset tiles carry a `surface` property, and `TrackMap` reads it first (so Tiled edits work)
and falls back to `surfaceOfTileId`.

## Night mode
`NightLighting` (src/game/Lighting.ts) keeps two DynamicTextures the size of the screen plus a margin: `lightmap`
(ambient fill plus ADD-stamped light shapes, drawn MULTIPLY over the world) and `glowmap` (black plus ADD-stamped bulbs,
drawn ADD). Both are world-anchored at last frame's camera position, because camera follow only settles during
render. Lights come from `TrackMap.lamps` (the `lights` layer) and `TrackMap.glows` (storefront facades and ~40% of
upper windows), queried via `PointIndex`. In v4, DynamicTexture draws are buffered: call `render()`.
Lamp posts are sprites per chunk in the standing band, and solid via a small circle-vs-box test in `Car.collides` (the 8 probes
alone would miss a post this thin).

## Map editor and edit log
- `editor.html` + `src/editor/` is dev-only (excluded from `npm run build`). It talks to a Vite middleware in
  `vite.config.ts`: `GET/POST /__editor/edits` reads or appends `data/edits/log.jsonl`, and `POST /__editor/rebuild`
  runs fetch-map.
- Every generated lamp, sign and marking carries provenance properties: `key` (stable while its OSM source is
  stable, e.g. `lamp:way/123#7`, `zebra:way/1:node/2`), `rule` (generator logic, e.g. `sign.speed.change`) and
  `osm` (space-separated `way/…`/`node/…`). Keep keys unique and deterministic when changing generators,
  because edits target them.
- `src/editor/edits.ts` is the single edit model and `applyEdits()` implementation, shared by fetch-map (applied
  to the Tiled JSON right before it's written) and the editor (preview). Positions are lat/lon via `mapGeo(map)`.
  Added objects get key `edit:<id>`.
- Buildings in the editor (layer `buildings`, key `building:way/ID`, rule `building.osm`): every building is a polygon (its OSM outline) with props `style`, `wallTint`/`roofTint` (as generated), `floors`, `roofShape`, `dormers` and
  `cells` (the tiles it ended up with, run-length text, `encodeCells`/`parseCells` in edits.ts). Edits: `set` with `wall`/`roof` (tint indices) re-tints the finished tiles in `applyEdits` (`retintBuildingTile`), so colours preview live;
  `set` with `floors`/`roofShape`/`dormers`, op `reshape` (`cells.add/remove`, tile middles as lat/lon) and op `remove` are read by fetch-map from the log (`buildingEdits`, after the spike/dent tidying and before facades are laid out), so they need Rebuild.
- OSM inspector: `GET /__editor/osm` (vite.config.ts) serves the raw cache; `src/editor/OsmOverlay.ts` projects it, draws it by category over the map and lists the elements (with tags) under the cursor, plus the tile id there.
- Zebras placed or moved by hand (`hand` in `applyEdits`) move off a bike crossing (`handZebrasBesideBikes`; the 2 Oct ones predate bike crossings) and then replace generated zebras they cover (`dropCoveredZebras`, same `sameCrossing` test), so an edit that replaced generated zebras keeps working when their keys change. `snapZebra` steps across gaps between road shapes narrower than 2 × `CLOSE_RADIUS` (the overlay fills those).
- The log is for analysis as well as replay. Each edit stores `reason`, optional `note`, and a `source` snapshot
  (rule/osm/type). Don't drop those fields.

## Flags (dev only)
In `npm run dev`, F in the race drops a flag at the car and Shift+F also asks for a note and kind (bug / change here).
`src/game/Flags.ts` POSTs it to the `/__editor/flag` middleware, which appends to `data/flags/flags.jsonl` (position px and
lat/lon, street, surface, vehicle, heading, speed, night, `kind`, `note`, `status: open|done`) and writes a screenshot
`data/flags/<id>.png`. Open flags show as gold pins in the world. To work through them: read the jsonl, view the
screenshots, fix, then set `status` to `done` (add the commit).

## Map audit (use it for every map change)
`npm run audit-map` (`scripts/audit/`) draws the whole city the way the game does (no cars, people or HUD), in its own headless Chrome and write-guarded Vite server, and looks for faults in the result. Output is in `.audit/` (ignored by git).
- **Before committing anything that changes the map** (fetch-map, `scripts/lib/`, SurfaceField/VectorOverlay/GroundShapes/BuildingEdges, tiles, edits): run `npm run audit-map -- diff` (HEAD against the working tree). It lists every place that looks
  different, with before/after pictures in `.audit/diff/index.html`, and exits 1 if faults were added. Look at the pictures: a change outside what you meant to change is a regression, also when no check names it. A fix that only holds at the flagged spot isn't done.
- `npm run audit-map` compares with the accepted faults in `data/map-audit.json` (committed; exit 1 on new ones); after a change that removes faults run `-- accept` and commit the file, so the number only goes down. Never accept new faults to get past the check.
- `-- at X,Y [radius]` renders only around a spot (seconds), `-- recheck` runs the checks on the last render (for work on the checks), `-- sample N [seed]` names random squares to review by eye, `-- diff A B` compares any two commits.
- `page.js` runs in the game page and returns picture + surface + cover level per pixel; `checks.ts` holds the rules (`RULES` = order of importance) and works offline on those; `report.ts` draws the sheets. Rendering is deterministic: two renders of one version are identical, so every difference is real.
- A fault the user reports that the audit did not find is a gap in the checks: add or sharpen a rule in `checks.ts`, confirm it finds the spot before the fix and not after, and see how many other places it finds.
- The checks don't judge whether something matches reality (a missing path, a wrong shape): that still needs OSM and eyes.

## Audio
`GameAudio` (src/game/GameAudio.ts, created in RaceScene except in attract mode; currently switched off with `AUDIO_ENABLED = false` in RaceScene, the "M MUTE" line is gone from the help text and must be restored with it) is all synthesised on Phaser's own `AudioContext` (`scene.sound.context`), no sound files: an engine voice per vehicle id (`ENGINES`: two
oscillators through a low-pass, pitch follows speed and throttle; the bike has none), looped-noise road sound by surface label (`ROAD`: cobble rumble, gravel crunch, rail rattle; wobbles with speed), tyre squeal from `car.slip`/handbrake,
noise thuds for `car.impact` and curb `car.bump`, the tram bell while `trams.bell`, NPC horns (`CarTraffic.onHonk`, quieter with distance to the player) and a faint city bed. M mutes (stored in localStorage `racer-muted`).
Nothing plays until the context is running (the first key press). Add new sounds as small `tone`/`thud` calls there rather than adding audio files.

## Story engine (src/story/)
The storyline (plan in `docs/storyline-implementation-plan.md`) runs on a small engine; chapters are data. Opt-in for now: on the title screen S starts a new story, L continues a saved one, Enter is still the free drive (`registry.story` = `new`|`continue`).
- `state.ts` `StoryState`: chapter, weekday/time of day, flags, money, trust per group, memories, `path`, `cityStage`, running mission + step. Plain data, autosaved to localStorage `racer-story` (versioned; bad data → ignored). No Phaser, so `npm run test-story` (scripts/test-story.ts) covers it.
- `missions.ts`: a `Mission` is a list of `Step`s (`goTo`, `say`, `choose`, `card`, `paper`, `wait`, `fade`, `bars`, `look`, `effect`; `if`/`unless` flag guards) run by `MissionRunner` through the `StoryHost` interface. A reload resumes at the start of the saved step. Add missions to `chapters/index.ts` (`chapters/ch1.ts` is the only chapter so far; `CHOICES` and `CARDS` in text.ts are empty until a chapter needs them).
- `text.ts`: all story text (Swedish, keyed: `DIALOGUE`, `CHOICES`, `GOALS`, `CARDS`, `PAPERS`). Missions never carry text. The 3x5 font is uppercase only with no quotes or semicolons (test-story checks this). Characters: MICKE, STEFAN, VIKTOR, ANNA, ERIC (the doc's Profeten: the nickname stays out of the game text until it is clear he is the antagonist; test-story fails if it appears before then, remove the check when that chapter is written).
- `places.ts`: `PLACES` by lat/lon (`latLonToPx` turns them into px); in-game names are fictional. Add the place before a mission uses it; test-story checks every reference.
- `StoryDirector` (created in RaceScene when `registry.story` is set) implements `StoryHost` and owns the UI in `ui/`: `DialogueBox` (typewriter, pages, 2–3 option choice; Enter/E/Space, Up/Down), `Cinematics` (letterbox, camera fades, text cards, camera look), `Newspaper` (P re-reads the latest), `ObjectiveHud` (bottom bar, ring at the target, edge arrow). `director.locked` is true while a step is running that takes over the screen; RaceScene then feeds the car idle input. Phaser 4: camera `pan` wants an easing function (`Phaser.Math.Easing.Sine.InOut`), not a name string.
- Newspaper (`ui/Newspaper.ts`, issues in `PAPERS`): laid out as a front page: masthead with issue number and price, date and weather strip, a wide middle column of headlines (the first can carry a `picture`, a texture key, with a `caption`: `story-gullolle`, the missing statue with a red question mark, drawn by `drawGullOlle` in gen-placeholders and meant to be redrawn in Aseprite) and a narrow column of small `Notice`s on each side. Notices (`Notice`: title on a dark strip with an `icon` from the `story-icons` sheet, `ICON` in text.ts, drawn by `drawStoryIcons`; `boxed` = a framed ad) fill both side columns and two more run along the foot of the middle column (`bottom`); the left column ends in a small crossword. The second headline sits in bold strips under the first article, beside the picture. Notices can seed later chapters (the Parken match, the returpunkt, Kulturnatten, the roadworks along the Promenader that turn out to be the landing pads).
- Dialogue styles: a line with `who` is spoken (bright white border, name tag, left-aligned white text); a line without is narration (blue-grey border and text, centred, short rules top and bottom, no name tag). Choice prompts use the spoken look.
- Speaker names: Micke does not know his name until he gets into the van and sees the delivery order on the seat with "Förare: Micke" at the top (`orders` step → `ui/DeliveryList.ts`, `ORDERS` in text.ts; Stefan never says it). The name tag over `MICKE` lines reads `UNKNOWN_NAME` (OKÄND MAN I GULT) until the story flag `knows.name`, which a dialogue line sets with `setFlag` (the narration `ch1.name` right after the list); `ch1.wake` clears the flag at its start so a replay is consistent. `DialogueBox.nameOf`/`onFlag` are wired by the director.
- Cutscene steps: `track` (the camera follows a character or extra until the next `focus`/`follow`), `focus` (camera to a place or character, 0 ms = at once), `follow` (camera back to the van), `npc` (spawn/pose/remove a named character via `StoryNpcs`: `prone` = the back-view frame turned on its side, `stand` gets up with a tween), `call` (a ringing phone, `ui/Phone.ts`, answered with Enter, then the dialogue), `sound` (`buzz` = ear ringing), `flashVan` (with the key fob chirps), `walk` (any named character or extra walks/runs to a place, `wait: false` to go on meanwhile), `extra` (an anonymous adult or dog), `bark`, `prop` (a flat thing on the ground: the newspaper), `zoom`, `crowd` (`quiet` empties the city via `Crowd.population`), `fade` (a black veil in `Cinematics`, not a camera fade, so cards and dialogue stay above it). Every step except `goTo` and `wait` with `free: true` locks the player. UI depths: HUD 98–100, veil 118, bars 119, card 120, dialogue 122, paper 123, phone 125.
- `Mission.start` = where the van stands when the mission starts or resumes (`StoryDirector.startOf`, read by RaceScene before it builds the car); `Mission.checkpoints` = which steps a reload may resume at (a cutscene lists only its first step and the one after it, since its set-up is in earlier steps).
- Named characters are rows of `story-people.png` (`STORY_LOOKS` in people-sheet.ts, drawn by `drawStoryPeople`: Micke yellow jacket, Stefan, Viktor, Anna, Eric). `StoryAudio` (story one-shots on Phaser's AudioContext: ear buzz, phone ring) runs even though `GameAudio` is off; M mutes (same `racer-muted` key).
- Chapter 1 so far (`chapters/ch1.ts`, mission `ch1.wake`): fade in from black at zoom 2 on a person walking a dog on a lead across the lawn, the camera walking along with them (`track`), which slides Micke, lying in the bed, into view; the dog barks, the owner (speaker `HUNDÄGAREN`) scolds it in the dialogue box; after the second line the owner and dog hurry off while the camera pans and zooms in on Micke (`focus` with `zoom`); he gets up, then "Aj!" and the ear buzz (zoom 3); zoom out, letterbox, he walks a few steps and trips over a newspaper (`prop`), reads it; a call from an unknown number (Stefan; Micke finds only the car key); the van's lights blink, he runs to it and gets in, and the clipboard with the day's deliveries shows him his name; then a placeholder goTo Rådhuset. Clues set: `clue.buzz`, `clue.number`, `clue.pocket`. The `zoom` step scales screen-fixed objects with the camera, so the race HUD (depth 98–100) is hidden while zoomed in, and `DialogueBox.sync` counter-scales the dialogue box so it stays put (letterbox, card, paper and phone are not zoom-safe: don't show them while zoomed).
- Kaktusplanteringen (`src/game/Landmarks.ts`, `kaktusbed.ts`): the half-moon flowerbed is one sprite (`kaktusbed.png`, drawn by `drawKaktusBed` in scripts/lib/cacti.ts from the plant sprites of `cacti.png`: agaves, barrel cacti, rosettes, houseleeks; palette `cactus*`) laid on the ground at depth 0.5, anchored on the middle of the OSM outline's flat north edge. `TrackMap` owns it: the generator's tree in the bed is cleared from the decor layer, and every opaque pixel is solid (`TrackMap.isSolidAt`). Regenerate with `gen-placeholders -- --force --only=kaktusbed`.
- Timed delivery runs: `goTo` with `seconds` is a run. `MissionRunner.run` gives `{left, total}`; the host gets `runBegin`/`runEnd`/`runFailed(reason, done)` (`time` when the clock hits 0, `wrecked` via `runner.fail('wrecked')` when health is 0; the runner locks the player and ignores arrival while the host resets, then restarts the step). `StoryDirector` keeps `health` (100 at each run start): `damage(time, impact, people)` (called from RaceScene after traffic.update) takes `(impact-10)*0.1` % for a crash above 25 px/s and 6 % per person or cyclist knocked, with a 350 ms cooldown. `Car.condition` = 0.6 + 0.4 * health/100 scales top speed and acceleration. `ui/RunHud.ts` (top centre, replaces the clock while a run is on): countdown (blinks red in the last 10 s) over a 10-segment health bar (green, gold below 60, red and blinking below 30). A failed run fades out, shows the `run.late`/`run.wrecked` card, puts the van back where the leg began and fades in. The first leg (`ch1.wake` step 46, still the Rådhuset placeholder) has a 150 s clock.
- Deliveries (ch1.wake, `LEGS` in chapters/ch1.ts): five timed `goTo` legs, each as three steps: `dress radhuset-police` (so a reload at any leg finds the scenery), the `goTo`, and an `orders` step with `checked: n, delivered: true` (checkpoints at each `dress`). The delivery list (`DeliveryList.open` options `checked`/`tick`) shows done stops ticked and struck through, pops the new tick in with a rising two-note sound (`StoryAudio.delivered`), blinks the next stop on a gold marker and keeps ENTER hidden and ignored for 1.7 s so it can be read; the next leg's clock starts when the list closes. After the fifth it says ALLA LEVERERADE. Stops, in order: `stadsbiblioteket` (the plaza at its main entrance, OSM `entrance=main`, on the south side), `kanelsnurran` (Drottninggatan), `strykjarnet` (the cobbled lane on the building's east side, by Arbetets museum's main entrance), `byggbjornen` (Drottninggatan, just south of the Rådhuset), `tidningshuset` (Gamla torget, a fictional newspaper office). The shortest way to the library does not pass the Rådhuset, so the cordon is first seen on the way to Byggbjörnen (legs 1 and 4 both carry the `see` trigger); each is a drivable spot found with `surfaceAt`, radius 36. Clocks are 90/70/80/80/80 s, a guess to tune. `dress` steps switch `Dressings` (src/story/Dressings.ts) sets on and off: `radhuset-police` = blue/white tape on posts round the Rådhuset's bounding box (from its OSM outline), ten solid police cars (a V70 recoloured with `ensurePaint`, flashing lamps; solid through `TrackMap.extraSolid`) and eight officers (story look `polis`) patrolling the sides. A `goTo` can carry `see: {id, key}`: the first time that dressing is in view (`Dressings.inView`, its bounds against the camera view less 64 px) the runner stops the clock, locks the player and plays the dialogue (`ch1.police`, Micke on the theft in the paper), once per game (flag `seen.<id>`); leg 1 uses it for the cordon. Dev: `window.story.tpLL(lat, lon)` teleports the van.
- GPS (`src/story/Router.ts`, tested in test-story): `Router` builds a graph from the `streets` layer (everything but pedestrian/footway/steps/path/cycleway and `noCars`; one-way and roundabouts respected; nodes are shared polyline vertices like `CarTraffic`'s links) and `guide(pos, heading, goal)` runs Dijkstra from the nearest street segment (the end the van faces is preferred; a van facing away gets "Gör en laglig u-sväng") to the goal's nearest segment, then describes the next manoeuvre: turns are measured over 40 px of road either side of a junction (streets bend gradually), a turn counts above 32° (20° where the street changes name) and is worded by counting the side streets passed on that side ("Ta nästa gata till vänster: Nygatan", "Ta andra gatan till höger"); roundabouts give "I rondellen, ta andra avfarten mot X"; beyond 300 m it just says "Följ <street>" with the distance to the turn; within about 6 m of the goal "Du är framme". `StoryDirector` asks every 250 ms while a goal is set and nothing is locked; `ObjectiveHud` draws one panel at the bottom, the goal bar on top and the blue GPS bar (pictogram `drawTurnIcon`, text, distance) right under it, both as wide as the wider one and inside one gold frame (`layoutPanel`); without a GPS line the goal bar sits on the bottom row alone. Dev: `window.story.guide()` and `window.story.route()`.
- Dev: on the title screen D starts a new story with the opening skipped (mission `ch1.wake` step 46, name known); backtick toggles a state readout; `window.story` has `jump(missionId, step?)`, `flag`, `money`, `stage`, `tp(placeId)`, `places()`, `reset()`.

## Gameplay conventions
- Hand-rolled physics, no Arcade/Matter. In `Car.ts` velocity is split into forward and lateral parts, and the lateral
  part decays by `exp(-grip·dt)`. Speeds are px/s (≈ km/h).
- Vehicles (`src/game/vehicles.ts`): hatchback, budbil (the courier firm's yellow van, `FIRMBIL`), electric car, Folkabuss, EPA-traktor, bicycle, scooter, boat. The budbil is Micke's vehicle in story mode (the title screen sets `registry.vehicle`; V is off in the story). Its `brokenLampSprite` (`firmbil-broken`) shows a smashed left rear lamp, driven by `Car.setBrokenLamp` from the story flag `lamp.broken` (set in a new game, cleared when the lamp is replaced in ch. 2); `NightLighting` leaves that tail light dark. Sprites come from `drawFirmVan` in gen-placeholders (`--force --only=firmbil`). `VehicleSpec` holds all tuning, the hitbox
  size, skid wheels and per-surface overrides. V cycles vehicles; the choice lives in `registry.vehicle`. The bike can
  fall (`crashImpact`, and `railTrap` for shallow tram-rail crossings, tested exactly via `TramNetwork.railCrossed`).
- Trees are solid only at their trunk: `treeTrunk(id)` (tiles.ts) gives the trunk pixels per tile, gen-placeholders draws exactly them
  (a stub at the foot of each crown) and `TrackMap.surfaceAt` says `tree` (solid) there and nowhere else, so cars and people pass under
  crowns and the standing band draws the crown over whatever is north of the trunk. Change a trunk in `treeTrunk`, then
  `gen-placeholders -- --force --only=tiles`.
- Collision: a grid of probe points over the vehicle's rotated box (`halfLength`/`halfWidth`), at most `PROBE_STEP` (2) px apart, edges
  first, is tested against `TrackMap.isSolidAt`, so nothing solid 2 px wide (a trunk) can end up inside the box. Movement is
  resolved per axis (slides along walls). Rotation is rejected if it would overlap.
- Sprite rotation snaps to 32 directions for a crisp retro look. Physics heading is continuous.

## Phaser 4 gotchas found so far
- `RetroFont.Parse` returns the whole cache entry `{data, texture, frame}`, despite its typings. Pass it straight to
  `cache.bitmapFont.add`.
- `TilemapGPULayer` (`createLayer(..., true)`) rendered as a flat colour covering everything in 4.2.1. Use normal
  `TilemapLayer`s (culling keeps them cheap).
- A hidden browser tab pauses the game loop. When testing headlessly, call `game.step(t, dt)` manually.

## Commands
- `npm run dev`, `npm run build`, `npm run typecheck`
- `npm run fetch-map` (`-- --refresh` re-queries Overpass), `npm run gen-placeholders` (`-- --force`)
- `npm run bake` (`-- --if-stale` skips a fresh bake), `npm run check-freeze`

## Working style
- Small steps, commit as you go.
- Always commit after adding a new feature (once it works and typechecks), so each feature is its own commit.
- Don't add physics engines or heavy deps without a reason.
