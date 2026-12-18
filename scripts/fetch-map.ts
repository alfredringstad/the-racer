// Builds the game map of central Norrköping from OpenStreetMap data.
//
//   npm run fetch-map               # use data/osm-cache.json if present, else query Overpass
//   npm run fetch-map -- --refresh  # re-query Overpass and overwrite the cache
//   npm run fetch-map -- --refresh-extras  # re-query only the extras cache (data/osm-extras.json)
//
// Pipeline: Overpass (boundary streets → frame, then all features in the frame) →
// project to metres → rotate so the street grid is axis-aligned → rasterize to a
// tile grid → autotile → write a Tiled-compatible JSON map (+ a small preview PNG).
//
// Map data © OpenStreetMap contributors, available under the ODbL.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { overpass, type LatLon, type OsmElement, type OsmNode, type OverpassResponse, type OsmWay } from './lib/overpass';
import { buildingStyle, hasOutdoorSeating, POI_QUERY, poiFacade, poiLabel, roofTintOf, wallTintOf, facadeRows, roofLookOf, type RoofShape } from './lib/buildings';
import { SHOPS, shopOfTileId, shopTileId } from '../src/game/shops';
import { joinZebras, nodeCrossings, pathCrossings, type Marking } from './lib/markings';
import { layoutLot } from './lib/parking';
import { buildSigns, type Sign } from './lib/signs';
import { applyEdits, encodeCells, parseEditLog, type Edit } from '../src/editor/edits';
import { signFrame } from '../src/game/signs';
import { buildTramRoutes } from './lib/tram-routes';
import { validateShapes } from './lib/validate';
import { dominantGridAngle, Projection, relationRings, type Vec } from './lib/geo';
import { straightenLines } from './lib/straighten';
import { simplifyLine } from './lib/simplify';
import { ShapeIndex } from '../src/game/ShapeIndex';
import { fillRings, Grid, samplePolyline, samplePolylineWithDir, strokeLine } from './lib/raster';
import { Img } from './lib/png';
import { lindenId, LINDEN_VARIANTS, diagRoadId, E, N, S, T, TILE_COUNT, TILE_SIZE, TILESET_COLUMNS, TILESET_ROWS, W, lowerWallId, midWallId, slopeId, type RoofSlope, roofDetailId, roofId, surfaceOfTileId, isBikeLaneId, tileName, upperWallId, BUILDING_STYLES, FACADES, buildingTile, isRoofPart, MAX_FACADE_ROWS, ROOF_TINTS, WALL_TINTS, libId, type BuildingStyle, type Facade } from '../src/game/tiles';
import { PALETTE, ROOF_TINT_COLOURS, WALL_TINT_COLOURS } from '../src/game/palette';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_FILE = resolve(ROOT, 'data/osm-cache.json');
/** Second Overpass cache (same bounding box) for street furniture, barriers, entrances and the like, so adding a feature type doesn't re-download the base data. */
const EXTRAS_FILE = resolve(ROOT, 'data/osm-extras.json');
const MAP_FILE = resolve(ROOT, 'public/assets/maps/norrkoping.json');
const PREVIEW_FILE = resolve(ROOT, 'data/map-preview.png');
/** Map-editor corrections, one JSON edit per line. */
/** The edit log; `EDITS_FILE=path` builds the map with another log (e.g. to see what the edits change). */
const EDITS_FILE = process.env.EDITS_FILE ? resolve(process.env.EDITS_FILE) : resolve(ROOT, 'data/edits/log.jsonl');
const readEdits = (): Edit[] => (existsSync(EDITS_FILE) ? parseEditLog(readFileSync(EDITS_FILE, 'utf8')) : []);

/** Metres per 16px tile. The car sprite is 16px, so this also sets how big streets feel. */
const METRES_PER_TILE = 2.25;
/** Extra space around the four boundary streets, in metres. */
const MARGIN_M = 30;

/** Rough search area used only to find the four boundary streets. */
const SEARCH_BBOX = { s: 58.575, w: 16.15, n: 58.605, e: 16.22 };
const BOUNDARY = {
  west: 'Kungsgatan',
  south: 'Södra Promenaden',
  east: 'Östra Promenaden',
  north: 'Norra Promenaden',
};

/** Drivable road width in metres, by highway=* value (wider than reality). Anything missing isn't rasterized. */
const ROAD_WIDTH_M: Record<string, number> = {
  motorway: 11.25,
  trunk: 11.25,
  primary: 11.25,
  secondary: 11.25,
  tertiary: 11.25,
  motorway_link: 9,
  trunk_link: 9,
  primary_link: 9,
  secondary_link: 9,
  tertiary_link: 9,
  residential: 9,
  unclassified: 9,
  living_street: 9,
  pedestrian: 9,
  /** Every `service` way (parking aisles, driveways, alleys, yard lanes), 2 tiles; see `isDrawnRoad` and `buriedService` for the ones left out. */
  service: 4.5,
};
const ROAD_WIDTH: Record<string, number> = Object.fromEntries(
  Object.entries(ROAD_WIDTH_M).map(([k, m]) => [k, Math.max(2, Math.round(m / METRES_PER_TILE))]),
);
/**
 * Width (tiles) of a road: the width of its class, but a one-way street with a single lane (`lanes=1`, or no `lanes` tag at all: not a roundabout ring) is only that lane
 * wide, so the cycle paths and footways mapped beside it are not buried under the carriageway.
 */
const ONE_LANE_TILES = 3;
const roadWidth = (tags: Record<string, string>): number => {
  const base = ROAD_WIDTH[tags.highway];
  const oneway = tags.oneway === 'yes' || tags.oneway === '1' || tags.oneway === 'true';
  return oneway && (tags.lanes === '1' || tags.lanes === undefined) && !tags.junction && base > ONE_LANE_TILES ? ONE_LANE_TILES : base;
};
/** Main roads (spawn candidates) are at least this many tiles wide. */
const MAIN_ROAD_TILES = ROAD_WIDTH.secondary;
/** Sidewalk width (tiles) kept along each side of Drottninggatan. */
const DROTTNING_SIDEWALK_TILES = 1;
/** Surfaces that rule a path out as a bike lane (a track through the park, not a paved cycle path). */
const UNPAVED = new Set(['ground', 'dirt', 'earth', 'grass', 'sand', 'mud', 'gravel', 'fine_gravel', 'compacted', 'unpaved']);
/**
 * Bike lanes come from cycleways, from paths/footways where bicycles are designated (segregated or shared), and from plain
 * paths, which are shared with bikes unless tagged otherwise (no bicycle=no/dismount, no access restriction, not a
 * foot-only path, not unpaved).
 */
const isBikeWay = (w: OsmElement) => {
  const t = w.tags ?? {};
  if (t.highway === 'cycleway') return true;
  if (t.highway !== 'path' && t.highway !== 'footway') return false;
  if (t.bicycle === 'designated') return true;
  if (t.highway !== 'path' || t.bicycle || t.foot === 'designated' || t.access === 'no' || t.access === 'private' || UNPAVED.has(t.surface ?? '')) return false;
  return true;
};
/** Separate cycleways (highway=cycleway) are laid as bike lanes at least this wide (tiles); a mapped `width` can make them wider. */
const BIKE_LANE_MIN_TILES = 2;
/** Unpaved paths: width (m) when OSM gives none, and the tile range it is clamped to. */
const GRAVEL_PATH_M = 3;
const GRAVEL_MIN_TILES = 1.25;
const GRAVEL_MAX_TILES = 3;
/** Paved footways (sidewalks, park and courtyard paths): a paving strip this wide (m, or the `width` tag) over open ground. */
const FOOTWAY_M = GRAVEL_PATH_M;
/** Flights of steps: width (m) when OSM gives none. */
const STEPS_M = GRAVEL_PATH_M;
/** Trees keep this far (px) from the edge of a path drawn over open ground. */
const PATH_TREE_MARGIN_PX = 4;
/** A boardwalk end snaps to the end of a path it joins when within this many px. */
const BOARDWALK_SNAP_PX = 12;
const FOOTWAY_MIN_TILES = GRAVEL_MIN_TILES;
const FOOTWAY_MAX_TILES = GRAVEL_MAX_TILES;
/** Pedestrian refuges (`crossing:island=yes`): two pieces in the middle of the road, one either side of the crossing's gap; px. */
const REFUGE_GAP_HALF_PX = 13;
const REFUGE_LENGTH_PX = 26;
const REFUGE_WIDTH_PX = 12;
/** A refuge needs a road at least this many tiles wide, so a lane is left each side of it. */
const REFUGE_MIN_ROAD_TILES = 3;
/** Refuges keep this far (px) from a tram track and from a junction. */
const REFUGE_TRAM_CLEARANCE_PX = 36;
/** Bike lane centrelines are simplified by this much (tiles) before use, so OSM's wobble doesn't show as a wavy path. */
const BIKE_LANE_SIMPLIFY_TILES = 0.5;
/** Width (tiles) of a pedestrian bridge (a footway or path with `bridge`): the sidewalks and walkways beside road bridges. */
const WALKWAY_TILES = 2;
/** Streams (`waterway=stream|ditch|drain|canal` lines) are drawn as water this wide (tiles); a real brook is narrower than one tile, but the ground grid can't show less. */
const STREAM_WIDTH_TILES = 1;
/** Stream water keeps this far (tiles) from a path's centreline, so the path stays whole; and this far from a footbridge it doesn't back off. */
const STREAM_PATH_CLEAR_TILES = 1.4;
const STREAM_BRIDGE_REACH_TILES = 4;
const STREAM_KINDS = new Set(['stream', 'canal', 'ditch', 'drain']);
/** A footway deck is extended over water up to this far (px) at each end, plus `WALKWAY_TUCK_PX` under the quay. */
const WALKWAY_EXTEND_PX = 48;
const WALKWAY_TUCK_PX = 14;

/** A square or car park (cobble or asphalt polygon ring); rings of one `group` are an outer boundary plus holes, filled even-odd. */
export interface SquareShape {
  kind: 'asphalt' | 'cobble';
  group: string;
  key: string;
  parking: boolean;
  /** Ring in map pixels, not closed. */
  points: Vec[];
}

/** A splitter island in the middle of a roundabout approach: a pointed paving polygon carved out of the road, in map pixels. */
/** The non-driveable middle of a roundabout, in map pixels. */
export interface Roundabout {
  key: string;
  x: number;
  y: number;
  r: number;
}

export interface RoadIsland {
  key: string;
  osm: string;
  points: Vec[];
  /** Generator rule written to the object (default `road.island`). */
  rule?: string;
}

/** An outline of grass or water (a polygon ring; rings of one `group` are an outer boundary plus holes, filled even-odd). */
export interface AreaShape {
  kind: 'grass' | 'water';
  group: string;
  key: string;
  /** Ring in map pixels, not closed. */
  points: Vec[];
}

/** A road stretch at an angle to the tile grid, drawn by the game from its centreline at pixel resolution (layer `roadshapes`). */
export interface VectorRoad {
  /** An oblique bridge: drawn over water with railings; the water tiles under it stay water. */
  bridge?: boolean;
  flatStart?: boolean;
  flatEnd?: boolean;
  /** Outward normals of the flat ends when they are not square to the street. */
  startNormal?: Vec;
  endNormal?: Vec;
  key: string;
  osm: string;
  kind: 'asphalt' | 'cobble' | 'walkway' | 'footway' | 'gravel' | 'steps' | 'boardwalk';
  highway: string;
  points: Vec[];
  widthPx: number;
}

/** A bike lane stretch at an angle to the tile grid, drawn by the game from its centreline at pixel resolution. */
export interface VectorLane {
  bridge?: boolean;
  /** Drawn on top of the carriageway it lies in (a path squeezed against a building); a duplicate of a stretch of the full lane. */
  raised?: boolean;
  flatStart?: boolean;
  flatEnd?: boolean;
  key: string;
  osm: string;
  /** Centreline in map pixels. */
  points: Vec[];
  widthPx: number;
}
/** How far (metres) from a shop/restaurant node we look for a visible facade to put its storefront on. */
const STOREFRONT_SEARCH_M = 18;
/** A named shop's front goes on the roof edge within this many tiles of its OSM node. */
const SHOP_SEARCH_TILES = 9;
/** Storefronts span this many facade tiles (centre ± this). */
const STOREFRONT_HALF_TILES = 1;
/** Width (metres) of the deck laid under tram tracks that cross water on their own bridge. */
const TRAM_BRIDGE_M = 6.75;
/** Tram stop signs go on open ground within this distance (metres) of the stop node. */
const STOP_SIGN_SEARCH_M = 9;
/** Generated street lamps: spacing along a street (alternating sides) and minimum gap between any two lamps. */
const LAMP_SPACING_M = 24;
const LAMP_MIN_GAP_M = 11;
/** How far outside the drawn road edge a generated lamp stands, in metres. */
const LAMP_CURB_OFFSET_M = 0.9;
/** Road signs keep at least this far from lamp posts, in metres. */
const SIGN_LAMP_GAP_M = 1.5;
/** Resecentrum tram stop: a row of `natural=tree` nodes (from west of platform D1 to past its east end) stands on a narrow pavement between the tram road and
 *  Norra Promenaden, with a fence towards the car lanes. OSM has only the trees; the road shapes close that gap into asphalt, so the generator emits
 *  the pavement (an island carved out of the roads) and the fence (a barrier) between the two carriageways. Node ids of the row's trees. */
const STOP_PAVEMENT_TREES = [3014684706, 3014684708, 3014684711, 3014684713, 3014684714, 3014684715, 3014684717, 3014684718, 3014684719, 3014684720, 3014684722, 3014684723, 3014684724, 3014684725, 3014684726, 3014684727];
/** Spacing of trees along natural=tree_row, in metres. */
const TREE_ROW_SPACING_M = 7;
/** Small `natural=wood`/`landuse=forest` areas (islets, tree clumps) are packed solid with trees; bigger ones are parks and keep their lawns. */
const WOODLAND_MAX_M2 = 3000;

function pointInPolygon(x: number, y: number, poly: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Named squares that get a statue in the middle (there is no OSM data for these). */
const STATUE_SQUARES = ['Moa Martinssons Plats'];

/** OSM way of the Rådhuset (town hall); Gull-Olle stands on its roof. */
const RADHUSET_WAY = 285809156;

/** OSM buildings left out because they block a passage that is open in reality. */
const OMIT_BUILDINGS = new Set([
  285452542, // small gatehouse between Strykjärnet and Strykbrädan, on the cobbled Holmbrogränd lane
]);

const COBBLE_SURFACES = new Set(['sett', 'cobblestone', 'unhewn_cobblestone', 'paving_stones', 'stone', 'cobblestone:flattened']);
const GREEN = {
  leisure: new Set(['park', 'garden', 'playground', 'pitch', 'dog_park']),
  landuse: new Set(['grass', 'meadow', 'recreation_ground', 'village_green', 'cemetery', 'forest', 'flowerbed', 'religious']),
  natural: new Set(['wood', 'scrub', 'grassland', 'heath']),
};

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

interface Cache {
  fetchedAt: string;
  attribution: string;
  streets: OverpassResponse;
  features: OverpassResponse;
  featuresBbox: { s: number; w: number; n: number; e: number };
  /** Loaded from `EXTRAS_FILE`, not part of the main cache file. */
  extras?: OverpassResponse;
}

const bboxStr = (b: { s: number; w: number; n: number; e: number }) =>
  [b.s, b.w, b.n, b.e].map((x) => x.toFixed(5)).join(',');

function streetsQuery() {
  const names = Object.values(BOUNDARY).join('|');
  return `[out:json][timeout:90];way["highway"]["name"~"^(${names})$",i](${bboxStr(SEARCH_BBOX)});out geom;`;
}

function featuresQuery(b: Cache['featuresBbox']) {
  return `[out:json][timeout:180][bbox:${bboxStr(b)}];
(
  way["highway"];
  way["building"]; relation["building"];
  way["natural"="water"]; relation["natural"="water"];
  way["waterway"="riverbank"]; relation["waterway"="riverbank"];
  way["leisure"]; relation["leisure"~"^(park|garden)$"];
  way["landuse"]; relation["landuse"~"^(grass|recreation_ground)$"];
  way["natural"~"^(wood|scrub|grassland|heath|tree_row)$"];
  way["amenity"="parking"];
  way["place"="square"];
  node["natural"="tree"];${POI_QUERY}
  node["highway"="street_lamp"];
  node["highway"~"^(crossing|traffic_signals|stop|give_way)$"];
  way["railway"="tram"];
  way["railway"="platform"];
  node["railway"="tram_stop"];
  relation["route"="tram"];
);
out geom;`;
}

/** Overpass clauses for `EXTRAS_FILE`: things drawn as small objects or along lines on top of the base map. */
function extrasQuery(b: Cache['featuresBbox']) {
  return `[out:json][timeout:180][bbox:${bboxStr(b)}];
(
  node["entrance"]; node["door"];
  node["barrier"]; way["barrier"];
  node["amenity"~"^(bench|waste_basket|waste_disposal|recycling|bicycle_parking|bicycle_rental|post_box|post_office|drinking_water|fountain|toilets|vending_machine|telephone|parcel_locker|charging_station|taxi|shelter)$"];
  way["amenity"~"^(bicycle_parking|fountain|bench)$"];
  node["leisure"~"^(picnic_table|playground|fitness_station)$"];
  node["highway"="bus_stop"];
  node["man_made"~"^(flagpole|bollard|street_cabinet|water_tap|surveillance|chimney|monument)$"];
  node["tourism"~"^(artwork|attraction|information)$"]; way["tourism"="artwork"];
  node["historic"]; way["historic"~"^(memorial|monument)$"];
  node["power"~"^(pole|tower)$"];
  way["waterway"~"^(stream|canal|ditch|drain)$"];
);
out geom;`;
}

/** Geographic bbox of the four boundary streets, restricted to the bits that actually frame the area. */
function boundaryPoints(streets: OverpassResponse) {
  const by: Record<keyof typeof BOUNDARY, LatLon[][]> = { west: [], south: [], east: [], north: [] };
  for (const el of streets.elements) {
    if (el.type !== 'way') continue;
    const name = el.tags?.name?.toLowerCase();
    for (const [side, street] of Object.entries(BOUNDARY) as [keyof typeof BOUNDARY, string][])
      if (name === street.toLowerCase()) by[side].push(el.geometry);
  }
  for (const [side, lines] of Object.entries(by))
    if (!lines.length) throw new Error(`Boundary street for ${side} (${BOUNDARY[side as keyof typeof BOUNDARY]}) not found`);
  return by;
}

async function loadData(refresh: boolean): Promise<Cache> {
  if (!refresh && existsSync(CACHE_FILE)) {
    console.log(`Using cached OSM data from ${CACHE_FILE}`);
    return JSON.parse(readFileSync(CACHE_FILE, 'utf8'));
  }
  console.log('Querying Overpass for boundary streets…');
  const streets = await overpass(streetsQuery());
  const b = boundaryPoints(streets);
  // Generous geographic box around the frame; the exact (rotated) frame is computed later.
  const west = Math.min(...b.west.flat().map((p) => p.lon));
  const east = Math.max(...b.east.flat().map((p) => p.lon));
  const south = Math.min(...b.south.flat().filter((p) => p.lon > west && p.lon < east).map((p) => p.lat));
  const north = Math.max(...b.west.flat().map((p) => p.lat), ...b.east.flat().map((p) => p.lat));
  // Pad enough to cover the frame after it's rotated to the street grid (~15°) plus margin.
  const padLat = 0.004; // ~450 m
  const padLon = 0.007; // ~400 m
  const featuresBbox = { s: south - padLat, w: west - padLon, n: north + padLat, e: east + padLon };
  console.log(`Querying Overpass for features in ${bboxStr(featuresBbox)}…`);
  const features = await overpass(featuresQuery(featuresBbox));
  const cache: Cache = {
    fetchedAt: new Date().toISOString(),
    attribution: 'Map data © OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright',
    streets,
    features,
    featuresBbox,
  };
  mkdirSync(dirname(CACHE_FILE), { recursive: true });
  writeFileSync(CACHE_FILE, JSON.stringify(cache));
  console.log(`Cached ${features.elements.length} elements → ${CACHE_FILE}`);
  return cache;
}

/** The extras cache: read when present, else queried over the main cache's bounding box. `--refresh-extras` (or `--refresh`) re-queries. */
async function loadExtras(cache: Cache, refresh: boolean): Promise<OverpassResponse> {
  if (!refresh && existsSync(EXTRAS_FILE)) {
    const saved = JSON.parse(readFileSync(EXTRAS_FILE, 'utf8')) as { featuresBbox: Cache['featuresBbox']; response: OverpassResponse };
    if (bboxStr(saved.featuresBbox) === bboxStr(cache.featuresBbox)) return saved.response;
    console.log('Extras cache covers another area; re-querying');
  }
  console.log('Querying Overpass for extras (entrances, barriers, street furniture…)');
  const response = await overpass(extrasQuery(cache.featuresBbox));
  mkdirSync(dirname(EXTRAS_FILE), { recursive: true });
  writeFileSync(EXTRAS_FILE, JSON.stringify({ fetchedAt: new Date().toISOString(), featuresBbox: cache.featuresBbox, response }));
  console.log(`Cached ${response.elements.length} extra elements → ${EXTRAS_FILE}`);
  return response;
}

// ---------------------------------------------------------------------------
// Rasterize
// ---------------------------------------------------------------------------

type Ground = 'paving' | 'grass' | 'water' | 'building' | 'asphalt' | 'cobble' | 'platform';
/** A way whose highway class gets a carriageway: the classes in `ROAD_WIDTH`, but not an indoor `service` way (transit streets are remapped to residential first). */
const isDrawnRoad = (highway: string | undefined, tags?: Record<string, string>) =>
  !!highway && highway in ROAD_WIDTH && (highway !== 'service' || tags?.indoor === undefined);
/** Tram/bus-only streets are highway=service but are real streets in the city centre. */
const isTransitStreet = (w: OsmElement) =>
  w.tags?.highway === 'service' && (!!w.tags.embedded_rails || ['yes', 'designated'].includes(w.tags.bus ?? '') || w.tags.psv === 'designated');
/** Streets cars may not use: closed to motor vehicles, or only for delivery/destination traffic, or a tram/bus street without an explicit opening for cars. */
const carFree = (t: Record<string, string>) => {
  const open = ['yes', 'permissive', 'designated'];
  if (open.includes(t.motor_vehicle ?? '') || open.includes(t.motorcar ?? '')) return false;
  if (['no', 'private', 'delivery', 'destination'].includes(t.motor_vehicle ?? '')) return true;
  if (['no', 'private'].includes(t.motorcar ?? '') || ['no', 'private'].includes(t.vehicle ?? '') || ['no', 'private'].includes(t.access ?? '')) return true;
  return t.highway === 'service' && (!!t.embedded_rails || t.bus === 'yes' || t.bus === 'designated' || t.psv === 'designated');
};
/** Streets cyclists may not ride: signed `bicycle=no`, closed to all vehicles, or a car-free tram/bus street not opened to bikes. */
const bikeFree = (t: Record<string, string>) => {
  if (['yes', 'designated', 'permissive'].includes(t.bicycle ?? '')) return false;
  return t.bicycle === 'no' || ['no', 'private'].includes(t.vehicle ?? '') || ['no', 'private'].includes(t.access ?? '') || (carFree(t) && t.highway === 'service');
};
type TreePart = 'small' | 'TL' | 'TR' | 'BL' | 'BR' | 'tiny' | 'mid' | 'H0' | 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6' | 'H7' | 'H8';
interface StreetShape {
  name: string;
  kind: 'street' | 'square';
  highway: string;
  widthPx: number;
  points: { x: number; y: number }[];
  /** 1: one-way in drawing order, -1: one-way against it, 0: two-way. */
  oneway?: number;
  /** One-way for cars, but bikes may ride both ways (oneway:bicycle=no). */
  bikeBothWays?: boolean;
  /** Part of a roundabout ring (everyone goes round it in the drawing direction). */
  roundabout?: boolean;
  /** Closed to cars / to bikes (from the OSM access tags). */
  noCars?: boolean;
  noBikes?: boolean;
}

/** Direction of travel along an OSM way: roundabouts are one-way unless tagged otherwise. */
/** `straightenLines` only moves near-axis chains, so two ways sharing an end node can come out apart (a straightened bridge and the oblique path
 *  that continues it: a sideways jog in the lane). At a node where every way using it ends (`usage` counts the ways at each node; a crossing street hides
 *  the ends of the others and is left alone), the ends are put where the way that moved furthest from the node's original position put them, or at the
 *  `anchors` position (an end already drawn, such as a road's) when there is one. */
function weldEnds(ways: OsmWay[], raw: Vec[][], lines: Vec[][], usage: Map<number, number>, anchors = new Map<number, Vec>()): Vec[][] {
  const ends = new Map<number, { line: number; end: 0 | 1; moved: number; at: Vec }[]>();
  ways.forEach((w, i) => {
    if (!w.nodes || lines[i].length < 2) return;
    for (const end of [0, 1] as const) {
      const from = raw[i][end ? raw[i].length - 1 : 0];
      const at = lines[i][end ? lines[i].length - 1 : 0];
      const n = w.nodes[end ? w.nodes.length - 1 : 0];
      ends.set(n, [...(ends.get(n) ?? []), { line: i, end, moved: Math.hypot(at[0] - from[0], at[1] - from[1]), at }]);
    }
  });
  const out = lines.map((l) => l.map((p) => [...p] as Vec));
  for (const [node, group] of ends) {
    const anchor = anchors.get(node);
    if (group.length + (anchor ? 1 : 0) < 2 || (usage.get(node) ?? 0) > group.length + (anchor ? 1 : 0)) continue;
    const to = anchor ?? group.reduce((a, b) => (b.moved > a.moved ? b : a)).at;
    for (const e of group) out[e.line][e.end ? out[e.line].length - 1 : 0] = [...to] as Vec;
  }
  return out;
}

/** A loose end (no other drawn way at its node) that stops a few px short of another street's carriageway leaves a sliver of paving between them: it is run on
 *  along its own direction until it reaches the carriageway edge (plus a pixel). `targets` are the streets it may run into (lines in tiles, `half` in px). */
const SNAP_REACH_PX = 6;
function snapLooseEnds(ways: OsmWay[], lines: Vec[][], usage: Map<number, number>, targets: { way: OsmWay; line: Vec[]; half: number }[]): Vec[][] {
  const out = lines.map((l) => l.map((p) => [...p] as Vec));
  /** Distance (px) from a point (tiles) to the nearest carriageway edge of the other streets. */
  const gapTo = (w: OsmWay, p: Vec, dir: Vec): number => {
    let best = Infinity;
    for (const t of targets) {
      if (t.way === w || t.way.tags?.bridge) continue;
      for (let k = 1; k < t.line.length; k++) {
        const [ax, ay] = t.line[k - 1];
        const [bx, by] = t.line[k];
        const l2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1e-9;
        const u = Math.max(0, Math.min(1, ((p[0] - ax) * (bx - ax) + (p[1] - ay) * (by - ay)) / l2));
        const [qx, qy] = [ax + u * (bx - ax), ay + u * (by - ay)];
        if ((qx - p[0]) * dir[0] + (qy - p[1]) * dir[1] <= 0) continue; // the street runs away from the target, not into it
        best = Math.min(best, Math.hypot(p[0] - qx, p[1] - qy) * TILE_SIZE - t.half);
      }
    }
    return best;
  };
  ways.forEach((w, i) => {
    const line = out[i];
    if (!w.nodes || line.length < 2 || w.tags?.bridge) return;
    for (const end of [0, 1] as const) {
      if ((usage.get(w.nodes[end ? w.nodes.length - 1 : 0]) ?? 0) > 1) continue;
      const at = line[end ? line.length - 1 : 0];
      const next = line[end ? line.length - 2 : 1];
      const l = Math.hypot(at[0] - next[0], at[1] - next[1]) || 1;
      const dir: Vec = [(at[0] - next[0]) / l, (at[1] - next[1]) / l];
      if (gapTo(w, at, dir) > SNAP_REACH_PX) continue;
      // Run on until the end is inside the carriageway (an oblique approach needs several steps); a path nearly parallel to the road never gets there, and stays as it was.
      const to: Vec = [at[0], at[1]];
      for (let step = 0, gap = gapTo(w, to, dir); gap > 0.5 && step < 12; step++, gap = gapTo(w, to, dir)) {
        to[0] += (dir[0] * (gap + 1)) / TILE_SIZE;
        to[1] += (dir[1] * (gap + 1)) / TILE_SIZE;
      }
      if (gapTo(w, to, dir) <= 0.5 && Math.hypot(to[0] - at[0], to[1] - at[1]) * TILE_SIZE <= 4 * SNAP_REACH_PX) [at[0], at[1]] = to;
    }
  });
  return out;
}

/** Bike paths are drawn on top of the carriageways they overlap (a path mapped on or beside a street is a lane painted on it), not under them. Every stretch of a path that runs
 *  alongside a street (within ~30°) with its band overlapping the carriageway gets a `raised` copy (narrower, `RAISED_WIDTH_TILES`), and each such run is extended along the path
 *  to where it leaves the road (at most `RAISED_REACH_PX`, e.g. through a junction), so it joins the visible path at both ends. A path that only crosses a street stays under it. */
const LANE_ALONGSIDE_SIN = 0.5;
const RAISED_STEP_TILES = 0.5;
const RAISED_MIN_PX = 12;
const RAISED_GAP_PX = 24;
const RAISED_REACH_PX = 192;
/** A run end left deep inside a carriageway (the path ends at a node on the street, or runs on beyond reach) is trimmed back toward the kerb by at most this much; a run of at most `RAISED_STUB_PX` that
 *  still ends there is dropped (the plain path already reaches the kerb). */
const RAISED_TRIM_PX = 48;
const RAISED_STUB_PX = 64;
const RAISED_OVERLAP_PX = 4;
const RAISED_WIDTH_TILES = 1.5;
type RoadTarget = { way: OsmWay; line: Vec[]; half: number };
/** Whether a street's carriageway (lines in tiles, `half` in px) holds `v` within `reach` px of its edge: the nearest one, with the distance (px) to its centreline.
 *  With a direction, only streets running alongside it (within ~30°) count. */
function carriagewayAt(targets: RoadTarget[], v: Vec, dir: Vec | undefined, reach = 0): { d: number; half: number } | undefined {
  let best: { d: number; half: number } | undefined;
  for (const t of targets) {
    if (t.way.tags?.bridge) continue;
    for (let j = 1; j < t.line.length; j++) {
      const [ax, ay] = t.line[j - 1];
      const [bx, by] = t.line[j];
      const sl = Math.hypot(bx - ax, by - ay) || 1e-9;
      if (dir && Math.abs(dir[0] * (by - ay) - dir[1] * (bx - ax)) / sl > LANE_ALONGSIDE_SIN) continue; // crosses the street
      const u = Math.max(0, Math.min(1, ((v[0] - ax) * (bx - ax) + (v[1] - ay) * (by - ay)) / (sl * sl)));
      const d = Math.hypot(v[0] - (ax + u * (bx - ax)), v[1] - (ay + u * (by - ay))) * TILE_SIZE;
      if (d < t.half + reach && (!best || d < best.d)) best = { d, half: t.half };
    }
  }
  return best;
}

function raisedRuns(line: Vec[], laneHalfPx: number, targets: RoadTarget[]): Vec[][] {
  const samples = samplePolylineWithDir(line, RAISED_STEP_TILES, true);
  const stepPx = RAISED_STEP_TILES * TILE_SIZE;
  const core = samples.map(([x, y, dx, dy]) => !!carriagewayAt(targets, [x, y], [dx, dy], laneHalfPx - RAISED_OVERLAP_PX));
  const roadAt = samples.map(([x, y]) => carriagewayAt(targets, [x, y], undefined));
  const inRoad = roadAt.map((r) => !!r);
  const deep = roadAt.map((r) => !!r && r.half - r.d > RAISED_OVERLAP_PX);
  const maxGap = Math.floor(RAISED_GAP_PX / stepPx);
  const reach = Math.ceil(RAISED_REACH_PX / stepPx);
  const trim = Math.ceil(RAISED_TRIM_PX / stepPx);
  const runs: [number, number][] = [];
  for (let i = 0; i < samples.length; ) {
    if (!core[i]) { i++; continue; }
    let end = i;
    for (let j = i + 1; j < samples.length && j - end <= maxGap + 1; j++) if (core[j]) end = j;
    if ((end - i) * stepPx >= RAISED_MIN_PX) runs.push([i, end]);
    i = end + 1;
  }
  // Run on along the path while it is still inside a carriageway, if it gets out of it within reach: then the copy joins the visible path on open ground.
  const extend = (from: number, step: 1 | -1): number => {
    let k = from;
    for (let n = 0; n < reach; n++) {
      const next = k + step;
      if (next < 0 || next >= samples.length) return from;
      k = next;
      if (!inRoad[k]) return k;
    }
    return from;
  };
  const out: [number, number][] = [];
  for (const [a, b] of runs) {
    const run: [number, number] = [inRoad[a - 1] ? extend(a, -1) : a, inRoad[b + 1] ? extend(b, 1) : b];
    // An end still deep inside a carriageway would be a square stub in the middle of the road: cut it back toward the kerb.
    for (let n = 0; n < trim && deep[run[0]] && run[0] < run[1] - 1; n++) run[0]++;
    for (let n = 0; n < trim && deep[run[1]] && run[0] < run[1] - 1; n++) run[1]--;
    const lengthPx = (run[1] - run[0]) * stepPx;
    if (lengthPx < RAISED_MIN_PX || ((deep[run[0]] || deep[run[1]]) && lengthPx <= RAISED_STUB_PX)) continue;
    const last = out[out.length - 1];
    if (last && run[0] <= last[1]) last[1] = Math.max(last[1], run[1]);
    else out.push(run);
  }
  return out.map(([a, b]) => samples.slice(a, b + 1).map(([x, y]) => [x, y] as Vec));
}

/** A path that meets a street square-on and carries on across it (another path leaves the same node) would vanish under the asphalt: give such an end a raised stub from where the path enters
 *  the carriageway up to its end (the street's centreline), unless a raised run already covers it. A path that simply stops at the street (no other path at the node) ends at the kerb. */
function raisedStubs(line: Vec[], targets: RoadTarget[], runs: Vec[][], continued: [boolean, boolean]): Vec[][] {
  const samples = samplePolylineWithDir(line, RAISED_STEP_TILES, true);
  const stepPx = RAISED_STEP_TILES * TILE_SIZE;
  const inRoad = samples.map(([x, y]) => !!carriagewayAt(targets, [x, y], undefined));
  const reach = Math.ceil(RAISED_REACH_PX / stepPx);
  const out: Vec[][] = [];
  for (const end of [0, 1] as const) {
    const last = end ? samples.length - 1 : 0;
    const step = end ? -1 : 1;
    if (!continued[end] || !inRoad[last]) continue;
    const [ex, ey] = samples[last];
    if (runs.some((r) => r.some(([x, y]) => Math.hypot(x - ex, y - ey) * TILE_SIZE <= RAISED_OVERLAP_PX))) continue;
    let k = last;
    let n = 0;
    while (n < reach && k + step >= 0 && k + step < samples.length && inRoad[k]) { k += step; n++; }
    if (inRoad[k] || n * stepPx < RAISED_MIN_PX) continue; // never got out of the road within reach
    const from = Math.min(k, last);
    const to = Math.max(k, last);
    out.push(samples.slice(from, to + 1).map(([x, y]) => [x, y] as Vec));
  }
  return out;
}

/** A bridge deck stops where OSM's bridge does, but the quay is oblique to it: one corner of the square end can hang over water. Extend each end (in tile
 *  units, along its tangent) until the centre and both corners of the end are on land, at most `BRIDGE_EXTEND_PX`, plus a little under the quay. */
const BRIDGE_EXTEND_PX = 48;
function extendBridgeEnds(ground: Grid<Ground>, pts: Vec[], widthTiles: number, only: [boolean, boolean] = [true, true]): Vec[] {
  const out = pts.map(([x, y]) => [x, y] as Vec);
  if (out.length < 2) return out;
  const waterAt = (x: number, y: number) => ground.get(Math.floor(x), Math.floor(y)) === 'water';
  for (const end of [0, out.length - 1]) {
    if (!only[end ? 1 : 0]) continue;
    const from = out[end];
    const next = out[end === 0 ? 1 : out.length - 2];
    const l = Math.hypot(from[0] - next[0], from[1] - next[1]);
    if (!l) continue;
    const [dx, dy] = [(from[0] - next[0]) / l, (from[1] - next[1]) / l];
    const h = widthTiles / 2;
    const wet = (d: number) => [-h, 0, h].some((o) => waterAt(from[0] + dx * d - dy * o, from[1] + dy * d + dx * o));
    let d = 0;
    while (d < BRIDGE_EXTEND_PX / TILE_SIZE && wet(d + 0.25)) d += 0.25;
    if (d > 0) {
      d += 0.5;
      out[end] = [from[0] + dx * d, from[1] + dy * d];
    }
  }
  return out;
}

function onewayOf(tags: Record<string, string>): number {
  const ow = tags.oneway;
  if (ow === 'yes' || ow === '1' || ow === 'true') return 1;
  if (ow === '-1' || ow === 'reverse') return -1;
  if (ow === 'no' || ow === 'false') return 0;
  return tags.junction === 'roundabout' || tags.junction === 'circular' ? 1 : 0;
}
/** Trees within this distance of a Promenaden street (the alleys along it) are lindens. */
const LINDEN_REACH_M = 14;
const TREE_TILE: Record<TreePart, number> = { small: T.TREE_SMALL, TL: T.TREE_TL, TR: T.TREE_TR, BL: T.TREE_BL, BR: T.TREE_BR, tiny: T.TREE_TINY, mid: T.TREE_MID, H0: T.TREE_HUGE, H1: T.TREE_HUGE + 1, H2: T.TREE_HUGE + 2, H3: T.TREE_HUGE + 3, H4: T.TREE_HUGE + 4, H5: T.TREE_HUGE + 5, H6: T.TREE_HUGE + 6, H7: T.TREE_HUGE + 7, H8: T.TREE_HUGE + 8 };
interface ParkingLot {
  el: OsmElement;
  key: string;
  /** amenity=parking (false: an asphalt square that might be a car park). */
  tagged: boolean;
  parkingTag: string;
  ring: Vec[];
  cells: Vec[];
  name?: string;
  status?: 'stalls' | 'skipped' | 'candidate';
  why?: string;
  stalls?: number;
}

/** amenity=parking kinds that are open-air lots; street-side, multi-storey and underground ones get no stalls. */
const SLOT_PARKING = new Set(['surface']);
const isRoad = (g: Ground | undefined) => g === 'asphalt' || g === 'cobble';
/** Road or bike lane: flush asphalt, so no curb between them. */

function buildMap(cache: Cache) {
  const { streets, features } = cache;
  const fb = cache.featuresBbox;
  const origin = { lat: (fb.s + fb.n) / 2, lon: (fb.w + fb.e) / 2 };

  // 1. Grid orientation from every car road in the area. Service ways are left out: counting them turned the grid 0.012° and shifted the map.
  const flat = new Projection(origin);
  const roadLines = features.elements
    .filter((e): e is OsmWay => e.type === 'way' && !!e.tags?.highway && e.tags.highway !== 'service' && e.tags.highway in ROAD_WIDTH)
    .map((w) => w.geometry.map((p) => flat.metres(p)));
  const rotation = dominantGridAngle(roadLines);
  const proj = new Projection(origin, rotation);
  console.log(`Street grid rotation: ${rotation.toFixed(2)}°`);

  // 2. Frame from the four boundary streets in rotated space.
  const b = boundaryPoints(streets);
  const pts = (lines: LatLon[][]) => lines.flat().map((p) => proj.project(p));
  const westU = Math.min(...pts(b.west).map(([u]) => u));
  const eastPts = pts(b.east);
  const eastU = Math.max(...eastPts.map(([u]) => u));
  const southV = Math.min(...pts(b.south).filter(([u]) => u >= westU && u <= eastU).map(([, v]) => v));
  // Norra Promenaden keeps going north-east past the end of Östra Promenaden; only count
  // the part west of where Östra ends so the frame doesn't balloon.
  const eastTop = eastPts.reduce((a, p) => (p[1] > a[1] ? p : a));
  const northV = Math.max(...pts(b.north).filter(([u]) => u >= westU && u <= eastTop[0]).map(([, v]) => v));

  const minU = westU - MARGIN_M;
  const maxU = eastU + MARGIN_M;
  const minV = southV - MARGIN_M;
  const maxV = northV + MARGIN_M;
  const cols = Math.ceil((maxU - minU) / METRES_PER_TILE);
  const rows = Math.ceil((maxV - minV) / METRES_PER_TILE);
  console.log(`Frame: ${(maxU - minU).toFixed(0)} × ${(maxV - minV).toFixed(0)} m → ${cols} × ${rows} tiles`);

  for (const [u, v] of [[minU, minV], [minU, maxV], [maxU, minV], [maxU, maxV]] as Vec[]) {
    const { lat, lon } = proj.unproject([u, v]);
    if (lat < fb.s || lat > fb.n || lon < fb.w || lon > fb.e)
      console.warn(`WARNING: frame corner ${lat.toFixed(5)},${lon.toFixed(5)} is outside the fetched area — run with --refresh after widening the padding`);
  }

  const toTile = (p: LatLon): Vec => {
    const [u, v] = proj.project(p);
    return [(u - minU) / METRES_PER_TILE, (maxV - v) / METRES_PER_TILE];
  };
  const tileToLatLon = (c: number, r: number) => proj.unproject([minU + c * METRES_PER_TILE, maxV - r * METRES_PER_TILE]);

  const ground = new Grid<Ground>(cols, rows, 'paving');
  const trees = new Grid<TreePart | undefined>(cols, rows, undefined);
  /** Linden variant (0..LINDEN_VARIANTS-1) of the tree whose top-left (or only) tile this is; the other tiles of a big tree follow it. */
  const lindens = new Grid<number | undefined>(cols, rows, undefined);
  /** Tiles stroked from a main road way (not parking lots or squares) — spawn candidates. */
  const mainRoad = new Grid<boolean>(cols, rows, false);
  /** Every tile a road way was stroked over (aisles inside car parks included), so painted stalls keep off them. */
  const roadStroked = new Grid<boolean>(cols, rows, false);
  /** Car parks (amenity=parking) and asphalt squares: index into `lots` per tile, -1 elsewhere. */
  const lotAt = new Grid<number>(cols, rows, -1);
  const lots: ParkingLot[] = [];

  // Polygons of an element: closed ways, or joined multipolygon rings.
  const ringsOf = (el: OsmElement): Vec[][] => {
    if (el.type === 'way') {
      const g = el.geometry;
      const closed = g.length > 3 && g[0].lat === g[g.length - 1].lat && g[0].lon === g[g.length - 1].lon;
      return closed ? [g.map(toTile)] : [];
    }
    if (el.type === 'relation') return relationRings(el).map((r) => r.map(toTile));
    return [];
  };
  const fillArea = (el: OsmElement, kind: Ground) => {
    const rings = ringsOf(el);
    if (rings.length) fillRings(ground, rings, (c, r) => ground.set(c, r, kind));
  };

  const els = features.elements;
  const tag = (el: OsmElement, k: string) => el.tags?.[k];
  // A negative layer alone means underground, unless the way says `location=surface` (buildings mapped below a bridge or ramp).
  const underground = (el: OsmElement) =>
    tag(el, 'location') === 'underground' || (Number(tag(el, 'layer') ?? 0) < 0 && tag(el, 'location') !== 'surface') || tag(el, 'parking') === 'underground';

  // Paint order: later passes win. The same outlines are kept (`areaShapes`) for the game, which draws the grass/paving/water
  // boundary from them at pixel resolution instead of as a staircase of tiles.
  const areaShapes: AreaShape[] = [];
  // Squares and car parks are kept as outlines too (`squareShapes`, drawn by the game at pixel resolution); their cells are still
  // painted into `ground` (so later steps see them), but where that covers paving or grass the emitted tile is what was underneath (`vecArea`).
  const squareShapes: SquareShape[] = [];
  const vecArea = new Grid<'paving' | 'grass' | undefined>(cols, rows, undefined);
  const keepShape = (el: OsmElement, kind: AreaShape['kind']) => {
    const rings = ringsOf(el);
    rings.forEach((ring, i) => {
      const xs = ring.map(([x]) => x);
      const ys = ring.map(([, y]) => y);
      if (Math.max(...xs) < 0 || Math.min(...xs) > cols || Math.max(...ys) < 0 || Math.min(...ys) > rows) return;
      areaShapes.push({ kind, group: `${el.type}/${el.id}`, key: `${kind}:${el.type}/${el.id}#${i}`, points: ring.slice(0, -1).map(([x, y]) => [Math.round(x * TILE_SIZE * 10) / 10, Math.round(y * TILE_SIZE * 10) / 10] as Vec) });
    });
  };
  for (const el of els) {
    const green =
      GREEN.leisure.has(tag(el, 'leisure') ?? '') || GREEN.landuse.has(tag(el, 'landuse') ?? '') || GREEN.natural.has(tag(el, 'natural') ?? '');
    if (green && tag(el, 'natural') !== 'tree_row') {
      fillArea(el, 'grass');
      keepShape(el, 'grass');
    }
  }
  for (const el of els)
    if (tag(el, 'natural') === 'water' || tag(el, 'waterway') === 'riverbank') {
      fillArea(el, 'water');
      keepShape(el, 'water');
    }
  // Streams, ditches and drains (extras cache, `waterway=*` lines): water of `STREAM_WIDTH_TILES` along the centreline, so a brook like Lekbäcken is solid and paths over it need a footbridge.
  // Each segment is its own little rectangle (one `group` each, so overlaps at bends union instead of cancelling under even-odd), stretched half a width past both ends to close the joints.
  // Culverts and other tunnelled sections stay dry.
  const streamCells = new Grid<boolean>(cols, rows, false);
  {
    // OSM maps brooks and the paths beside them a metre or two apart, which the 2.25 m grid can't tell: the water would swallow the path. Dense samples of the stream
    // that come closer than `STREAM_PATH_CLEAR_TILES` to a path (not near a footbridge, where it is meant to cross) are pushed to that distance, staying on the side they were on.
    const pathLines: Vec[][] = [];
    const bridgePts: Vec[] = [];
    for (const w of els) {
      if (w.type !== 'way' || underground(w) || !['footway', 'path', 'steps', 'cycleway', 'bridleway', 'track'].includes(tag(w, 'highway') ?? '')) continue;
      if (tag(w, 'bridge')) bridgePts.push(...w.geometry.map(toTile));
      else if (!tag(w, 'tunnel') && tag(w, 'footway') !== 'crossing') pathLines.push(w.geometry.map(toTile));
    }
    const steerClear = (raw: Vec[]): Vec[] => {
      const dense: Vec[] = [raw[0]];
      for (let i = 0; i + 1 < raw.length; i++) {
        const n = Math.max(1, Math.round(Math.hypot(raw[i + 1][0] - raw[i][0], raw[i + 1][1] - raw[i][1])));
        for (let k = 1; k <= n; k++) dense.push([raw[i][0] + ((raw[i + 1][0] - raw[i][0]) * k) / n, raw[i][1] + ((raw[i + 1][1] - raw[i][1]) * k) / n]);
      }
      let side = 1;
      return dense.map(([x, y]) => {
        if (bridgePts.some(([bx, by]) => Math.hypot(bx - x, by - y) < STREAM_BRIDGE_REACH_TILES)) return [x, y] as Vec;
        let best = Infinity;
        let nx = 0;
        let ny = 0;
        let signed = 0;
        let tan: Vec = [1, 0];
        for (const line of pathLines)
          for (let i = 0; i + 1 < line.length; i++) {
            const [ax, ay] = line[i];
            const [ex, ey] = [line[i + 1][0] - ax, line[i + 1][1] - ay];
            const l2 = ex * ex + ey * ey || 1;
            const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / l2));
            const [qx, qy] = [ax + ex * t, ay + ey * t];
            const d = Math.hypot(x - qx, y - qy);
            if (d < best) [best, nx, ny, signed, tan] = [d, qx, qy, ((x - ax) * ey - (y - ay) * ex) / Math.sqrt(l2), [ex / Math.sqrt(l2), ey / Math.sqrt(l2)]];
          }
        if (best >= STREAM_PATH_CLEAR_TILES) return [x, y] as Vec;
        // Away from the nearest point of the path; right on it, keep the side of the previous sample.
        if (Math.abs(signed) > 0.25) side = Math.sign(signed);
        // `signed` > 0 means the sample lies on the (ty, -tx) side of the path; right on the line, step out to the side the stream was on before.
        const dir: Vec = best > 0.05 ? [(x - nx) / best, (y - ny) / best] : [tan[1] * side, -tan[0] * side];
        return [nx + dir[0] * STREAM_PATH_CLEAR_TILES, ny + dir[1] * STREAM_PATH_CLEAR_TILES] as Vec;
      });
    };
    let streamWays = 0;
    let streamSegments = 0;
    for (const el of cache.extras?.elements ?? []) {
      if (el.type !== 'way' || !STREAM_KINDS.has(tag(el, 'waterway') ?? '') || tag(el, 'tunnel') || underground(el)) continue;
      const line = simplifyLine(steerClear(el.geometry.map(toTile)), 0.2);
      let used = false;
      for (let i = 0; i + 1 < line.length; i++) {
        const [ax, ay] = line[i];
        const [bx, by] = line[i + 1];
        const len = Math.hypot(bx - ax, by - ay);
        if (len < 1e-6) continue;
        const h = STREAM_WIDTH_TILES / 2;
        const [dx, dy] = [((bx - ax) / len) * h, ((by - ay) / len) * h];
        const ring: Vec[] = [[ax - dx - dy, ay - dy + dx], [bx + dx - dy, by + dy + dx], [bx + dx + dy, by + dy - dx], [ax - dx + dy, ay - dy - dx]];
        if (Math.max(...ring.map(([x]) => x)) < 0 || Math.min(...ring.map(([x]) => x)) > cols || Math.max(...ring.map(([, y]) => y)) < 0 || Math.min(...ring.map(([, y]) => y)) > rows) continue;
        fillRings(ground, [ring], (c, r) => {
          ground.set(c, r, 'water');
          streamCells.set(c, r, true);
        });
        areaShapes.push({ kind: 'water', group: `stream/${el.id}#${i}`, key: `water:stream/${el.id}#${i}`, points: ring.map(([x, y]) => [Math.round(x * TILE_SIZE * 10) / 10, Math.round(y * TILE_SIZE * 10) / 10] as Vec) });
        streamSegments++;
        used = true;
      }
      if (used) streamWays++;
    }
    console.log(`Streams: ${streamWays} ways, ${streamSegments} segments of water`);
  }
  // Remember the water before roads and decks are painted over it: those spans are bridges a boat can pass under.
  const wasWater = new Grid<boolean>(cols, rows, false);
  ground.cells.forEach((g, i) => (wasWater.cells[i] = g === 'water'));
  for (const el of els) {
    if (underground(el)) continue;
    const isParking = tag(el, 'amenity') === 'parking';
    const isSquare = tag(el, 'place') === 'square' || (tag(el, 'highway') === 'pedestrian' && tag(el, 'area') === 'yes');
    let kind: Ground | undefined;
    if (isParking) kind = 'asphalt';
    else if (isSquare) kind = COBBLE_SURFACES.has(tag(el, 'surface') ?? 'sett') ? 'cobble' : 'asphalt';
    if (!kind) continue;
    {
      const rings = ringsOf(el);
      if (rings.length) {
        fillRings(ground, rings, (c, r) => {
          const before = ground.get(c, r);
          if (before === 'water') return; // a square or car park mapped over water (a quay, a pier) is not a bridge: the water stays
          if (before === 'paving' || before === 'grass') vecArea.set(c, r, before);
          ground.set(c, r, kind);
        });
        rings.forEach((ring, i) => {
          const xs = ring.map(([x]) => x);
          const ys = ring.map(([, y]) => y);
          if (Math.max(...xs) < 0 || Math.min(...xs) > cols || Math.max(...ys) < 0 || Math.min(...ys) > rows) return;
          squareShapes.push({ kind: kind as 'asphalt' | 'cobble', group: `${el.type}/${el.id}`, key: `square:${el.type}/${el.id}#${i}`, parking: isParking, points: ring.slice(0, -1).map(([x, y]) => [Math.round(x * TILE_SIZE * 10) / 10, Math.round(y * TILE_SIZE * 10) / 10] as Vec) });
        });
      }
    }
    // Every car park and every asphalt square is a lot the editor can say yes or no to for painted stalls.
    const rings = ringsOf(el);
    if (!rings.length || (!isParking && kind !== 'asphalt')) continue;
    const lot: ParkingLot = { el, key: `lot:${el.type}/${el.id}`, tagged: isParking, parkingTag: tag(el, 'parking') ?? (isParking ? 'surface' : ''), ring: rings[0], cells: [] };
    fillRings(ground, rings, (c, r) => {
      lotAt.set(c, r, lots.length);
      lot.cells.push([c, r]);
    });
    lots.push(lot);
  }
  // Buildings: remember which building owns each tile so styles apply per building.
  const buildingAt = new Grid<number>(cols, rows, -1);
  const buildings: { el: OsmElement; key: string; ring: Vec[]; style: BuildingStyle; wallTint: number; roofTint: number; floors: number; roofShape?: RoofShape; dormers: boolean; cells: Vec[] }[] = [];
  // Map-editor edits on buildings (layer `buildings`): `remove` drops one, `reshape` adds/removes tiles, `set` changes floors and roof (colours are applied to the finished tiles by applyEdits).
  const buildingEdits = readEdits().filter((e) => e.layer === 'buildings' && e.target);
  const omittedByEdit = new Set(buildingEdits.filter((e) => e.op === 'remove').map((e) => e.target));
  for (const el of els) {
    if (OMIT_BUILDINGS.has(el.id) || omittedByEdit.has(`building:${el.type}/${el.id}`)) continue;
    if (!tag(el, 'building') || ['roof', 'carport'].includes(tag(el, 'building')!) || underground(el)) continue;
    const rings = ringsOf(el);
    if (!rings.length) continue;
    const b = { el, key: `building:${el.type}/${el.id}`, ring: rings[0], style: 'residential' as BuildingStyle, wallTint: 0, roofTint: 0, floors: 2, roofShape: undefined as RoofShape | undefined, dormers: false, cells: [] as Vec[] };
    fillRings(ground, rings, (c, r) => {
      ground.set(c, r, 'building');
      buildingAt.set(c, r, buildings.length);
      b.cells.push([c, r]);
    });
    buildings.push(b);
  }
  // Tidy building outlines: trim 1-tile spikes and fill 1-tile dents (both read as stray nubs in the 3/4 view).
  {
    const isB = (c: number, r: number) => ground.inBounds(c, r) && ground.get(c, r) === 'building';
    const nbrs = (c: number, r: number) => [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dc, dr]) => isB(c + dc, r + dr)).length;
    const MIN_TRIM_BUILDING = 12;
    const ownerSize = buildings.map((b) => b.cells.length);
    const drop: Vec[] = [];
    const fill: [number, number, number][] = [];
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const g = ground.get(c, r);
        if (g === 'building') {
          const id = buildingAt.get(c, r);
          if (id !== undefined && nbrs(c, r) === 1 && ownerSize[id] >= MIN_TRIM_BUILDING) drop.push([c, r]);
        } else if ((g === 'paving' || g === 'grass') && nbrs(c, r) >= 3) {
          const [dc, dr] = [[1, 0], [-1, 0], [0, 1], [0, -1]].find(([dc, dr]) => isB(c + dc, r + dr))!;
          fill.push([c, r, buildingAt.get(c + dc, r + dr)!]);
        }
      }
    for (const [c, r] of drop) {
      const id = buildingAt.get(c, r)!;
      ground.set(c, r, 'paving');
      buildingAt.set(c, r, -1);
      buildings[id].cells = buildings[id].cells.filter(([cc, rr]) => cc !== c || rr !== r);
    }
    for (const [c, r, id] of fill) {
      if (ground.get(c, r) === 'building') continue;
      ground.set(c, r, 'building');
      buildingAt.set(c, r, id);
      buildings[id].cells.push([c, r]);
    }
    console.log(`Building outlines: trimmed ${drop.length} spike tiles, filled ${fill.length} dents`);
  }
  // Hand-reshaped footprints (after the tidying, so it can't undo them): tiles are given by their middle point.
  {
    const byKey = new Map(buildings.map((b, i) => [b.key, i]));
    let added = 0;
    let removed = 0;
    for (const e of buildingEdits) {
      const id = e.op === 'reshape' ? byKey.get(e.target!) : undefined;
      if (id === undefined || !e.cells) continue;
      for (const ll of e.cells.add ?? []) {
        const [c, r] = toTile(ll).map(Math.floor);
        if (!ground.inBounds(c, r) || ground.get(c, r) === 'building' || ground.get(c, r) === 'water') continue;
        ground.set(c, r, 'building');
        buildingAt.set(c, r, id);
        buildings[id].cells.push([c, r]);
        added++;
      }
      for (const ll of e.cells.remove ?? []) {
        const [c, r] = toTile(ll).map(Math.floor);
        if (!ground.inBounds(c, r) || buildingAt.get(c, r) !== id || ground.get(c, r) !== 'building') continue;
        ground.set(c, r, 'paving');
        buildingAt.set(c, r, -1);
        buildings[id].cells = buildings[id].cells.filter(([cc, rr]) => cc !== c || rr !== r);
        removed++;
      }
    }
    if (added || removed) console.log(`Building edits: ${added} tiles added, ${removed} removed by hand; ${omittedByEdit.size} buildings omitted`);
  }
  // Points of interest: nodes, plus buildings that are themselves tagged as a shop/restaurant.
  const pois: { tags: Record<string, string>; at: Vec; id?: number }[] = els
    .filter((e): e is OsmNode => e.type === 'node' && !!(e.tags?.amenity || e.tags?.shop))
    .map((n) => ({ tags: n.tags!, at: toTile(n), id: n.id }));
  const worship = new Set<number>();
  for (const p of pois) if (p.tags.amenity === 'place_of_worship') worship.add(buildingAt.get(Math.floor(p.at[0]), Math.floor(p.at[1])) ?? -1);
  buildings.forEach((b, id) => {
    b.style = buildingStyle(b.el.tags, worship.has(id));
    b.wallTint = wallTintOf(b.el.tags, b.style, hash(b.el.id % 65521, 0, 41));
    b.roofTint = roofTintOf(b.el.tags, b.style, hash(b.el.id % 65521, 0, 42));
    // Deepest column of the building (tiles from a column's southern edge up to its northern one).
    const own = new Set(b.cells.map(([c, r]) => c + r * cols));
    let depth = 0;
    for (const [c, r] of b.cells) {
      if (own.has(c + (r + 1) * cols)) continue;
      let n = 1;
      while (own.has(c + (r - n) * cols)) n++;
      depth = Math.max(depth, n);
    }
    b.floors = facadeRows(b.el.tags, depth);
    const cs = b.cells.map(([c]) => c);
    const rs = b.cells.map(([, r]) => r);
    const span = (v: number[]) => (v.length ? Math.max(...v) - Math.min(...v) + 1 : 0);
    ({ shape: b.roofShape, dormers: b.dormers } = roofLookOf(b.el.tags, b.style, Math.min(span(cs), span(rs)), hash(b.el.id % 65521, 0, 43)));
    for (const e of buildingEdits) {
      if (e.op !== 'set' || e.target !== b.key || !e.set) continue;
      if (typeof e.set.floors === 'number') b.floors = Math.max(2, Math.min(MAX_FACADE_ROWS, Math.round(e.set.floors)));
      if (typeof e.set.roofShape === 'string') b.roofShape = e.set.roofShape === 'plain' ? undefined : (e.set.roofShape as RoofShape);
      if (typeof e.set.dormers === 'boolean') b.dormers = e.set.dormers;
    }
    if (b.cells.length && poiFacade(b.el.tags)) {
      const cx = b.cells.reduce((a, [c]) => a + c, 0) / b.cells.length;
      const cy = b.cells.reduce((a, [, r]) => a + r, 0) / b.cells.length;
      pois.push({ tags: b.el.tags!, at: [cx + 0.5, cy + 0.5] });
    }
  });

  /**
   * Where a building tile sits in its facade: `k` = building tiles south of it (0 = street level), and the facade has `rows` rows
   * (that of the building at the southern end of the run), so the tile is facade while k < rows and roof beyond.
   */
  const facadeOf = (c: number, r: number) => {
    let k = 0;
    while (k < MAX_FACADE_ROWS && ground.get(c, r + k + 1) === 'building') k++;
    const rows = buildings[buildingAt.get(c, r + k)!]?.floors ?? 2;
    return { k, rows, roof: k >= rows };
  };

  /** Roof tiles of a building: facade rows excluded. */
  const isRoofOf = (id: number, c: number, r: number) => ground.get(c, r) === 'building' && buildingAt.get(c, r) === id && facadeOf(c, r).roof;
  /** Bounding box of each building's roof tiles, by building id. */
  const roofBoxes = new Map<number, { w: number; h: number }>();
  const roofBox = (id: number) => {
    let box = roofBoxes.get(id);
    if (!box) {
      const roof = buildings[id].cells.filter(([c, r]) => isRoofOf(id, c, r));
      const span = (v: number[]) => (v.length ? Math.max(...v) - Math.min(...v) + 1 : 0);
      roofBoxes.set(id, (box = { w: span(roof.map(([c]) => c)), h: span(roof.map(([, r]) => r)) }));
    }
    return box;
  };
  /**
   * Piece of a pitched roof at a roof tile. The ridge runs along the roof's longer side, through the middle of the roof tiles
   * across it (counted along this tile's own run, so L-shaped roofs get a ridge in each wing); a hipped roof's ridge ends and a
   * skillion roof's high edge are handled below.
   */
  const roofSlopeAt = (id: number, c: number, r: number): RoofSlope | undefined => {
    const b = buildings[id];
    if (!b.roofShape || b.roofShape === 'flat') return undefined;
    const box = roofBox(id);
    const horiz = box.w >= box.h; // ridge runs east-west
    const [ac, ar] = horiz ? [0, 1] : [1, 0]; // direction across the ridge
    const run = (dir: number) => {
      let n = 0;
      while (n < 64 && isRoofOf(id, c + ac * dir * (n + 1), r + ar * dir * (n + 1))) n++;
      return n;
    };
    const before = run(-1);
    const total = before + run(1) + 1;
    const ridge = Math.floor((total - 1) / 2);
    const along = (dir: number) => {
      let n = 0;
      while (n < 64 && isRoofOf(id, c + (horiz ? dir * (n + 1) : 0), r + (horiz ? 0 : dir * (n + 1)))) n++;
      return n;
    };
    const ridgeKind: RoofSlope = horiz ? 'ridgeH' : 'ridgeV';
    if (b.roofShape === 'skillion') return before === 0 ? ridgeKind : 'dark';
    if (before < ridge) return 'light';
    if (before === ridge) {
      if (b.roofShape === 'hipped') {
        const [a, z] = [along(-1), along(1)];
        if (a + z >= 2) {
          if (a === 0) return 'light';
          if (z === 0) return 'dark';
        }
      }
      return ridgeKind;
    }
    return b.dormers && horiz && before < total - 1 && hash(c, r, 71) < 0.4 ? 'dormer' : 'dark';
  };

  // A `service` way that mostly lies inside a building or a car park would carve into it, so it is left out. Parking aisles are only tested against car parks:
  // the lot is painted asphalt anyway and `layoutLot` makes its own aisles, so a drawn aisle would only take stalls away.
  const buriedService = new Set<number>();
  {
    const ring = (e: OsmWay) => e.geometry.map(toTile);
    const polys = els.filter((e): e is OsmWay => e.type === 'way' && !!e.geometry?.length);
    const parkings = polys.filter((e) => tag(e, 'amenity') === 'parking').map(ring);
    const covers = [...polys.filter((e) => !!tag(e, 'building')).map(ring), ...parkings];
    for (const w of els) {
      if (w.type !== 'way' || tag(w, 'highway') !== 'service' || !w.geometry || w.geometry.length < 2) continue;
      const among = tag(w, 'service') === 'parking_aisle' ? parkings : covers;
      const pts = w.geometry.map(toTile);
      const mids = pts.slice(1).map(([x, y], k) => [(x + pts[k][0]) / 2, (y + pts[k][1]) / 2]);
      if (mids.filter(([x, y]) => among.some((poly) => pointInPolygon(x, y, poly))).length > mids.length / 2) buriedService.add(w.id);
    }
    console.log(`Service ways left out (inside buildings or car parks): ${buriedService.size}`);
  }

  // Roads: wide first, so narrower streets that share tiles keep their own surface.
  const roads = els
    .filter((e): e is OsmWay => e.type === 'way')
    .filter((w) => {
      const hw = isTransitStreet(w) ? 'residential' : w.tags?.highway;
      return isDrawnRoad(hw, w.tags) && !buriedService.has(w.id) && w.tags?.area !== 'yes' && (!w.tags?.tunnel || w.tags.tunnel === 'building_passage') && w.tags?.covered !== 'yes';
    })
    .map((w) => (isTransitStreet(w) ? { ...w, tags: { ...w.tags, highway: 'residential' } } : w))
    .sort((a, b) => roadWidth(b.tags!) - roadWidth(a.tags!));
  const straightRoad = new Map<OsmWay, Vec[]>();
  const vecRoad = new Grid<'paving' | 'grass' | undefined>(cols, rows, undefined);
  const vectorRoads: VectorRoad[] = [];
  // A street that simply stops (no other road or bike way touches its last node; footways don't count) ends square too, not in a half-circle.
  const waysAtNode = new Map<number, number>();
  for (const w of els) if (w.type === 'way' && w.tags?.highway && ((isDrawnRoad(w.tags.highway, w.tags) && !buriedService.has(w.id)) || isBikeWay(w) || isTransitStreet(w)) && w.nodes) for (const n of new Set(w.nodes)) waysAtNode.set(n, (waysAtNode.get(n) ?? 0) + 1);
  // Nodes shared by footways, paths and cycleways (crossing links excluded, they are not drawn): where one of them carries on from a path's end.
  const pathsAtNode = new Map<number, Set<number>>();
  for (const w of els)
    if (w.type === 'way' && w.nodes && /^(footway|path|cycleway|bridleway|steps)$/.test(w.tags?.highway ?? '') && w.tags?.footway !== 'crossing' && !w.tags?.crossing)
      for (const n of w.nodes) pathsAtNode.set(n, (pathsAtNode.get(n) ?? new Set<number>()).add(w.id));
  const continuesAt = (w: OsmWay, end: 0 | 1): boolean => {
    const node = w.nodes?.[end ? w.nodes.length - 1 : 0];
    return node !== undefined && [...(pathsAtNode.get(node) ?? [])].some((id) => id !== w.id);
  };
  const bikeWays = els.filter((w): w is OsmWay => w.type === 'way' && isBikeWay(w) && !tag(w, 'tunnel') && tag(w, 'area') !== 'yes' && !underground(w));
  // How many drawn ways (streets and bike ways) use each node, for `weldEnds`.
  const drawnAtNode = new Map<number, number>();
  for (const w of [...roads, ...bikeWays]) for (const n of new Set(w.nodes ?? [])) drawnAtNode.set(n, (drawnAtNode.get(n) ?? 0) + 1);
  const roadRaw = roads.map((w) => w.geometry.map(toTile));
  const roadHalf = roads.map((w) => (roadWidth(w.tags!) * TILE_SIZE) / 2);
  const weldedRoads = weldEnds(roads, roadRaw, straightenLines(roadRaw), drawnAtNode);
  snapLooseEnds(roads, weldedRoads, drawnAtNode, roads.map((w, i) => ({ way: w, line: weldedRoads[i], half: roadHalf[i] }))).forEach((line, i) => straightRoad.set(roads[i], line));
  // Forks: where one wide street ends at a node and two narrower streets leave it on the far side (a two-way street splitting into two one-lane
  // carriageways), the legs would both start on the wide street's centreline and the kerb would step in, then flare out. Start each leg half
  // the width difference to its own side instead, so together they cover the wide street's width at the split and then diverge.
  {
    const at = new Map<number, OsmWay[]>();
    for (const w of roads) if (w.nodes?.length === w.geometry.length && !w.tags?.bridge) for (const n of [w.nodes[0], w.nodes[w.nodes.length - 1]]) at.set(n, [...(at.get(n) ?? []), w]);
    const leaving = (w: OsmWay, n: number): Vec => {
      const l = straightRoad.get(w)!;
      const [a, b] = w.nodes![0] === n ? [l[0], l[1]] : [l[l.length - 1], l[l.length - 2]];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
    };
    for (const [n, ws] of at) {
      if (ws.length !== 3) continue;
      const sorted = [...ws].sort((x, y) => roadWidth(y.tags!) - roadWidth(x.tags!));
      const [big, ...legs] = sorted;
      const diff = (roadWidth(big.tags!) - roadWidth(legs[0].tags!)) * TILE_SIZE;
      if (diff <= 0 || roadWidth(legs[0].tags!) !== roadWidth(legs[1].tags!) || big.nodes![0] === big.nodes![big.nodes!.length - 1]) continue;
      const db = leaving(big, n);
      const dirs = legs.map((l) => leaving(l, n));
      if (dirs.some((d) => d[0] * db[0] + d[1] * db[1] > -0.8)) continue; // both legs must carry on from the wide street
      const sides = dirs.map((d) => Math.sign(d[0] * -db[1] + d[1] * db[0]));
      if (sides[0] === sides[1]) continue;
      legs.forEach((l, i) => {
        const line = straightRoad.get(l)!;
        const k = l.nodes![0] === n ? 0 : line.length - 1;
        const off = ((sides[i] * diff) / 2) / TILE_SIZE;
        line[k] = [line[k][0] + -db[1] * off, line[k][1] + db[0] * off];
      });
    }
  }
  // An asphalt street whose end lies inside the carriageway of a cobbled street it does not share a node with (OSM ends it a few metres past the
  // cobbled cross street) would stretch asphalt across the cobbles: pull the end back to just inside that street's near edge (a few px, so it still counts as joining it), so the cobbles run through.
  for (const w of roads) {
    if (!w.nodes || w.nodes.length !== w.geometry.length || w.tags?.bridge || (w.tags?.tunnel && w.tags.tunnel !== 'building_passage')) continue;
    const isCobble = (o: OsmWay) => (o.tags!.surface ? COBBLE_SURFACES.has(o.tags!.surface) : o.tags!.highway === 'pedestrian' || o.tags!.highway === 'living_street');
    if (isCobble(w)) continue;
    const line = straightRoad.get(w)!;
    for (const end of [0, 1] as const) {
      const k = end ? line.length - 1 : 0;
      const node = w.nodes[end ? w.nodes.length - 1 : 0];
      // Not where another asphalt street ends at this node (that is a street carrying on across the cobbles: both ends would have to move).
      if (roads.some((o) => o !== w && !isCobble(o) && o.nodes && (o.nodes[0] === node || o.nodes[o.nodes.length - 1] === node))) continue;
      // Cobbled streets that end at this node continue from it; the ones that pass through it (or by it) are what the asphalt must stop short of.
      const others = roads.filter((o) => o !== w && isCobble(o) && !o.tags!.bridge && o.nodes && o.nodes[0] !== node && o.nodes[o.nodes.length - 1] !== node);
      const gap = (p: Vec): number => {
        let worst = Infinity;
        for (const o of others) {
          const ol = straightRoad.get(o)!;
          const half = (roadWidth(o.tags!) * TILE_SIZE) / 2;
          for (let i = 1; i < ol.length; i++) {
            const [ax, ay] = ol[i - 1];
            const [bx, by] = ol[i];
            const l2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1e-9;
            const u = Math.max(0, Math.min(1, ((p[0] - ax) * (bx - ax) + (p[1] - ay) * (by - ay)) / l2));
            worst = Math.min(worst, Math.hypot(p[0] - (ax + u * (bx - ax)), p[1] - (ay + u * (by - ay))) * TILE_SIZE - half);
          }
        }
        return worst;
      };
      if (gap(line[k]) > -4) continue; // not (clearly) inside a cobbled street
      // Walk back along the street, dropping points it passes, until the end is outside the cobbled carriageway.
      const trial = line.map((p) => [...p] as Vec);
      let moved = 0;
      while (gap(trial[end ? trial.length - 1 : 0]) <= -4 && moved < 64 && trial.length > 1) {
        const ei = end ? trial.length - 1 : 0;
        const ni = end ? ei - 1 : ei + 1;
        const d = Math.hypot(trial[ni][0] - trial[ei][0], trial[ni][1] - trial[ei][1]) * TILE_SIZE;
        if (d <= 1.5) {
          if (trial.length === 2) break;
          trial.splice(ei, 1);
        } else {
          trial[ei] = [trial[ei][0] + (trial[ni][0] - trial[ei][0]) / d, trial[ei][1] + (trial[ni][1] - trial[ei][1]) / d];
        }
        moved++;
      }
      if (gap(trial[end ? trial.length - 1 : 0]) > -4 && trial.length > 1) line.splice(0, line.length, ...trial);
    }
  }
  const roadEnds = new Map<number, Vec>();
  for (const w of roads) if (w.nodes?.length === w.geometry.length) for (const [n, k] of [[w.nodes[0], 0], [w.nodes[w.nodes.length - 1], -1]] as const) roadEnds.set(n, straightRoad.get(w)!.at(k)!);
  const roadKind = (w: OsmWay): 'asphalt' | 'cobble' => {
    const t = w.tags!;
    const surface = t.surface ?? (t.highway === 'pedestrian' || t.highway === 'living_street' ? 'sett' : 'asphalt');
    return COBBLE_SURFACES.has(surface) ? 'cobble' : 'asphalt';
  };
  // Where a street continues end to end as a different surface (asphalt into cobble), both ends are cut square instead of
  // rounded, so the surface changes along a straight line rather than in an arch.
  const roadsAtNode = new Map<number, OsmWay[]>();
  for (const w of roads) if (w.nodes?.length === w.geometry.length) for (const n of [w.nodes[0], w.nodes[w.nodes.length - 1]]) roadsAtNode.set(n, [...(roadsAtNode.get(n) ?? []), w]);
  /** Which ends of a way touch no other street or bike way: only those are extended over the water (a neighbour continues from the others). */
  const deadEnds = (w: OsmWay): [boolean, boolean] => [(waysAtNode.get(w.nodes?.[0] ?? -1) ?? 0) <= 1, (waysAtNode.get(w.nodes?.[(w.nodes?.length ?? 1) - 1] ?? -1) ?? 0) <= 1];
  // Ends that stop at a dead end, or where every other street there is the other surface, are cut square to the street. Where one
  // street of the other surface ends in a fork (a cobbled street meeting two asphalt legs), the legs are cut along that street's end
  // line instead (`normal`, pointing into the other surface), so the surface changes along one straight line.
  const capAt = (w: OsmWay, node: number): { flat: boolean; normal?: Vec } => {
    if ((waysAtNode.get(node) ?? 0) <= 1) return { flat: true };
    const others = (roadsAtNode.get(node) ?? []).filter((o) => o !== w);
    // Unit vector leaving `node` along a street.
    const away = (road: OsmWay): Vec => {
      const line = straightRoad.get(road)!;
      const [a, b] = road.nodes![0] === node ? [line[0], line[1]] : [line[line.length - 1], line[line.length - 2]];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    };
    const mine = away(w);
    // Two streets end to end (a bend, or a change of surface): both are cut along the line that bisects the bend, so the joint is a
    // clean mitre (square across when the street just carries on).
    if (others.length === 1) {
      const o = away(others[0]);
      const [nx, ny] = [o[0] - mine[0], o[1] - mine[1]];
      const l = Math.hypot(nx, ny);
      return l > 0.3 ? { flat: true, normal: [nx / l, ny / l] } : { flat: true };
    }
    // A junction of three or more where one street of the same kind and width carries on from this one with a gentle bend (a roundabout ring
    // passing an entrance, a street bending at a crossing): the two are cut along the bisector like a plain bend, otherwise the squared
    // ends leave a wedge on the outside of the turn that shows as a bump in whatever lies there (the island of a roundabout).
    const carry = others.filter((o) => {
      if (roadKind(o) !== roadKind(w) || roadWidth(o.tags!) !== roadWidth(w.tags!)) return false;
      const d = away(o);
      return d[0] * mine[0] + d[1] * mine[1] < -0.7;
    });
    if (carry.length === 1) {
      const o = away(carry[0]);
      const [nx, ny] = [o[0] - mine[0], o[1] - mine[1]];
      const l = Math.hypot(nx, ny);
      if (l > 0.3) return { flat: true, normal: [nx / l, ny / l] };
    }
    // A junction of three or more: where one street of the other surface ends in a fork (a cobbled street meeting two asphalt legs),
    // the legs are cut along that street's end line, but only when it really runs on from this one (a side street must not cut anything off).
    const diff = others.filter((o) => roadKind(o) !== roadKind(w));
    if (diff.length === 1 && others.length >= 2) {
      const normal = away(diff[0]);
      if (mine[0] * normal[0] + mine[1] * normal[1] < -0.5) return { flat: true, normal };
    }
    // Otherwise square across: no street ends in a half-circle.
    return { flat: true };
  };
  for (const w of roads) {
    const t = w.tags!;
    const kind = roadKind(w);
    const capStart = w.nodes ? capAt(w, w.nodes[0]) : { flat: false };
    const capEnd = w.nodes ? capAt(w, w.nodes[w.nodes.length - 1]) : { flat: false };
    const width = roadWidth(t);
    // Every road is also painted into `ground` (so every later step still sees a road), but where that covers open ground the emitted
    // tile is the paving/grass underneath (`vecRoad`), and the game strokes the road from the centreline in the `roadshapes` layer.
    // Bridges stay on tiles.
    // Bridges too are vector decks (over water, with railings), whatever their direction: a tile deck met the vector road at each end in a seam.
    const vectorBridge = !!t.bridge;
    {
      const run = { pts: straightRoad.get(w)! };
      const caps = {
        flatStart: capStart.flat,
        flatEnd: capEnd.flat,
        ...(capStart.normal ? { startNormal: capStart.normal } : {}),
        ...(capEnd.normal ? { endNormal: capEnd.normal } : {}),
      };
      strokeLine(ground, run.pts, width, (c, r) => {
        const before = ground.get(c, r);
        if (kind === 'cobble' && before === 'asphalt') return; // a cobbled street ends flush against an asphalt road instead of poking into it
        if (vectorBridge && before === 'water') return; // the deck of an oblique bridge is drawn over the water, which stays water underneath
        if (before === 'paving' || before === 'grass') vecRoad.set(c, r, before);
        else if (before === 'building') vecRoad.set(c, r, 'paving'); // roads cut through buildings; the vector road is drawn over what is left
        ground.set(c, r, kind);
        roadStroked.set(c, r, true);
        if (width >= MAIN_ROAD_TILES && kind === 'asphalt') mainRoad.set(c, r, true);
      }, caps);
      vectorRoads.push({ ...caps, ...(vectorBridge ? { bridge: true } : {}), key: `road:way/${w.id}#${vectorRoads.length}`, osm: `way/${w.id}`, kind: UNPAVED.has(t.surface ?? '') && !vectorBridge ? 'gravel' : kind, highway: t.highway, widthPx: width * TILE_SIZE, points: (vectorBridge ? extendBridgeEnds(ground, run.pts, width, deadEnds(w)) : run.pts).map(([x, y]) => [Math.round(x * TILE_SIZE * 10) / 10, Math.round(y * TILE_SIZE * 10) / 10] as Vec) });
    }
  }

  // Roundabout centres (people don't walk across the carriageway to the middle); `islands` is filled by the pedestrian refuges below.
  const islands: RoadIsland[] = [];
  const roundabouts: Roundabout[] = [];
  {
    const isRing = (w: OsmWay) => w.tags?.junction === 'circular' || w.tags?.junction === 'roundabout';
    // Only closed rings count: `junction=circular` is also used for open slip roads and ramps, which have no islands.
    const ringWays = roads.filter((w) => isRing(w) && w.nodes?.length === w.geometry.length);
    const parent = new Map<OsmWay, OsmWay>();
    const find = (w: OsmWay): OsmWay => (parent.get(w) === w || !parent.has(w) ? w : find(parent.get(w)!));
    ringWays.forEach((w) => parent.set(w, w));
    const wayAtEnd = new Map<number, OsmWay[]>();
    for (const w of ringWays) for (const n of [w.nodes![0], w.nodes![w.nodes!.length - 1]]) wayAtEnd.set(n, [...(wayAtEnd.get(n) ?? []), w]);
    for (const ws of wayAtEnd.values()) for (const w of ws) parent.set(find(w), find(ws[0]));
    const closed = (root: OsmWay) =>
      ringWays.filter((w) => find(w) === root).every((w) => [w.nodes![0], w.nodes![w.nodes!.length - 1]].every((n) => (wayAtEnd.get(n) ?? []).length + (w.nodes![0] === w.nodes![w.nodes!.length - 1] ? 1 : 0) === 2));
    // Walkable-free middle of every closed ring: people don't stroll across the carriageway to the centre.
    const roots = [...new Set(ringWays.map(find))].filter(closed);
    for (const root of roots) {
      const ws = ringWays.filter((w) => find(w) === root);
      const pts = ws.flatMap((w) => w.geometry.map((g) => toTile(g)));
      const cx = pts.reduce((a, q) => a + q[0], 0) / pts.length;
      const cy = pts.reduce((a, q) => a + q[1], 0) / pts.length;
      const half = Math.max(...ws.map((w) => (roadWidth(w.tags!) * TILE_SIZE) / 2));
      const inner = Math.min(...pts.map((q) => Math.hypot(q[0] - cx, q[1] - cy) * TILE_SIZE)) - half;
      if (inner >= 3) roundabouts.push({ key: `roundabout:way/${ws[0].id}`, x: Math.round(cx * TILE_SIZE * 10) / 10, y: Math.round(cy * TILE_SIZE * 10) / 10, r: Math.round(inner * 10) / 10 });
    }
    console.log(`Roundabout centres: ${roundabouts.length}`);
  }

  // Pedestrian refuges: every `crossing:island=yes` node on a road gets a pair of islands in the middle of the carriageway, either side of the
  // zebra's gap. They go into the same `islands` layer as splitter islands (the game carves them out of the road shapes). Skipped where the road is
  // too narrow, on bridges, near a junction (the piece is shortened to fit) and where tram rails run along the road.
  {
    const crossings = new Set<number>();
    for (const e of els) if (e.type === 'node' && e.tags?.highway === 'crossing' && e.tags['crossing:island'] === 'yes') crossings.add(e.id);
    const roadNodeCount = new Map<number, number>();
    for (const w of roads) if (w.nodes) for (const n of new Set(w.nodes)) roadNodeCount.set(n, (roadNodeCount.get(n) ?? 0) + 1);
    const tramLines = els.filter((e): e is OsmWay => e.type === 'way' && tag(e, 'railway') === 'tram').map((w) => w.geometry.map((p) => ({ x: toTile(p)[0] * TILE_SIZE, y: toTile(p)[1] * TILE_SIZE })));
    const segDist = (x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
    };
    const why: Record<string, number> = {};
    const skip = (reason: string) => void (why[reason] = (why[reason] ?? 0) + 1);
    let made = 0;
    for (const node of crossings) {
      const w = roads.find((r) => r.nodes?.includes(node) && r.nodes.length === r.geometry.length);
      if (!w) {
        skip('not on a drawn road');
        continue;
      }
      if (w.tags!.bridge) {
        skip('bridge');
        continue;
      }
      if (roadWidth(w.tags!) < REFUGE_MIN_ROAD_TILES + 1) {
        skip('road too narrow');
        continue;
      }
      if (roadNodeCount.get(node) !== 1) {
        skip('junction');
        continue;
      }
      const line = straightRoad.get(w)!.map(([x, y]) => ({ x: x * TILE_SIZE, y: y * TILE_SIZE }));
      const i = w.nodes!.indexOf(node);
      const at = line[i];
      if (at.x < 0 || at.y < 0 || at.x > cols * TILE_SIZE || at.y > rows * TILE_SIZE) {
        skip('outside the map');
        continue;
      }
      if (tramLines.some((t) => t.slice(1).some((p, k) => segDist(at.x, at.y, t[k], p) < REFUGE_TRAM_CLEARANCE_PX))) {
        skip('tram rails');
        continue;
      }
      const half = (roadWidth(w.tags!) * TILE_SIZE) / 2;
      const width = roadWidth(w.tags!) >= 5 ? REFUGE_WIDTH_PX : REFUGE_WIDTH_PX * 0.7;
      for (const dir of [1, -1]) {
        const next = line[Math.max(0, Math.min(line.length - 1, i + dir))];
        const l = Math.hypot(next.x - at.x, next.y - at.y);
        if (!l) continue;
        const [dx, dy] = [((next.x - at.x) / l) * 1, ((next.y - at.y) / l) * 1];
        // Room along the road before the next junction node (or the way's end), minus what a junction itself takes.
        let room = 0;
        for (let k = i; k + dir >= 0 && k + dir < line.length; k += dir) {
          room += Math.hypot(line[k + dir].x - line[k].x, line[k + dir].y - line[k].y);
          if ((roadNodeCount.get(w.nodes![k + dir]) ?? 0) > 1) {
            room -= half + REFUGE_TRAM_CLEARANCE_PX / 3;
            break;
          }
        }
        const length = Math.min(REFUGE_LENGTH_PX, room - REFUGE_GAP_HALF_PX - 2);
        if (length < 10) continue;
        const [h, g] = [width / 2, REFUGE_GAP_HALF_PX];
        // Flat base facing the crossing, blunt rounded end away from it.
        const local: Vec[] = [[g, -h], [g + length * 0.75, -h], [g + length, -h * 0.4], [g + length, h * 0.4], [g + length * 0.75, h], [g, h]];
        // The overlay only carves vector roads: over a road drawn from tiles the island would be solid but invisible.
        const onVector = (x: number, y: number) => !!vecRoad.get(Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE));
        const poly = local.map(([u, v]) => [at.x + dx * u - dy * v, at.y + dy * u + dx * v] as Vec);
        if (!poly.every(([x, y]) => onVector(x, y))) {
          skip('on a tile-drawn road');
          continue;
        }
        islands.push({
          key: `island:node/${node}#${dir > 0 ? 'a' : 'b'}`,
          osm: `node/${node}`,
          rule: 'crossing.island',
          points: local.map(([u, v]) => [Math.round((at.x + dx * u - dy * v) * 10) / 10, Math.round((at.y + dy * u + dx * v) * 10) / 10] as Vec),
        });
        made++;
      }
    }
    console.log(`Crossing islands: ${crossings.size} tagged, ${made} island pieces; skipped: ${JSON.stringify(why)}`);
  }

  // Tree-lined pavement beside the Resecentrum tram stop (see STOP_PAVEMENT_TREES): the strip between the carriageways north and south of the tree row.
  let stopFence: Vec[] | undefined;
  {
    const trees = els
      .flatMap((e) => (e.type === 'node' && STOP_PAVEMENT_TREES.includes(e.id) ? [toTile(e).map((v) => v * TILE_SIZE) as Vec] : []))
      .sort((a, b) => a[0] - b[0]);
    if (trees.length > 1) {
      const x0 = trees[0][0] - 8;
      const x1 = trees[trees.length - 1][0] + 8;
      const yTree = trees.reduce((t, p) => t + p[1], 0) / trees.length;
      // Where a (near-horizontal) road's centreline crosses x.
      const centreAt = (road: VectorRoad, x: number): number | undefined => {
        for (let i = 0; i + 1 < road.points.length; i++) {
          const [a, b] = [road.points[i], road.points[i + 1]];
          if (a[0] !== b[0] && x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0])) return a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
        }
        return undefined;
      };
      // The strip between the carriageways at x (undefined where there is none), sampled along the row so the island follows the road edges.
      const stripAt = (x: number): [number, number] | undefined => {
        let north = -Infinity;
        let south = Infinity;
        for (const road of vectorRoads) {
          const y = road.kind === 'asphalt' && !road.bridge ? centreAt(road, x) : undefined;
          if (y === undefined) continue;
          if (y < yTree + 6) north = Math.max(north, y + road.widthPx / 2);
          else south = Math.min(south, y - road.widthPx / 2);
        }
        return south - north > 3 && south - north < 40 ? [north, south] : undefined;
      };
      const samples: { x: number; north: number; south: number }[] = [];
      for (let x = x0; x <= x1 + 4; x += 4) {
        const strip = stripAt(Math.min(x, x1));
        if (strip) samples.push({ x: Math.min(x, x1), north: strip[0], south: strip[1] });
      }
      if (samples.length > 1) {
        const r = (v: number) => Math.round(v * 10) / 10;
        const poly = [...thinLine(samples.map((p) => [p.x, p.north] as Vec), 0.6), ...thinLine(samples.map((p) => [p.x, p.south] as Vec), 0.6).reverse()];
        islands.push({ key: `island:node/${STOP_PAVEMENT_TREES[0]}`, osm: STOP_PAVEMENT_TREES.map((n) => `node/${n}`).join(' '), rule: 'stop.pavement', points: poly.map(([x, y]) => [r(x), r(y)] as Vec) });
        stopFence = samples.map((p) => [r(p.x), r(p.south - 1)] as Vec);
      } else console.log('Stop pavement: no strip between the roads, skipped');
    }
  }

  // Drottninggatan always has a footway along both sides of the street and its tram tracks: buildings that
  // touch the carriageway give up their outermost tile so there is somewhere to walk.
  let sidewalkTiles = 0;
  for (const w of roads) {
    if (w.tags!.name !== 'Drottninggatan') continue;
    strokeLine(ground, straightRoad.get(w)!, roadWidth(w.tags!) + 2 * DROTTNING_SIDEWALK_TILES, (c, r) => {
      const g = ground.get(c, r);
      if (g !== 'building' && g !== 'grass') return;
      ground.set(c, r, 'paving');
      buildingAt.set(c, r, -1);
      sidewalkTiles++;
    });
  }
  console.log(`Drottninggatan sidewalk: ${sidewalkTiles} tiles added`);

  // Trams: tracks (drawn by the game from the 'tram' object layer), bridge decks, platforms.
  const tramTracks = els.filter((e): e is OsmWay => e.type === 'way' && tag(e, 'railway') === 'tram' && !tag(e, 'tunnel'));
  // Tram bridges get a vector deck like the road bridges (a tile deck would put tile railings across the road deck beside it).
  for (const w of tramTracks)
    if (tag(w, 'bridge'))
      vectorRoads.push({
        bridge: true,
        key: `tramdeck:way/${w.id}#${vectorRoads.length}`,
        osm: `way/${w.id}`,
        kind: 'asphalt',
        highway: 'tram',
        widthPx: Math.round(TRAM_BRIDGE_M / METRES_PER_TILE) * TILE_SIZE,
        points: w.geometry.map(toTile).map(([x, y]) => [Math.round(x * TILE_SIZE * 10) / 10, Math.round(y * TILE_SIZE * 10) / 10] as Vec),
        flatStart: true,
        flatEnd: true,
      });
  for (const el of els) {
    const isPlatform = tag(el, 'railway') === 'platform' || tag(el, 'highway') === 'platform' || tag(el, 'public_transport') === 'platform';
    if (!isPlatform || el.type === 'node') continue;
    const rings = ringsOf(el);
    if (rings.length) fillRings(ground, rings, (c, r) => ground.get(c, r) !== 'building' && ground.set(c, r, 'platform'));
    else if (el.type === 'way') strokeLine(ground, el.geometry.map(toTile), 1, (c, r) => ground.get(c, r) !== 'building' && ground.set(c, r, 'platform'));
  }
  // Which tram lines use each track, from the route relations.
  const linesOfWay = new Map<number, Set<string>>();
  for (const el of els)
    if (el.type === 'relation' && tag(el, 'route') === 'tram' && tag(el, 'ref'))
      for (const m of el.members)
        if (m.type === 'way') {
          if (!linesOfWay.has(m.ref)) linesOfWay.set(m.ref, new Set());
          linesOfWay.get(m.ref)!.add(tag(el, 'ref')!);
        }
  const tramStops = els.filter((e): e is OsmNode => e.type === 'node' && tag(e, 'railway') === 'tram_stop' && !!tag(e, 'name'));

  // A footway deck beside a bridge stops where the bridge does, but the quay can lie a few px further on (the shore is oblique to the bridge): keep the deck
  // going straight (along its end tangent) until the tile it would enter is not water, plus a little under the land, so the sidewalk meets the quay cleanly.
  const extendOverWater = (pts: Vec[]): Vec[] => {
    const out = pts.map(([x, y]) => [x, y] as Vec);
    const waterAt = (x: number, y: number) => ground.get(Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE)) === 'water';
    for (const end of [0, out.length - 1]) {
      const from = out[end];
      const next = out[end === 0 ? 1 : out.length - 2];
      const l = Math.hypot(from[0] - next[0], from[1] - next[1]);
      if (!l) continue;
      const [dx, dy] = [(from[0] - next[0]) / l, (from[1] - next[1]) / l];
      let d = 0;
      while (d < WALKWAY_EXTEND_PX && waterAt(from[0] + dx * (d + 4), from[1] + dy * (d + 4))) d += 4;
      if (d > 0) {
        d += WALKWAY_TUCK_PX;
        out[end] = [Math.round((from[0] + dx * d) * 10) / 10, Math.round((from[1] + dy * d) * 10) / 10];
      }
    }
    return out;
  };
  // Bike lanes: highway=cycleway ways, plus paths/footways signed for bicycles (bicycle=designated, segregated or not), laid on open ground beside the roads (between road and sidewalk), never over roads
  // or buildings. Those on a bridge also cross water.
  // Every lane is emitted as a polyline (layer `lanes`) and the game strokes it at pixel resolution; its cells stay what they were
  // underneath (and are remembered in `laneVector` so trees and lamps keep off them).
  let passageTiles = 0;
  const lanes: VectorLane[] = [];
  const raisedLanes: VectorLane[] = [];
  const laneTargets: RoadTarget[] = roads.map((w, i) => ({ way: w, line: straightRoad.get(w)!, half: roadHalf[i] }));
  const laneVector = new Grid<boolean>(cols, rows, false);
  const bikeRaw = bikeWays.map((w) => simplifyLine(w.geometry.map(toTile), BIKE_LANE_SIMPLIFY_TILES));
  const bikeWelded = weldEnds(bikeWays, bikeRaw, straightenLines(bikeRaw), drawnAtNode, roadEnds);
  const bikeLines = snapLooseEnds(bikeWays, bikeWelded, drawnAtNode, roads.map((w, i) => ({ way: w, line: straightRoad.get(w)!, half: roadHalf[i] })));
  // A lane end that stops inside another lane's band (a branch joining a through path) would show a rounded cap sticking out past it: run the end
  // onto the other lane's centreline and cut it square, so nothing pokes out. Distances in tiles; `joined[i]` = [start, end].
  const joined = bikeWays.map(() => [false, false] as [boolean, boolean]);
  bikeWays.forEach((w, wi) => {
    const line = bikeLines[wi];
    if (w.tags?.bridge || line.length < 2) return;
    for (const end of [0, 1] as const) {
      const at = line[end ? line.length - 1 : 0];
      let best: { d: number; q: Vec } | undefined;
      bikeWays.forEach((o, oi) => {
        if (oi === wi || o.tags?.bridge) return;
        const oHalf = Math.max(BIKE_LANE_MIN_TILES, (Number.parseFloat(tag(o, 'width') ?? '') || 0) / METRES_PER_TILE) / 2;
        const ol = bikeLines[oi];
        for (let k = 1; k < ol.length; k++) {
          const [ax, ay] = ol[k - 1];
          const [bx, by] = ol[k];
          const l2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1e-9;
          const u = Math.max(0, Math.min(1, ((at[0] - ax) * (bx - ax) + (at[1] - ay) * (by - ay)) / l2));
          const q: Vec = [ax + u * (bx - ax), ay + u * (by - ay)];
          const d = Math.hypot(at[0] - q[0], at[1] - q[1]);
          // Only the interior of the other lane counts (not its own end), and the end must lie within its band.
          if (u > 0 && u < 1 && d <= oHalf && (!best || d < best.d)) best = { d, q };
        }
      });
      if (!best) continue;
      line[end ? line.length - 1 : 0] = best.q;
      joined[wi][end] = true;
    }
  });
  bikeWays.forEach((w, wi) => {
    const onBridge = !!tag(w, 'bridge');
    const width = Math.max(BIKE_LANE_MIN_TILES, (Number.parseFloat(tag(w, 'width') ?? '') || 0) / METRES_PER_TILE);
    const line = bikeLines[wi];
    const vectorBridge = onBridge;
    {
      const run = { pts: line };
      strokeLine(ground, run.pts, width, (c, r) => laneVector.set(c, r, true));
      // A bike path whose centreline runs through a building is a passage (arcade, gate): open the building tiles along it.
      for (const [x, y] of samplePolyline(run.pts, 0.5)) {
        if (ground.get(Math.floor(x), Math.floor(y)) !== 'building') continue;
        strokeLine(ground, [[x, y], [x, y]], 2, (c, r) => {
          if (ground.get(c, r) !== 'building') return;
          ground.set(c, r, 'paving');
          buildingAt.set(c, r, -1);
          passageTiles++;
        });
      }
      // A lane that simply stops (nothing else touches its end node) ends square.
      const flatStart = joined[wi][0] || (!!w.nodes && (waysAtNode.get(w.nodes[0]) ?? 0) <= 1);
      const flatEnd = joined[wi][1] || (!!w.nodes && (waysAtNode.get(w.nodes[w.nodes.length - 1]) ?? 0) <= 1);
      lanes.push({ ...(flatStart ? { flatStart } : {}), ...(flatEnd ? { flatEnd } : {}), key: `lane:way/${w.id}#${lanes.length}`, osm: `way/${w.id}`, points: (vectorBridge ? extendBridgeEnds(ground, run.pts, width, deadEnds(w)) : run.pts).map(([x, y]) => [Math.round(x * TILE_SIZE * 10) / 10, Math.round(y * TILE_SIZE * 10) / 10] as Vec), widthPx: width * TILE_SIZE, ...(vectorBridge ? { bridge: true } : {}) });
      // A path overlapping a carriageway is drawn on top of the road: a narrower copy of that stretch, square-ended, run on to where it leaves the road.
      if (!vectorBridge) {
        const runs = raisedRuns(run.pts, (width * TILE_SIZE) / 2, laneTargets);
        [...runs, ...raisedStubs(run.pts, laneTargets, runs, [continuesAt(w, 0), continuesAt(w, 1)])].forEach((pts, n) =>
          raisedLanes.push({ flatStart: true, flatEnd: true, raised: true, key: `lane:way/${w.id}#${lanes.length - 1}+raised${n}`, osm: `way/${w.id}`, points: pts.map(([x, y]) => [Math.round(x * TILE_SIZE * 10) / 10, Math.round(y * TILE_SIZE * 10) / 10] as Vec), widthPx: Math.min(width, RAISED_WIDTH_TILES) * TILE_SIZE }),
        );
      }
      // A segregated shared path on a bridge (foot and bicycle designated): the lane is the cycle half, the footway runs beside it on the
      // side away from the carriageway, as a walkway deck.
      if (vectorBridge && tag(w, 'foot') === 'designated' && tag(w, 'segregated') === 'yes') {
        const pts = run.pts.map(([x, y]) => [x * TILE_SIZE, y * TILE_SIZE] as Vec);
        const mid = pts[Math.floor(pts.length / 2)];
        let nearest: Vec | undefined;
        let best = Infinity;
        for (const road of vectorRoads)
          if (road.kind !== 'walkway' && road.highway !== 'tram')
            for (let i = 1; i < road.points.length; i++) {
              const [ax, ay] = road.points[i - 1];
              const [bx, by] = road.points[i];
              const l2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1e-9;
              const t = Math.max(0, Math.min(1, ((mid[0] - ax) * (bx - ax) + (mid[1] - ay) * (by - ay)) / l2));
              const q: Vec = [ax + t * (bx - ax), ay + t * (by - ay)];
              const d = Math.hypot(mid[0] - q[0], mid[1] - q[1]);
              if (d < best) [best, nearest] = [d, q];
            }
        if (nearest && best < 200) {
          const [a0, a1] = [pts[0], pts[pts.length - 1]];
          const l = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) || 1;
          let [nx, ny] = [-(a1[1] - a0[1]) / l, (a1[0] - a0[0]) / l];
          if (nx * (mid[0] - nearest[0]) + ny * (mid[1] - nearest[1]) < 0) [nx, ny] = [-nx, -ny];
          const off = (width * TILE_SIZE) / 2 + (WALKWAY_TILES * TILE_SIZE) / 4;
          vectorRoads.push({
            bridge: true,
            key: `walk:way/${w.id}#beside${vectorRoads.length}`,
            osm: `way/${w.id}`,
            kind: 'walkway',
            highway: 'footway',
            widthPx: (WALKWAY_TILES * TILE_SIZE) / 2,
            points: extendOverWater(pts.map(([x, y]) => [Math.round((x + nx * off) * 10) / 10, Math.round((y + ny * off) * 10) / 10] as Vec)),
            flatStart: true,
            flatEnd: true,
          });
        }
      }
    }
  });
  console.log(`Bike lanes drawn on top of the road: ${raisedLanes.length} stretches`);
  console.log(`Bike lanes: ${lanes.length} drawn as vectors, ${passageTiles} building tiles opened as passages`);

  // Unpaved footways and paths (surface gravel, compacted, dirt...: mostly park paths) are gravel strips over the open ground they cross; they change nothing in
  // `ground`. Unpaved roads (service streets and the like) are already road shapes above, drawn as gravel instead of asphalt. Bike ways keep their lane look.
  const gravelWays = els.filter(
    (w): w is OsmWay =>
      w.type === 'way' && ['footway', 'path', 'bridleway', 'track'].includes(w.tags?.highway ?? '') && UNPAVED.has(w.tags?.surface ?? '') && !isBikeWay(w) &&
      !tag(w, 'bridge') && !tag(w, 'tunnel') && tag(w, 'area') !== 'yes' && !underground(w) && tag(w, 'access') !== 'private',
  );
  const gravelRaw = gravelWays.map((w) => simplifyLine(w.geometry.map(toTile), BIKE_LANE_SIMPLIFY_TILES));
  const gravelLines = weldEnds(gravelWays, gravelRaw, straightenLines(gravelRaw), drawnAtNode, roadEnds);
  gravelWays.forEach((w, i) => {
    const line = gravelLines[i];
    if (!line.some(([x, y]) => x >= 0 && y >= 0 && x <= cols && y <= rows)) return;
    const width = Math.min(GRAVEL_MAX_TILES, Math.max(GRAVEL_MIN_TILES, (Number.parseFloat(tag(w, 'width') ?? '') || GRAVEL_PATH_M) / METRES_PER_TILE));
    vectorRoads.push({
      flatStart: true,
      flatEnd: true,
      key: `gravel:way/${w.id}#${vectorRoads.length}`,
      osm: `way/${w.id}`,
      kind: 'gravel',
      highway: w.tags!.highway,
      widthPx: Math.round(width * TILE_SIZE * 10) / 10,
      points: line.map(([x, y]) => [Math.round(x * TILE_SIZE * 10) / 10, Math.round(y * TILE_SIZE * 10) / 10] as Vec),
    });
  });
  console.log(`Unpaved: ${vectorRoads.filter((r) => r.kind === 'gravel').length} gravel shapes (${gravelWays.length} paths, the rest roads)`);

  // Paved footways (highway=footway|path that isn't a bike way, unpaved, bridge or crossing): narrow paving strips over open ground, so a path across grass shows.
  // Over paving they are invisible; roads, lanes and gravel rank above them. They change nothing in `ground`.
  // A footbridge (or flight of steps) that crosses no water is a path over a ditch or a slope: a walkway deck is only drawn over water, so it would vanish. It is drawn as a plain footway instead.
  // Water also counts where only the outlines say so: a canal narrower than a tile is not water in `ground`.
  const waterGroups = new Map<string, Vec[][]>();
  for (const a of areaShapes) if (a.kind === 'water') waterGroups.set(a.group, [...(waterGroups.get(a.group) ?? []), a.points.map(([x, y]) => [x / TILE_SIZE, y / TILE_SIZE] as Vec)]);
  const inWaterOutline = (x: number, y: number, streams = true) => {
    for (const [group, rings] of waterGroups) if (streams || !group.startsWith('stream/')) if (rings.filter((r) => pointInPolygon(x, y, r)).length % 2 === 1) return true;
    return false;
  };
  /** Does the way run over water? `streams` = false counts only lakes and rivers, not the narrow streams drawn from `waterway` lines. */
  const crossesWater = (w: OsmWay, streams = true) => {
    const pts = w.geometry.map(toTile);
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) * 2));
      for (let k = 0; k <= n; k++) {
        const x = ax + ((bx - ax) * k) / n;
        const y = ay + ((by - ay) * k) / n;
        if ((ground.get(Math.floor(x), Math.floor(y)) === 'water' && (streams || !streamCells.get(Math.floor(x), Math.floor(y)))) || inWaterOutline(x, y, streams)) return true;
      }
    }
    return false;
  };
  // A wooden footbridge over a ditch, a slope or a stream (not a lake or river: those get the stone walkway deck) is a plank deck with handrails (`boardwalk`), as wide as the paths it joins; over water it is flagged `bridge`, so the deck is drawn over the water pixels.
  const isBoardwalk = (w: OsmWay) => !!tag(w, 'bridge') && tag(w, 'surface') === 'wood' && ['footway', 'path'].includes(tag(w, 'highway') ?? '') && !isBikeWay(w) && !crossesWater(w, false);
  // A footway is only left out as underground when it says so (`location=underground`, `covered`; `tunnel` and `indoor` are tested below): a bare `layer=-1` is a path dipping under a bridge or ramp.
  const buriedFootway = (w: OsmWay) => tag(w, 'location') === 'underground' || tag(w, 'covered') === 'yes';
  const footWays = els.filter(
    (w): w is OsmWay =>
      w.type === 'way' && ['footway', 'path'].includes(w.tags?.highway ?? '') && !UNPAVED.has(w.tags?.surface ?? '') && !isBikeWay(w) &&
      !['crossing', 'traffic_island'].includes(tag(w, 'footway') ?? '') && (!tag(w, 'bridge') || !crossesWater(w)) && !isBoardwalk(w) && !tag(w, 'tunnel') && !tag(w, 'indoor') && tag(w, 'area') !== 'yes' &&
      !buriedFootway(w) && tag(w, 'access') !== 'private' && tag(w, 'foot') !== 'no',
  );
  const footRaw = footWays.map((w) => simplifyLine(w.geometry.map(toTile), BIKE_LANE_SIMPLIFY_TILES));
  const footLines = weldEnds(footWays, footRaw, straightenLines(footRaw), drawnAtNode, roadEnds);
  footWays.forEach((w, i) => {
    const line = footLines[i];
    if (!line.some(([x, y]) => x >= 0 && y >= 0 && x <= cols && y <= rows)) return;
    const width = Math.min(FOOTWAY_MAX_TILES, Math.max(FOOTWAY_MIN_TILES, (Number.parseFloat(tag(w, 'width') ?? '') || FOOTWAY_M) / METRES_PER_TILE));
    vectorRoads.push({
      flatStart: true,
      flatEnd: true,
      key: `footway:way/${w.id}#${vectorRoads.length}`,
      osm: `way/${w.id}`,
      kind: 'footway',
      highway: w.tags!.highway,
      widthPx: Math.round(width * TILE_SIZE * 10) / 10,
      points: line.map(([x, y]) => [Math.round(x * TILE_SIZE * 10) / 10, Math.round(y * TILE_SIZE * 10) / 10] as Vec),
    });
  });
  console.log(`Footways: ${vectorRoads.filter((r) => r.kind === 'footway').length} paving strips (${footWays.length} ways)`);

  // Boardwalks: the plank deck takes the width of the widest gravel path or footway that shares one of its end nodes (else a gravel path's default), and each end is
  // snapped to the end of such a path within `BOARDWALK_SNAP_PX`, so the deck continues the path flush.
  {
    const wayById = new Map<number, OsmWay>();
    for (const w of els) if (w.type === 'way' && w.nodes) wayById.set(w.id, w as OsmWay);
    const joining = vectorRoads.filter((r) => r.kind === 'gravel' || r.kind === 'footway');
    const at = (node: number) => joining.filter((r) => wayById.get(Number(r.osm.split('way/')[1]))?.nodes?.includes(node));
    const boardWays = els.filter((w): w is OsmWay => w.type === 'way' && w.geometry?.length >= 2 && isBoardwalk(w) && !underground(w));
    for (const w of boardWays) {
      const line = w.geometry.map(toTile).map(([x, y]) => [x * TILE_SIZE, y * TILE_SIZE] as Vec);
      const ends = [0, line.length - 1];
      const joined = ends.map((e) => at(w.nodes![e === 0 ? 0 : w.nodes!.length - 1]));
      const widths = joined.flat().map((r) => r.widthPx);
      const widthPx = widths.length ? Math.max(...widths) : Math.round(Math.min(GRAVEL_MAX_TILES, Math.max(GRAVEL_MIN_TILES, GRAVEL_PATH_M / METRES_PER_TILE)) * TILE_SIZE * 10) / 10;
      ends.forEach((e, k) => {
        let best: Vec | undefined;
        let bd = BOARDWALK_SNAP_PX;
        for (const r of joined[k]) for (const p of [r.points[0], r.points[r.points.length - 1]]) {
          const d = Math.hypot(p[0] - line[e][0], p[1] - line[e][1]);
          if (d < bd) { bd = d; best = p; }
        }
        if (best) line[e] = [best[0], best[1]];
      });
      // Where exactly one path carries on from an end (a gentle bend, not a fork), deck and path are both cut along the bisector, so the joint is a clean mitre.
      const caps: { startNormal?: Vec; endNormal?: Vec } = {};
      ends.forEach((e, k) => {
        if (joined[k].length !== 1 || Math.abs(joined[k][0].widthPx - widthPx) > 1) return; // a path of another width: the deck just ends square across
        const r = joined[k][0];
        const idx = [0, r.points.length - 1].find((i) => Math.hypot(r.points[i][0] - line[e][0], r.points[i][1] - line[e][1]) < 1);
        if (idx === undefined) return;
        const unit = (a: Vec, b: Vec): Vec => {
          const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
        };
        const mine = unit(line[e], line[e === 0 ? 1 : e - 1]);
        const other = unit(r.points[idx], r.points[idx === 0 ? 1 : idx - 1]);
        if (mine[0] * other[0] + mine[1] * other[1] > -0.5) return;
        const [nx, ny] = [other[0] - mine[0], other[1] - mine[1]];
        const l = Math.hypot(nx, ny);
        if (l < 0.3) return;
        caps[e === 0 ? 'startNormal' : 'endNormal'] = [nx / l, ny / l];
        const back: Vec = [-nx / l, -ny / l];
        if (idx === 0) r.startNormal ??= back;
        else r.endNormal ??= back;
      });
      vectorRoads.push({
        flatStart: true,
        flatEnd: true,
        key: `boardwalk:way/${w.id}#${vectorRoads.length}`,
        osm: `way/${w.id}`,
        kind: 'boardwalk',
        ...(crossesWater(w) ? { bridge: true } : {}),
        highway: w.tags!.highway,
        widthPx,
        ...caps,
        points: line.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as Vec),
      });
    }
    console.log(`Boardwalks: ${vectorRoads.filter((r) => r.kind === 'boardwalk').length} plank decks`);
  }

  // Steps (highway=steps): a flight of stairs is a short strip with treads across it (kind `steps`), over open ground only. Steps on a bridge over water are decks (`bridge`) drawn over the water with treads.
  const stepWays = els.filter(
    (w): w is OsmWay =>
      w.type === 'way' && tag(w, 'highway') === 'steps' && w.geometry?.length >= 2 && !tag(w, 'tunnel') && !tag(w, 'indoor') &&
      !underground(w) && tag(w, 'access') !== 'private' && tag(w, 'foot') !== 'no',
  );
  stepWays.forEach((w) => {
    const line = w.geometry.map(toTile);
    if (!line.some(([x, y]) => x >= 0 && y >= 0 && x <= cols && y <= rows)) return;
    const width = Math.min(FOOTWAY_MAX_TILES, Math.max(FOOTWAY_MIN_TILES, (Number.parseFloat(tag(w, 'width') ?? '') || STEPS_M) / METRES_PER_TILE));
    vectorRoads.push({
      flatStart: true,
      flatEnd: true,
      ...(tag(w, 'bridge') && crossesWater(w) ? { bridge: true } : {}),
      key: `steps:way/${w.id}#${vectorRoads.length}`,
      osm: `way/${w.id}`,
      kind: 'steps',
      highway: 'steps',
      widthPx: Math.round(width * TILE_SIZE * 10) / 10,
      points: line.map(([x, y]) => [Math.round(x * TILE_SIZE * 10) / 10, Math.round(y * TILE_SIZE * 10) / 10] as Vec),
    });
  });
  console.log(`Steps: ${vectorRoads.filter((r) => r.kind === 'steps').length} flights (${stepWays.length} ways)`);

  // Pedestrian bridges (footways and plain paths with `bridge`, not already drawn as bike lanes): the sidewalks beside road bridges and the
  // footbridges, as vector walkway decks drawn over the water with railings.
  {
    const walkWays = els.filter(
      (w): w is OsmWay => w.type === 'way' && (tag(w, 'highway') === 'footway' || tag(w, 'highway') === 'path') && !!tag(w, 'bridge') && crossesWater(w) && !tag(w, 'tunnel') && tag(w, 'area') !== 'yes' && !isBikeWay(w) && !isBoardwalk(w) && !underground(w),
    );
    const walkLines = straightenLines(walkWays.map((w) => simplifyLine(w.geometry.map(toTile), BIKE_LANE_SIMPLIFY_TILES)));
    let walkShapes = 0;
    walkWays.forEach((w, wi) => {
      const line = walkLines[wi];
      if (line.length < 2) return;
      vectorRoads.push({
        bridge: true,
        key: `walk:way/${w.id}#${walkShapes++}`,
        osm: `way/${w.id}`,
        kind: 'walkway',
        highway: tag(w, 'highway')!,
        widthPx: WALKWAY_TILES * TILE_SIZE,
        points: extendOverWater(line.map(([x, y]) => [Math.round(x * TILE_SIZE * 10) / 10, Math.round(y * TILE_SIZE * 10) / 10] as Vec)),
        flatStart: true,
        flatEnd: true,
      });
    });
    console.log(`Pedestrian bridges: ${walkWays.length} ways drawn as vector decks`);
  }

  // Remove isolated road/asphalt specks: find connected components of road tiles and remove those smaller than threshold.
  // This eliminates floating asphalt blocks in cobble squares from small OSM ways (service roads, parking aisles, etc).
  const MIN_ROAD_COMPONENT_SIZE = 4;
  const visited = new Grid<boolean>(cols, rows, false);
  let removedSpecks = 0;
  const floodFillComponent = (startC: number, startR: number): [number, Vec[]] => {
    const stack = [[startC, startR]];
    const cells: Vec[] = [];
    while (stack.length) {
      const [c, r] = stack.pop()!;
      if (visited.get(c, r)) continue;
      visited.set(c, r, true);
      const g = ground.get(c, r);
      if (!isRoad(g)) continue;
      cells.push([c, r]);
      // Explore 4-connected neighbors
      for (const [dc, dr] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
        const nc = c + dc, nr = r + dr;
        if (ground.inBounds(nc, nr) && !visited.get(nc, nr) && isRoad(ground.get(nc, nr))) {
          stack.push([nc, nr]);
        }
      }
    }
    return [cells.length, cells];
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!visited.get(c, r) && isRoad(ground.get(c, r))) {
        const [size, cells] = floodFillComponent(c, r);
        if (size < MIN_ROAD_COMPONENT_SIZE) {
          // Remove this isolated component by reverting to paving (neutral safe choice).
          for (const [cc, rr] of cells) {
            ground.set(cc, rr, 'paving');
            removedSpecks++;
          }
        }
      }
    }
  }
  if (removedSpecks > 0) console.log(`Removed ${removedSpecks} isolated road speck tiles (${Math.ceil(removedSpecks / MIN_ROAD_COMPONENT_SIZE)} components below size ${MIN_ROAD_COMPONENT_SIZE})`);

  // Small asphalt patches whose only road neighbours are cobble (service ways inside cobble squares) become cobble.
  const MAX_ASPHALT_PATCH = 12;
  const seenAsphalt = new Grid<boolean>(cols, rows, false);
  let patchedAsphalt = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (seenAsphalt.get(c, r) || ground.get(c, r) !== 'asphalt') continue;
      const cells: Vec[] = [];
      const stack: Vec[] = [[c, r]];
      let cobbleEdge = false, otherRoadEdge = false;
      while (stack.length) {
        const [x, y] = stack.pop()!;
        if (seenAsphalt.get(x, y)) continue;
        seenAsphalt.set(x, y, true);
        cells.push([x, y]);
        for (const [dc, dr] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
          const nc = x + dc, nr = y + dr;
          if (!ground.inBounds(nc, nr)) { otherRoadEdge = true; continue; }
          const g = ground.get(nc, nr);
          if (g === 'asphalt') { if (!seenAsphalt.get(nc, nr)) stack.push([nc, nr]); }
          else if (g === 'cobble') cobbleEdge = true;
        }
        if (cells.length > MAX_ASPHALT_PATCH) break;
      }
      if (cells.length > MAX_ASPHALT_PATCH) {
        // Too big: finish marking the rest of this component as seen so it isn't re-scanned from inside.
        const rest: Vec[] = [...stack];
        while (rest.length) {
          const [x, y] = rest.pop()!;
          if (seenAsphalt.get(x, y)) continue;
          seenAsphalt.set(x, y, true);
          for (const [dc, dr] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
            const nc = x + dc, nr = y + dr;
            if (ground.inBounds(nc, nr) && ground.get(nc, nr) === 'asphalt' && !seenAsphalt.get(nc, nr)) rest.push([nc, nr]);
          }
        }
        continue;
      }
      if (cobbleEdge && !otherRoadEdge) {
        for (const [x, y] of cells) ground.set(x, y, 'cobble');
        patchedAsphalt += cells.length;
      }
    }
  }
  if (patchedAsphalt > 0) console.log(`Turned ${patchedAsphalt} asphalt tiles inside cobble into cobble`);

  // Trees: mapped single trees and tree rows, only on open (non-road) ground.
  // Big 2×2 trees where there's room, a small one otherwise.
  // Gravel paths, footways, steps and boardwalks are drawn over the ground without changing it, so a tile under one is kept free of trees (centre within half the width + `PATH_TREE_MARGIN_PX`).
  const pathSegs = vectorRoads
    .filter((v) => v.kind === 'gravel' || v.kind === 'footway' || v.kind === 'steps' || v.kind === 'boardwalk')
    .flatMap((v) => v.points.slice(1).map((q, i) => ({ a: v.points[i], b: q, reach: v.widthPx / 2 + PATH_TREE_MARGIN_PX, grassOnly: v.kind === 'footway' })));
  const onPath = (c: number, r: number) => {
    const px = (c + 0.5) * TILE_SIZE;
    const py = (r + 0.5) * TILE_SIZE;
    const onGrass = ground.get(c, r) === 'grass'; // a footway over paving is just paving: trees stand on sidewalks
    for (const { a, b, reach, grassOnly } of pathSegs) {
      if (grassOnly && !onGrass) continue;
      if (px < Math.min(a[0], b[0]) - reach || px > Math.max(a[0], b[0]) + reach || py < Math.min(a[1], b[1]) - reach || py > Math.max(a[1], b[1]) + reach) continue;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy) <= reach) return true;
    }
    return false;
  };
  const open = (c: number, r: number) => {
    const g = ground.get(c, r);
    return (g === 'grass' || g === 'paving') && !trees.get(c, r) && !laneVector.get(c, r) && !onPath(c, r);
  };
  // Alleys along the Promenaden streets: polylines in tile space (main carriageways only, not the service lanes).
  const promenadeLines = els
    .filter((w) => w.type === 'way' && /promenaden$/i.test(tag(w, 'name') ?? '') && tag(w, 'highway') !== 'service')
    .map((w) => (w.type === 'way' ? w.geometry.map(toTile) : []));
  const nearPromenade = ([x, y]: Vec) => {
    const reach = LINDEN_REACH_M / METRES_PER_TILE;
    for (const line of promenadeLines)
      for (let i = 0; i + 1 < line.length; i++) {
        const [ax, ay] = line[i];
        const [bx, by] = line[i + 1];
        const dx = bx - ax;
        const dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        if (Math.hypot(x - ax - t * dx, y - ay - t * dy) <= reach) return true;
      }
    return false;
  };
  const plant = ([x, y]: Vec) => {
    const linden = nearPromenade([x, y]) ? Math.floor(hash(Math.floor(x), Math.floor(y), 17) * LINDEN_VARIANTS) : undefined;
    // The 2×2 tree is centred on the tile corner nearest the point.
    const c = Math.round(x) - 1;
    const r = Math.round(y) - 1;
    if (open(c, r) && open(c + 1, r) && open(c, r + 1) && open(c + 1, r + 1)) {
      trees.set(c, r, 'TL');
      trees.set(c + 1, r, 'TR');
      trees.set(c, r + 1, 'BL');
      trees.set(c + 1, r + 1, 'BR');
      for (const [dc, dr] of [[0, 0], [1, 0], [0, 1], [1, 1]]) lindens.set(c + dc, r + dr, linden);
    } else if (open(Math.floor(x), Math.floor(y))) {
      trees.set(Math.floor(x), Math.floor(y), 'small');
      lindens.set(Math.floor(x), Math.floor(y), linden);
    }
  };
  for (const el of els) {
    if (el.type === 'node' && tag(el, 'natural') === 'tree') plant(toTile(el));
    if (el.type === 'way' && tag(el, 'natural') === 'tree_row')
      samplePolyline(el.geometry.map(toTile), TREE_ROW_SPACING_M / METRES_PER_TILE).forEach(plant);
  }
  // Small woods and wooded islets: packed with trees of mixed sizes so no grass shows. Big crowns (3×3, then 2×2) go on a jittered grid first, then
  // every tile still free inside the outline gets a one-tile tree or bush.
  for (const el of els) {
    if (tag(el, 'natural') !== 'wood' && tag(el, 'landuse') !== 'forest') continue;
    const rings = ringsOf(el);
    if (!rings.length) continue;
    const area = Math.abs(rings.reduce((sum, ring) => sum + ring.reduce((a, [x, y], i) => a + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * y, 0) / 2, 0));
    if (area * METRES_PER_TILE * METRES_PER_TILE > WOODLAND_MAX_M2) continue;
    const xs = rings.flat().map(([x]) => x);
    const ys = rings.flat().map(([, y]) => y);
    const c0 = Math.floor(Math.min(...xs));
    const c1 = Math.ceil(Math.max(...xs));
    const r0 = Math.floor(Math.min(...ys));
    const r1 = Math.ceil(Math.max(...ys));
    const inside = (x: number, y: number) => rings.filter((ring) => pointInPolygon(x, y, ring)).length % 2 === 1;
    const crown = (c: number, r: number, n: number, parts: (i: number) => TreePart) => {
      for (let i = 0; i < n * n; i++) if (!open(c + (i % n), r + Math.floor(i / n))) return;
      for (let i = 0; i < n * n; i++) trees.set(c + (i % n), r + Math.floor(i / n), parts(i));
    };
    const huge = (i: number) => `H${i}` as TreePart;
    const big = (i: number) => (['TL', 'TR', 'BL', 'BR'] as const)[i];
    for (const [n, step, seed] of [[3, 3, 7], [2, 2, 8]] as const)
      for (let r = r0 - 1; r <= r1; r += step)
        for (let c = c0 - 1; c <= c1; c += step) {
          const cc = c + Math.floor(hash(c, r, seed) * 2);
          const rr = r + Math.floor(hash(c, r, seed + 10) * 2);
          if (!inside(cc + n / 2, rr + n / 2) || hash(cc, rr, seed + 20) > 0.8) continue;
          crown(cc, rr, n, n === 3 ? huge : big);
        }
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        if (![[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]].some(([dx, dy]) => inside(c + dx, r + dy)) || trees.get(c, r) || !open(c, r)) continue;
        const h = hash(c, r, 9);
        trees.set(c, r, h < 0.5 ? 'mid' : h < 0.8 ? 'small' : 'tiny');
      }
  }
  // Sprinkle a few extra trees into parks so lawns don't look bare.
  for (let r = 2; r < rows - 2; r++)
    for (let c = 2; c < cols - 2; c++) {
      if (hash(c, r, 3) > 0.012) continue;
      let lawn = true;
      for (let dr = -1; dr <= 2 && lawn; dr++)
        for (let dc = -1; dc <= 2 && lawn; dc++) lawn = ground.get(c + dc, r + dr) === 'grass' && !trees.get(c + dc, r + dr) && !onPath(c + dc, r + dr);
      if (lawn) plant([c + 1, r + 1]);
    }

  // Storefronts: each shop/restaurant gets an awning on the nearest street-level facade we can see
  // (south-facing, 3/4 view). If there isn't one nearby, food & drink places get outdoor tables instead.
  const facadeAt = new Grid<Facade | undefined>(cols, rows, undefined);
  const extraDecor = new Grid<number | undefined>(cols, rows, undefined);
  const isStreetFacade = (c: number, r: number) => ground.get(c, r) === 'building' && ground.get(c, r + 1) !== 'building' && r + 1 < rows;
  const searchTiles = Math.round(STOREFRONT_SEARCH_M / METRES_PER_TILE);
  let storefronts = 0;
  let tables = 0;
  const shopSigns: ShopSign[] = [];
  const namedShops = new Set(SHOPS.map((s) => s.osm)); // these get their own front below
  for (const poi of pois) {
    const facade = poiFacade(poi.tags);
    if (!facade || (poi.id !== undefined && namedShops.has(poi.id))) continue;
    const pc = Math.floor(poi.at[0]);
    const pr = Math.floor(poi.at[1]);
    const home = ground.get(pc, pr) === 'building' ? buildingAt.get(pc, pr) : -1;
    let best: { c: number; r: number; score: number } | undefined;
    for (let dr = -searchTiles; dr <= searchTiles; dr++)
      for (let dc = -searchTiles; dc <= searchTiles; dc++) {
        const c = pc + dc;
        const r = pr + dr;
        if (!isStreetFacade(c, r) || facadeAt.get(c, r)) continue;
        const score = Math.hypot(dc, dr) + (buildingAt.get(c, r) === home ? 0 : 4);
        if (score <= searchTiles && (!best || score < best.score)) best = { c, r, score };
      }
    if (best) {
      const owner = buildingAt.get(best.c, best.r);
      const front: number[] = [];
      for (let dc = -STOREFRONT_HALF_TILES; dc <= STOREFRONT_HALF_TILES; dc++) {
        const c = best.c + dc;
        if (isStreetFacade(c, best.r) && buildingAt.get(c, best.r) === owner && !facadeAt.get(c, best.r)) {
          facadeAt.set(c, best.r, facade);
          front.push(c);
        }
      }
      // A sign over the storefront with what it is (the awning is the top of its street-level tile); `front` is the run of tiles it got.
      const [first, last] = [Math.min(...front), Math.max(...front)];
      const signText = front.length && last - first + 1 === front.length ? poiLabel(poi.tags, front.length * TILE_SIZE) : undefined;
      if (signText)
        shopSigns.push({ key: poi.id !== undefined ? `shopsign:node/${poi.id}` : `shopsign:tile/${best.c},${best.r}`, text: signText, facade, x: first * TILE_SIZE, y: best.r * TILE_SIZE, width: front.length * TILE_SIZE, osm: poi.id !== undefined ? `node/${poi.id}` : '' });
      storefronts++;
    } else if (hasOutdoorSeating(facade)) {
      let spot: Vec | undefined;
      for (let d = 0; d <= 4 && !spot; d++)
        for (let dr = -d; dr <= d && !spot; dr++)
          for (let dc = -d; dc <= d && !spot; dc++)
            if (ground.get(pc + dc, pr + dr) === 'paving' && !trees.get(pc + dc, pr + dr) && !extraDecor.get(pc + dc, pr + dr)) spot = [pc + dc, pr + dr];
      if (spot) {
        extraDecor.set(spot[0], spot[1], T.CAFE_TABLES);
        tables++;
      }
    }
  }
  // Entrances (extras cache): each one on a south-facing facade gets its door on the nearest street-level tile. Houses are drawn without a
  // door otherwise (`plain` fronts), except for a share of tiles (DOOR_SHARE) on buildings with no mapped door, so none looks door-less.
  const entranceAt = new Map<number, { tags: Record<string, string>; id: number }[]>(); // tile index -> entrances
  const doorBuildings = new Set<number>();
  {
    let seen = 0;
    for (const e of cache.extras?.elements ?? []) {
      if (e.type !== 'node' || !e.tags?.entrance) continue;
      seen++;
      const [x, y] = toTile(e);
      let best: { c: number; r: number; d: number } | undefined;
      for (let r = Math.floor(y) - 2; r <= Math.floor(y) + 1; r++)
        for (let c = Math.floor(x) - 1; c <= Math.floor(x) + 1; c++) {
          if (!isStreetFacade(c, r)) continue;
          const d = Math.hypot(x - Math.max(c, Math.min(c + 1, x)), y - (r + 1)); // to the tile's south edge
          if (d <= ENTRANCE_REACH_TILES && (!best || d < best.d)) best = { c, r, d };
        }
      if (!best) continue;
      const k = best.r * cols + best.c;
      entranceAt.set(k, [...(entranceAt.get(k) ?? []), { tags: e.tags, id: e.id }]);
      doorBuildings.add(buildingAt.get(best.c, best.r)!);
    }
    console.log(`Entrances: ${seen} in the data, ${entranceAt.size} door tiles on south facades (${doorBuildings.size} buildings)`);
  }
  const hasDoor = (c: number, r: number) => entranceAt.has(r * cols + c) || (!doorBuildings.has(buildingAt.get(c, r)!) && hash(c, r, 29) < DOOR_SHARE);

  // Steeples: on the roof tile nearest each church's centre.
  let churches = 0;
  buildings.forEach((b, id) => {
    if (b.style !== 'church' || !b.cells.length) return;
    const cx = b.cells.reduce((a, [c]) => a + c, 0) / b.cells.length;
    const cy = b.cells.reduce((a, [, r]) => a + r, 0) / b.cells.length;
    const roof = b.cells
      .filter(([c, r]) => buildingAt.get(c, r) === id && ground.get(c, r) === 'building' && facadeOf(c, r).roof)
      .sort((a, z) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(z[0] - cx, z[1] - cy))[0];
    if (roof) {
      extraDecor.set(roof[0], roof[1], T.STEEPLE);
      churches++;
    }
  });
  // Gull-Olle, the golden statue on the Rådhuset roof: on the roof tile nearest the building's centre.
  buildings.forEach((b, id) => {
    if (b.el.id !== RADHUSET_WAY || !b.cells.length) return;
    const cx = b.cells.reduce((a, [c]) => a + c, 0) / b.cells.length;
    const cy = b.cells.reduce((a, [, r]) => a + r, 0) / b.cells.length;
    const roof = b.cells
      .filter(([c, r]) => buildingAt.get(c, r) === id && ground.get(c, r) === 'building' && facadeOf(c, r).roof && extraDecor.get(c, r) === undefined)
      .sort((a, z) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(z[0] - cx, z[1] - cy))[0];
    if (roof) extraDecor.set(roof[0], roof[1], T.GULL_OLLE);
    else console.warn('Gull-Olle: no roof tile found on the Rådhuset');
  });
  // Landmark statues (not in OSM): one on the open ground of the named square closest to the water (ties go to the one nearest the centre).
  let statues = 0;
  for (const name of STATUE_SQUARES) {
    const el = els.find((e) => tag(e, 'name') === name && (tag(e, 'place') === 'square' || tag(e, 'highway') === 'pedestrian'));
    const ring = el && ringsOf(el)[0];
    if (!ring) continue;
    const pts = ring.slice(0, -1);
    const cx = pts.reduce((a, [x]) => a + x, 0) / pts.length;
    const cy = pts.reduce((a, [, y]) => a + y, 0) / pts.length;
    const waterDist = (c: number, r: number) => {
      for (let d = 1; d <= 12; d++)
        for (let dr = -d; dr <= d; dr++)
          for (let dc = -d; dc <= d; dc++) if (Math.max(Math.abs(dc), Math.abs(dr)) === d && ground.get(c + dc, r + dr) === 'water') return d;
      return 99;
    };
    let spot: Vec | undefined;
    let bestScore = Infinity;
    for (let dr = -16; dr <= 16; dr++)
      for (let dc = -16; dc <= 16; dc++) {
        const c = Math.floor(cx) + dc;
        const r = Math.floor(cy) + dr;
        const g = ground.get(c, r);
        if (!(g === 'cobble' || g === 'paving') || trees.get(c, r) || extraDecor.get(c, r) !== undefined) continue;
        if (!pointInPolygon(c + 0.5, r + 0.5, pts)) continue;
        const wd = waterDist(c, r);
        if (wd < 3) continue; // leave room for a car to pass between statue and quay
        const score = wd + Math.hypot(c + 0.5 - cx, r + 0.5 - cy) * 0.05;
        if (score < bestScore) {
          spot = [c, r];
          bestScore = score;
        }
      }
    if (spot) {
      extraDecor.set(spot[0], spot[1], T.STATUE);
      statues++;
    }
  }
  console.log(`Statues: ${statues}`);
  // Named shops (src/game/shops.ts): a decor strip along the roof edge that faces the street, nearest the OSM node.
  // It needs `span` roof tiles in one column that belong to one building and have open ground on the street side.
  let shopFronts = 0;
  SHOPS.forEach((shop, slot) => {
    const node = els.find((e): e is OsmNode => e.type === 'node' && e.id === shop.osm);
    if (!node) return console.warn(`Shop ${shop.name}: OSM node ${shop.osm} is not in the cache`);
    const [px, py] = toTile(node);
    const out = shop.facing === 'W' ? -1 : 1; // street side
    const home = ground.get(Math.floor(px), Math.floor(py)) === 'building' ? buildingAt.get(Math.floor(px), Math.floor(py)) : -1;
    const edge = (c: number, r: number) => {
      const o = ground.get(c + out, r);
      return (
        ground.get(c, r) === 'building' && facadeOf(c, r).roof && extraDecor.get(c, r) === undefined &&
        o !== 'building' && o !== 'water' && o !== undefined
      );
    };
    let best: { c: number; r: number; score: number } | undefined;
    for (let c = Math.floor(px) - SHOP_SEARCH_TILES; c <= Math.floor(px) + SHOP_SEARCH_TILES; c++)
      for (let r = Math.floor(py) - SHOP_SEARCH_TILES - shop.span; r <= Math.floor(py) + SHOP_SEARCH_TILES; r++) {
        const owner = buildingAt.get(c, r);
        let ok = true;
        for (let i = 0; i < shop.span && ok; i++) ok = edge(c, r + i) && buildingAt.get(c, r + i) === owner;
        if (!ok) continue;
        const score = Math.hypot(c + 0.5 - px, r + shop.span / 2 - py) + (owner === home ? 0 : 3);
        if (!best || score < best.score) best = { c, r, score };
      }
    if (!best || best.score > SHOP_SEARCH_TILES) return console.warn(`Shop ${shop.name}: no ${shop.facing}-facing roof edge near its node`);
    for (let i = 0; i < shop.span; i++) extraDecor.set(best.c, best.r + i, shopTileId(slot, i));
    shopFronts++;
    if (shop.tables) {
      const mid = best.r + Math.floor(shop.span / 2);
      for (let d = 1; d <= 3; d++) {
        const c = best.c + out * d;
        if (ground.get(c, mid) === 'paving' && !trees.get(c, mid) && extraDecor.get(c, mid) === undefined) {
          extraDecor.set(c, mid, T.CAFE_TABLES);
          break;
        }
      }
    }
  });
  console.log(`Named shop fronts: ${shopFronts}/${SHOPS.length}`);
  // Tram stop signs: next to each stop node, on the nearest platform/sidewalk tile.
  const signRadius = Math.round(STOP_SIGN_SEARCH_M / METRES_PER_TILE);
  let signs = 0;
  for (const stop of tramStops) {
    const [sx, sy] = toTile(stop);
    let spot: Vec | undefined;
    let bestD = Infinity;
    for (let dr = -signRadius; dr <= signRadius; dr++)
      for (let dc = -signRadius; dc <= signRadius; dc++) {
        const c = Math.floor(sx) + dc;
        const r = Math.floor(sy) + dr;
        const g = ground.get(c, r);
        const d = Math.hypot(c + 0.5 - sx, r + 0.5 - sy) - (g === 'platform' ? 2 : 0); // prefer platforms
        if ((g === 'platform' || g === 'paving') && !trees.get(c, r) && extraDecor.get(c, r) === undefined && d < bestD) {
          spot = [c, r];
          bestD = d;
        }
      }
    if (spot) {
      extraDecor.set(spot[0], spot[1], T.STOP_SIGN);
      signs++;
    }
  }
  console.log(`Tram: ${tramTracks.length} track ways, ${tramStops.length} stop nodes, ${signs} stop signs`);

  const styleCounts: Record<string, number> = {};
  for (const b of buildings) styleCounts[b.style] = (styleCounts[b.style] ?? 0) + 1;
  console.log('Buildings:', Object.entries(styleCounts).map(([k, v]) => `${k} ${v}`).join(', '));
  console.log(`Storefronts: ${storefronts} (${shopSigns.length} with a sign; the rest are too narrow for any label), outdoor seating: ${tables}, steeples: ${churches}`);

  // A road that only clips the edge of the water (a round cap or a corner overlapping the quay) would turn one or two water tiles into a
  // "bridge" with rails: such specks become quay (paving), which the road shape then covers like the rest of the road.
  {
    const isDeck = (c: number, r: number) => !!wasWater.get(c, r) && ground.get(c, r) !== 'water' && ground.get(c, r) !== 'building';
    const seen = new Grid<boolean>(cols, rows, false);
    let reverted = 0;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (!isDeck(c, r) || seen.get(c, r)) continue;
        const comp: Vec[] = [];
        const stack: Vec[] = [[c, r]];
        seen.set(c, r, true);
        while (stack.length) {
          const [x, y] = stack.pop()!;
          comp.push([x, y]);
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (ground.inBounds(x + dx, y + dy) && isDeck(x + dx, y + dy) && !seen.get(x + dx, y + dy)) (seen.set(x + dx, y + dy, true), stack.push([x + dx, y + dy]));
        }
        if (comp.length <= 3) for (const [x, y] of comp) (ground.set(x, y, 'paving'), wasWater.set(x, y, false), reverted++);
      }
    console.log(`Water specks under road corners made quay: ${reverted} tiles`);
  }

  // 3. Autotile → tileset ids.
  // Block-sized roofs get ridge caps, chimneys and skylights so they don't read as one flat slab.
  const BIG_ROOF_TILES = 120;
  const RIDGE_EVERY = 7;
  const bigRoof = buildings.map((b) => b.cells.length >= BIG_ROOF_TILES);
  const topRow = buildings.map((b) => b.cells.reduce((a, [, r]) => Math.min(a, r), rows));
  const roofDetailAt = (c: number, r: number, style: BuildingStyle, tint: number) => {
    const id = buildingAt.get(c, r)!;
    if (id === undefined || id < 0 || !bigRoof[id]) return undefined;
    const interior = [[1, 0], [-1, 0], [0, -1], [0, 1]].every(([dc, dr]) => ground.get(c + dc, r + dr) === 'building' && buildingAt.get(c + dc, r + dr) === id);
    if (!interior) return undefined;
    const h = hash(c, r, 313);
    if (h < 0.018) return roofDetailId('chimney', style, tint);
    if (h < 0.036) return roofDetailId('skylight', style, tint);
    const wide = [-2, 2].every((dc) => ground.get(c + dc, r) === 'building' && buildingAt.get(c + dc, r) === id);
    if (wide && (r - topRow[id]) % RIDGE_EVERY === 3) return roofDetailId('ridge', style, tint);
    return undefined;
  };

  /** Main entrance: the four middle tiles of the library's longest straight south facade. */
  let doorAt: { r: number; c: number } | undefined;
  const libraryDoor = () => {
    if (doorAt) return doorAt;
    const lib = buildings.find((b) => b.style === 'stadsbibliotek');
    const south = new Map<number, number[]>();
    for (const [c, r] of lib?.cells ?? []) if (ground.get(c, r + 1) !== 'building') south.set(r, [...(south.get(r) ?? []), c]);
    let best = { len: 0, r: 0, c: 0 };
    for (const [r, cs] of south) {
      cs.sort((a, b) => a - b);
      let start = 0;
      for (let i = 1; i <= cs.length; i++)
        if (i === cs.length || cs[i] !== cs[i - 1] + 1) {
          if (i - start > best.len) best = { len: i - start, r, c: cs[start] + Math.floor((i - start - 4) / 2) };
          start = i;
        }
    }
    return (doorAt = best);
  };

  /** Stadsbiblioteket: three storeys of bays in a repeating mix of glass and concrete, a concrete terrace rim, and a ribbed roof with fold lines. */
  const libraryTileAt = (c: number, r: number) => {
    let k = 0;
    while (ground.get(c, r + 1 + k) === 'building') k++;
    const bay = [0, 1, 0, 2][Math.floor(c / 4) % 4];
    if (k === 0) {
      const door = libraryDoor();
      if (r === door.r && c === door.c) return libId('ENTRY_L');
      if (r === door.r && c === door.c + 3) return libId('ENTRY_R');
      if (r === door.r && c > door.c && c < door.c + 3) return libId('ENTRY_M');
      return c % 4 === 0 ? libId('GROUND_PIER') : libId('GROUND_GLASS');
    }
    // The storeys above the entrance are a solid concrete block that frames it.
    const door = libraryDoor();
    const aboveDoor = c >= door.c && c < door.c + 4 && r + k === door.r;
    if (aboveDoor && k === 1) return libId('MID_SOLID');
    if (aboveDoor && k === 2) return libId('TOP_SOLID');
    if (k === 1) return bay === 1 ? libId('MID_SOLID') : libId('MID_GLASS');
    if (k === 2) return bay === 0 ? libId('TOP_SLIT') : bay === 1 ? libId('TOP_GLASS') : libId('TOP_SOLID');
    const edge = [[0, -1], [1, 0], [-1, 0]].some(([dc, dr]) => ground.get(c + dc, r + dr) !== 'building');
    if (k < 5 || edge) return libId('TERRACE');
    if (((c - r) % 10 + 10) % 10 === 0) return libId('CREASE_BACK');
    if ((c + r) % 14 === 0) return libId('CREASE_FWD');
    return libId('ROOF_RIB');
  };

  const groundIds = new Array<number>(cols * rows);
  const decorIds = new Array<number>(cols * rows).fill(-1);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const g = ground.get(c, r)!;
      const i = r * cols + c;
      let id: number;
      if (isRoad(g) && (vecRoad.get(c, r) || vecArea.get(c, r))) {
        // Under a vector road or square: the open ground it covers; the game draws the road or square itself.
        id = (vecRoad.get(c, r) ?? vecArea.get(c, r)) === 'grass' ? (hash(c, r, 1) < 0.08 ? T.GRASS_FLOWERS : T.GRASS) : T.PAVING;
      } else if (isRoad(g)) {
        // Off-map counts as road so streets run off the edge without a curb.
        const road = (dc: number, dr: number) => !ground.inBounds(c + dc, r + dr) || isRoad(ground.get(c + dc, r + dr));
        const mask = (road(0, -1) ? N : 0) | (road(1, 0) ? E : 0) | (road(0, 1) ? S : 0) | (road(-1, 0) ? W : 0);
        id =
          diagRoadId(mask, g === 'asphalt', (dc, dr) => ground.get(c + dc, r + dr) === 'water') ??
          (g === 'asphalt' ? T.ROAD_ASPHALT : T.ROAD_COBBLE) + mask;
      } else if (g === 'building') {
        // 3/4 view: the southernmost rows of a building are its facade (2 to MAX_FACADE_ROWS, by storeys), the rest roof.
        const owner = buildings[buildingAt.get(c, r)!];
        const style = owner?.style ?? 'residential';
        if (style === 'stadsbibliotek') id = libraryTileAt(c, r);
        else {
          const f = facadeOf(c, r);
          if (f.k === 0) id = lowerWallId(facadeAt.get(c, r) ?? (style === 'residential' && !hasDoor(c, r) ? 'plain' : style), owner?.wallTint);
          else if (f.k === f.rows - 1) id = upperWallId(style, owner?.wallTint);
          else if (f.k < f.rows) id = midWallId(style, owner?.wallTint);
          else {
            const bid = buildingAt.get(c, r)!;
            const slope = roofSlopeAt(bid, c, r);
            if (slope) id = slopeId(slope, style, owner.roofTint);
            else if (owner?.roofShape === 'flat') id = roofId('commercial', roofTintOf(owner.el.tags, 'commercial', 0));
            else id = roofDetailAt(c, r, style, owner?.roofTint ?? 0) ?? roofId(style, owner?.roofTint);
          }
        }
      }
      else if (g === 'platform') {
        const plat = (dc: number, dr: number) => ground.get(c + dc, r + dr) === 'platform';
        id = T.PLATFORM + ((plat(0, -1) ? N : 0) | (plat(1, 0) ? E : 0) | (plat(0, 1) ? S : 0) | (plat(-1, 0) ? W : 0));
      } else if (g === 'water') {
        // Quay edge only below open land: not under a facade or a bridge deck, where it would show as stubs in the water.
        const north = ground.get(c, r - 1);
        id = north === 'water' || north === 'building' || r === 0 || wasWater.get(c, r - 1) ? T.WATER : T.WATER_SHORE;
      }
      else if (g === 'grass') id = hash(c, r, 1) < 0.08 ? T.GRASS_FLOWERS : T.GRASS;
      else id = T.PAVING;
      groundIds[i] = id;
      const tree = trees.get(c, r);
      if (tree) {
        const linden = lindens.get(c, r);
        decorIds[i] = linden === undefined ? TREE_TILE[tree] : tree === 'small' ? T.LINDEN_SMALL : lindenId(linden, tree === 'TL' ? 0 : tree === 'TR' ? 1 : tree === 'BL' ? 2 : 3);
      }
      else if (extraDecor.get(c, r) !== undefined) decorIds[i] = extraDecor.get(c, r)!;
    }

  // 4. Spawn: on a straight stretch of main road, as close to the centre as possible.
  const spawn = findSpawn(ground, mainRoad, cols, rows);

  const counts: Record<string, number> = {};
  for (const g of ground.cells) counts[g] = (counts[g] ?? 0) + 1;
  console.log('Tile mix:', Object.entries(counts).map(([k, v]) => `${k} ${((100 * v) / ground.cells.length).toFixed(1)}%`).join(', '));

  // 5. Street names: named roads as polylines, named squares as polygons (pixel coords).
  const px = ([x, y]: Vec) => ({ x: Math.round(x * TILE_SIZE * 10) / 10, y: Math.round(y * TILE_SIZE * 10) / 10 });
  const streetShapes: StreetShape[] = [];
  for (const w of roads) {
    const name = w.tags?.name;
    if (!name) continue;
    const oneway = onewayOf(w.tags!);
    streetShapes.push({
      name,
      kind: 'street',
      highway: w.tags!.highway,
      widthPx: roadWidth(w.tags!) * TILE_SIZE,
      points: w.geometry.map((p) => px(toTile(p))),
      oneway,
      bikeBothWays: oneway !== 0 && w.tags!['oneway:bicycle'] === 'no',
      roundabout: w.tags!.junction === 'roundabout' || w.tags!.junction === 'circular',
      noCars: carFree(w.tags!),
      noBikes: bikeFree(w.tags!),
    });
  }
  for (const el of els) {
    const name = tag(el, 'name');
    if (!name || !(tag(el, 'place') === 'square' || (tag(el, 'highway') === 'pedestrian' && tag(el, 'area') === 'yes'))) continue;
    for (const ring of ringsOf(el)) streetShapes.push({ name, kind: 'square', highway: tag(el, 'highway') ?? 'square', widthPx: 0, points: ring.slice(0, -1).map(px) });
  }

  const inside = ({ x, y }: { x: number; y: number }) => x >= 0 && y >= 0 && x <= cols * TILE_SIZE && y <= rows * TILE_SIZE;
  const named = streetShapes.filter((st) => st.points.some(inside));

  // House-number plates: one per building with `addr:housenumber`, on the street-level facade tile nearest the street named in
  // `addr:street` (corners and storefronts excluded), if that street passes within PLATE_REACH_TILES of it.
  const plates: HousePlate[] = [];
  {
    const streetLines = new Map<string, { x: number; y: number }[][]>();
    for (const st of streetShapes) if (st.kind !== 'square') streetLines.set(st.name.toLowerCase(), [...(streetLines.get(st.name.toLowerCase()) ?? []), st.points]);
    const segDist = (x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
    };
    // At mapped entrances first: the plate goes above the door, on the tile the door is on.
    const plated = new Set<number>(); // buildings that have an entrance plate
    const platedTiles = new Set<number>();
    for (const [k, entrances] of entranceAt) {
      const [c, r] = [k % cols, Math.floor(k / cols)];
      const id = buildingAt.get(c, r)!;
      for (const e of entrances) {
        const text = plateText(e.tags['addr:housenumber']);
        if (!text || !e.tags['addr:street'] || platedTiles.has(k) || ['church', 'stadsbibliotek', 'strykjarnet', 'strykbradan'].includes(buildings[id].style)) continue;
        platedTiles.add(k);
        plated.add(id);
        const doorRight = buildings[id].style === 'residential' && !facadeAt.get(c, r); // the house front's door is at the right of the tile
        plates.push({ key: `plate:node/${e.id}`, text, street: e.tags['addr:street'], x: c * TILE_SIZE, y: r * TILE_SIZE, ax: doorRight ? 12 : 8, osm: `node/${e.id}` });
      }
    }
    const entrancePlates = plates.length;
    let skipped = 0;
    buildings.forEach((b, id) => {
      if (plated.has(id)) return;
      const tags = b.el.tags;
      const text = plateText(tags?.['addr:housenumber']);
      if (!text || !tags?.['addr:street'] || ['church', 'stadsbibliotek', 'strykjarnet', 'strykbradan'].includes(b.style)) return;
      const lines = streetLines.get(tags['addr:street'].toLowerCase());
      let best: { c: number; r: number; d: number } | undefined;
      for (const [c, r] of b.cells) {
        if (buildingAt.get(c, r) !== id || ground.get(c, r) !== 'building' || ground.get(c, r + 1) === 'building' || facadeAt.get(c, r)) continue;
        if (ground.get(c - 1, r) !== 'building' || ground.get(c + 1, r) !== 'building') continue; // not on a corner
        const x = (c + 0.5) * TILE_SIZE;
        const y = (r + 0.5) * TILE_SIZE;
        const d = Math.min(...(lines ?? []).flatMap((pts) => pts.slice(1).map((p, i) => segDist(x, y, pts[i], p))));
        if (d <= PLATE_REACH_TILES * TILE_SIZE && (!best || d < best.d)) best = { c, r, d };
      }
      if (!best) return void skipped++;
      plates.push({ key: `plate:${b.el.type}/${b.el.id}`, text, street: tags['addr:street'], x: best.c * TILE_SIZE, y: best.r * TILE_SIZE, ax: 8, osm: `${b.el.type}/${b.el.id}` });
    });
    console.log(`House-number plates: ${plates.length} placed (${entrancePlates} at entrances), ${skipped} buildings with no facade near their street`);
  }

  /** Open ground at a map pixel: paving, grass, platform, or a square or car park that no street crosses (where barriers, furniture and stoops may stand). */
  const openAt = (x: number, y: number) => {
    const [c, r] = [Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE)];
    const g = ground.get(c, r);
    if (g === 'paving' || g === 'grass' || g === 'platform') return true;
    return isRoad(g) && !!vecArea.get(c, r) && !roadStroked.get(c, r);
  };

  // Barriers (extras cache): fences, walls, hedges and rails as polylines, bollards and blocks as points, gates as either. Lines are cut where they
  // cross a road, water or a building (a mapped fence across a street would block it), so only open ground keeps them.
  const barriers: BarrierObj[] = [];
  {
    const dropped: Record<string, number> = {};
    for (const e of cache.extras?.elements ?? []) {
      const kind = barrierKind(e);
      if (!kind) continue;
      const osm = `${e.type}/${e.id}`;
      if (e.type === 'node') {
        const [x, y] = toTile(e).map((v) => v * TILE_SIZE);
        if (openAt(x, y)) barriers.push({ key: `barrier:${osm}`, kind, osm, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
        else dropped[kind] = (dropped[kind] ?? 0) + 1;
      } else if (e.type === 'way') {
        const line = e.geometry.map((p) => px(toTile(p)));
        // Walk the line in 2 px steps, keeping the runs that lie on open ground.
        const runs: Vec[][] = [];
        let run: Vec[] = [];
        const flush = () => {
          if (run.length > 1) runs.push(thinLine(run, 0.6));
          run = [];
        };
        for (let i = 0; i + 1 < line.length; i++) {
          const [a, b] = [line[i], line[i + 1]];
          const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2));
          for (let k = 0; k <= n; k++) {
            const x = a.x + ((b.x - a.x) * k) / n;
            const y = a.y + ((b.y - a.y) * k) / n;
            if (openAt(x, y)) run.push([x, y]);
            else flush();
          }
        }
        flush();
        if (!runs.length) dropped[kind] = (dropped[kind] ?? 0) + 1;
        runs.forEach((pts, i) => barriers.push({ key: `barrier:${osm}${runs.length > 1 ? `#${i}` : ''}`, kind, osm, points: pts.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as Vec) }));
      }
    }
    if (stopFence) barriers.push({ key: `barrier:node/${STOP_PAVEMENT_TREES[0]}`, kind: 'fence', osm: STOP_PAVEMENT_TREES.map((n) => `node/${n}`).join(' '), points: thinLine(stopFence, 0.6) });
    const counts: Record<string, number> = {};
    for (const b of barriers) counts[b.kind] = (counts[b.kind] ?? 0) + 1;
    console.log(`Barriers: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}; wholly on road/water/building (dropped): ${JSON.stringify(dropped)}`);
  }

  // Street furniture (extras cache): benches, bins, shelters, bike racks, post boxes... as small objects on open ground. Benches and shelters
  // are turned to lie along the nearest platform, else along the nearest street.
  const furniture: FurnitureObj[] = [];
  {
    /** True when the thing at (x, y) should lie east-west. */
    const horizontalAt = (x: number, y: number) => {
      const [c, r] = [Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE)];
      const count = (is: (g: Ground | undefined) => boolean) => {
        let ew = 0;
        let ns = 0;
        for (let d = 1; d <= 4; d++) {
          if (is(ground.get(c - d, r)) || is(ground.get(c + d, r))) ew++;
          if (is(ground.get(c, r - d)) || is(ground.get(c, r + d))) ns++;
        }
        return { ew, ns };
      };
      const plat = count((g) => g === 'platform');
      if (plat.ew + plat.ns > 0) return plat.ew >= plat.ns; // a platform tile row/column is as long as the platform runs
      const road = count((g) => isRoad(g));
      return road.ns >= road.ew; // a street to the north or south runs east-west
    };
    // A bridge deck (a vector shape flagged `bridge`) is solid ground for things on it, though its tiles are water; art and fountains may also stand in the water itself.
    // The deck's rail sits at its edge, so a point a few px outside the shape still counts (flagpoles along a bridge stand on the railing).
    const bridgeDecks = [...vectorRoads, ...lanes].filter((v) => v.bridge);
    const DECK_MARGIN_PX = 4;
    const RAIL_INSET_PX = 1.5;
    const onBridgeDeck = (x: number, y: number) =>
      bridgeDecks.some((v) => v.points.some((a, i) => {
        if (i === 0) return false;
        const b = v.points[i - 1];
        const [dx, dy] = [a[0] - b[0], a[1] - b[1]];
        const t = Math.max(0, Math.min(1, ((x - b[0]) * dx + (y - b[1]) * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(x - (b[0] + dx * t), y - (b[1] + dy * t)) <= v.widthPx / 2 + DECK_MARGIN_PX;
      }));
    /** Distance from a point to a deck's centreline segment, and that segment's unit normal. */
    const nearestDeckSegment = (x: number, y: number, reach: number) => {
      let best: { d: number; nx: number; ny: number } | undefined;
      for (const v of bridgeDecks)
        for (let i = 1; i < v.points.length; i++) {
          const [a, b] = [v.points[i], v.points[i - 1]];
          const [dx, dy] = [a[0] - b[0], a[1] - b[1]];
          const len = Math.hypot(dx, dy) || 1;
          const t = Math.max(0, Math.min(1, ((x - b[0]) * dx + (y - b[1]) * dy) / (len * len)));
          const d = Math.hypot(x - (b[0] + dx * t), y - (b[1] + dy * t)) - v.widthPx / 2;
          if (d <= reach && (!best || d < best.d)) best = { d, nx: -dy / len, ny: dx / len };
        }
      return best;
    };
    const insideDeck = (x: number, y: number) => !!nearestDeckSegment(x, y, 0);
    /** A point on a bridge deck moves sideways, along the deck's normal, to the nearer edge of all the decks together (where the rail is), a pixel and a half inside it. */
    const toBridgeRail = (x: number, y: number): Vec => {
      const near = nearestDeckSegment(x, y, 0);
      if (!near) return [x, y];
      const edge = (sign: number) => {
        let d = 0;
        while (d < 48 && insideDeck(x + sign * near.nx * d, y + sign * near.ny * d)) d += 0.5;
        return d;
      };
      const [up, down] = [edge(1), edge(-1)];
      const [sign, e] = up <= down ? [1, up] : [-1, down];
      return [x + sign * near.nx * Math.max(0, e - RAIL_INSET_PX), y + sign * near.ny * Math.max(0, e - RAIL_INSET_PX)];
    };
    const standsOnDeckOrWater = (kind: string, x: number, y: number) => {
      const [c, r] = [Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE)];
      if (!ground.inBounds(c, r)) return false;
      if (ground.get(c, r) === 'water' && ['fountain', 'sculpture', 'monument', 'statue'].includes(kind)) return true;
      // Flagpoles are mapped along streets and boulevard medians (four stand in the middle of a four-tile street): they may stand on road ground.
      if (kind === 'flagpole' && isRoad(ground.get(c, r))) return true;
      return onBridgeDeck(x, y) && kind !== 'busstop';
    };
    const hasStatueTileNear = (x: number, y: number) => {
      const [c0, r0] = [Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE)];
      for (let r = r0 - 3; r <= r0 + 3; r++) for (let c = c0 - 3; c <= c0 + 3; c++) if (extraDecor.get(c, r) === T.STATUE) return true;
      return false;
    };
    const counts: Record<string, number> = {};
    const droppedWhy: Record<string, number> = {};
    let dropped = 0;
    for (const e of cache.extras?.elements ?? []) {
      const kind = furnitureKind(e);
      if (!kind) continue;
      let x: number;
      let y: number;
      let horizontal: boolean | undefined;
      let length: number | undefined;
      if (e.type === 'node') [x, y] = toTile(e).map((v) => v * TILE_SIZE);
      else if (e.type === 'way' && e.geometry.length > 1) {
        const pts = e.geometry.map((p) => px(toTile(p)));
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        [x, y] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
        const [w, h] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
        horizontal = w >= h;
        length = Math.round(Math.max(w, h));
      } else continue;
      // Bus stop nodes sit on the carriageway in OSM: the sign stands at the nearest kerb instead.
      // The tile test is a tile coarse; the vector carriageway edge is exact. Push the sign out from any road shape it stands on (to its kerb plus a margin), nearest first.
      if (kind === 'busstop') {
        const roads = vectorRoads.filter((v) => v.kind !== 'walkway' && v.kind !== 'footway' && v.kind !== 'steps' && v.kind !== 'boardwalk' && v.kind !== 'gravel' && !v.bridge);
        for (let iter = 0; iter < 6; iter++) {
          let worst: { d: number; need: number; nx: number; ny: number } | undefined;
          for (const v of roads)
            for (let i = 0; i + 1 < v.points.length; i++) {
              const [a, b] = [v.points[i], v.points[i + 1]];
              const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
              const len2 = dx * dx + dy * dy || 1;
              const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len2));
              const [qx, qy] = [a[0] + dx * t, a[1] + dy * t];
              const d = Math.hypot(x - qx, y - qy);
              const need = v.widthPx / 2 + BUS_STOP_KERB_MARGIN_PX;
              if (d < need && (!worst || need - d > worst.need - worst.d)) {
                // On the centreline itself, step to the right of the direction of travel.
                const [nx, ny] = d > 0.01 ? [(x - qx) / d, (y - qy) / d] : [-dy / Math.sqrt(len2), dx / Math.sqrt(len2)];
                worst = { d, need, nx, ny };
              }
            }
          if (!worst) break;
          x += worst.nx * (worst.need - worst.d + 0.5);
          y += worst.ny * (worst.need - worst.d + 0.5);
        }
      }
      // Anything else the tile grid puts just off open ground (a bench at a kerb, a flagpole on the quay edge, a post box on a wall) moves to the nearest open pixel within FURNITURE_SNAP_PX.
      if (!openAt(x, y) && ground.inBounds(Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE))) {
        let found: Vec | undefined;
        const reach = kind === 'busstop' ? BUS_STOP_SNAP_PX : FURNITURE_SNAP_PX;
        for (let d = 3; d <= reach && !found; d += 2)
          for (let k = 0; k < 24 && !found; k++) {
            const [sx, sy] = [x + Math.cos((k / 24) * 2 * Math.PI) * d, y + Math.sin((k / 24) * 2 * Math.PI) * d];
            if (openAt(sx, sy)) found = [sx, sy];
          }
        if (found) [x, y] = found;
      }
      // A flagpole on a bridge stands on the rail, at the deck's outer edge, not in the middle of a lane.
      if (kind === 'flagpole') [x, y] = toBridgeRail(x, y);
      if (!openAt(x, y) && !standsOnDeckOrWater(kind, x, y)) {
        dropped++;
        const [dc, dr] = [Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE)];
        const why = ground.inBounds(dc, dr) ? `on ${ground.get(dc, dr)}` : 'outside the map';
        droppedWhy[`${kind} ${why}`] = (droppedWhy[`${kind} ${why}`] ?? 0) + 1;
        if (process.env.DEBUG_FURNITURE && ground.inBounds(dc, dr)) console.log(`  dropped ${kind} ${e.type}/${e.id} at ${Math.round(x)},${Math.round(y)} ${why} ${JSON.stringify(e.tags)}`);
        continue;
      }
      counts[kind] = (counts[kind] ?? 0) + 1;
      furniture.push({
        key: `furniture:${e.type}/${e.id}`,
        kind,
        osm: `${e.type}/${e.id}`,
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        horizontal: horizontal ?? horizontalAt(x, y),
        length,
        backrest: e.tags?.backrest !== 'no',
        ...(LABELLED.has(kind) && e.tags?.name ? { name: e.tags.name } : {}),
        ...(LABELLED.has(kind) && (e.tags?.artist_name || e.tags?.artist) ? { artist: (e.tags.artist_name ?? e.tags.artist).split(/[;,]/)[0].trim() } : {}),
        // The Moa Martinson statue already stands there as a tile (STATUE_SQUARES): the node only supplies its label.
        ...(kind === 'statue' && hasStatueTileNear(x, y) ? { labelOnly: true } : {}),
      });
    }
    console.log(`Street furniture: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}; not on open ground (dropped): ${dropped}`);
    if (process.env.DEBUG_FURNITURE) console.log('Dropped furniture:', JSON.stringify(droppedWhy));
  }

  // Entrances (extras cache): every entrance on a wall gets a stoop on the open ground outside it and a canopy on the roof edge, so doors show on walls the 3/4 view hides
  // too (and the ones on south walls, which have a door in the tile art). The wall edge nearest the node decides which way it faces; no open ground outside, no entrance.
  const entrances: EntranceObj[] = [];
  {
    const dirs: [EntranceObj['facing'], number, number][] = [['E', 1, 0], ['W', -1, 0], ['S', 0, 1], ['N', 0, -1]];
    for (const e of cache.extras?.elements ?? []) {
      if (e.type !== 'node' || !e.tags?.entrance) continue;
      const [x, y] = toTile(e);
      const [c0, r0] = [Math.floor(x), Math.floor(y)];
      let best: { facing: EntranceObj['facing']; at: Vec; d: number; dc: number; dr: number } | undefined;
      for (let r = r0 - 1; r <= r0 + 1; r++)
        for (let c = c0 - 1; c <= c0 + 1; c++) {
          if (!ground.inBounds(c, r) || ground.get(c, r) !== 'building') continue;
          for (const [facing, dc, dr] of dirs) {
            if (!ground.inBounds(c + dc, r + dr) || ground.get(c + dc, r + dr) === 'building') continue;
            // The shared edge, in tile coordinates; the node's nearest point on it.
            const at: Vec = dc ? [dc > 0 ? c + 1 : c, Math.max(r, Math.min(r + 1, y))] : [Math.max(c, Math.min(c + 1, x)), dr > 0 ? r + 1 : r];
            const d = Math.hypot(x - at[0], y - at[1]);
            if (d <= ENTRANCE_REACH_TILES && (!best || d < best.d)) best = { facing, at, d, dc, dr };
          }
        }
      if (!best) continue;
      const [ex, ey] = [best.at[0] * TILE_SIZE, best.at[1] * TILE_SIZE];
      if (!openAt(ex + best.dc * 4, ey + best.dr * 4)) continue; // the wall stands on a road or the water: no room for a stoop
      entrances.push({
        key: `entrance:node/${e.id}`,
        osm: `node/${e.id}`,
        x: Math.round(ex * 10) / 10,
        y: Math.round(ey * 10) / 10,
        facing: best.facing,
        kind: e.tags.entrance === 'main' ? 'main' : e.tags.entrance === 'staircase' ? 'staircase' : 'yes',
      });
    }
    const byFacing: Record<string, number> = {};
    for (const en of entrances) byFacing[en.facing] = (byFacing[en.facing] ?? 0) + 1;
    console.log(`Entrance stoops: ${entrances.length} (${Object.entries(byFacing).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  }

  const tram = {
    tracks: tramTracks
      .map((w) => ({
        id: w.id,
        service: tag(w, 'service') ?? '',
        bridge: !!tag(w, 'bridge'),
        lines: [...(linesOfWay.get(w.id) ?? [])].sort().join(','),
        points: w.geometry.map((p) => px(toTile(p))),
      }))
      .filter((t) => t.points.some(inside)),
    stops: tramStops.map((n) => ({ id: n.id, name: tag(n, 'name')!, ...px(toTile(n)) })).filter(inside),
  };

  // 6. Street lamps: the (few) mapped ones, then generated ones along every street not tagged lit=no.
  const lamps: { x: number; y: number; source: 'osm' | 'generated'; key: string; rule: string; osm: string[] }[] = [];
  const lampGrid = new Map<string, { x: number; y: number }[]>();
  const gapPx = (LAMP_MIN_GAP_M / METRES_PER_TILE) * TILE_SIZE;
  const lampKey = (x: number, y: number) => `${Math.floor(x / gapPx)},${Math.floor(y / gapPx)}`;
  const tooClose = (x: number, y: number) => {
    const [gx, gy] = lampKey(x, y).split(',').map(Number);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const l of lampGrid.get(`${gx + dx},${gy + dy}`) ?? []) if (Math.hypot(l.x - x, l.y - y) < gapPx) return true;
    return false;
  };
  const addLamp = (x: number, y: number, source: 'osm' | 'generated', key: string, osm: string) => {
    lamps.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, source, key, rule: `lamp.${source}`, osm: [osm] });
    const k = lampKey(x, y);
    if (!lampGrid.has(k)) lampGrid.set(k, []);
    lampGrid.get(k)!.push({ x, y });
  };
  for (const el of els)
    if (el.type === 'node' && tag(el, 'highway') === 'street_lamp') {
      const p = px(toTile(el));
      if (inside(p)) addLamp(p.x, p.y, 'osm', `lamp:node/${el.id}`, `node/${el.id}`);
    }
  const lampSpot = (x: number, y: number) => {
    const c = Math.floor(x / TILE_SIZE);
    const r = Math.floor(y / TILE_SIZE);
    const g = ground.get(c, r);
    return (g === 'paving' || g === 'grass' || g === 'platform') && !trees.get(c, r) && extraDecor.get(c, r) === undefined && !laneVector.get(c, r);
  };
  for (const w of roads) {
    if (w.tags?.lit === 'no') continue;
    const line = w.geometry.map(toTile);
    const halfPx = (roadWidth(w.tags!) / 2) * TILE_SIZE + (LAMP_CURB_OFFSET_M / METRES_PER_TILE) * TILE_SIZE;
    const step = LAMP_SPACING_M / METRES_PER_TILE / 2; // half spacing: lamps alternate sides
    samplePolylineWithDir(line, step).forEach(([x, y, dx, dy], i) => {
      if (i === 0) return; // skip the very start (usually a junction)
      const side = i % 2 ? 1 : -1;
      const lx = x * TILE_SIZE - dy * halfPx * side;
      const ly = y * TILE_SIZE + dx * halfPx * side;
      if (inside({ x: lx, y: ly }) && lampSpot(lx, ly) && !tooClose(lx, ly)) addLamp(lx, ly, 'generated', `lamp:way/${w.id}#${i}`, `way/${w.id}`);
    });
  }
  console.log(`Street lamps: ${lamps.filter((l) => l.source === 'osm').length} mapped, ${lamps.filter((l) => l.source === 'generated').length} generated`);

  // Bridges: tiles that were water and are now something you can drive on, as horizontal runs.
  const bridges: { c: number; r: number; w: number }[] = [];
  const overWater = (c: number, r: number) => !!wasWater.get(c, r) && ground.get(c, r) !== 'water' && ground.get(c, r) !== 'building';
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      if (!overWater(c, r) || overWater(c - 1, r)) continue;
      let w = 1;
      while (overWater(c + w, r)) w++;
      bridges.push({ c, r, w });
    }
  console.log(`Bridges: ${bridges.length} tile runs over water`);

  // 7. Road markings, inferred from road tags plus crossing/signal/give-way nodes.
  const specialNodes = new Map<number, Record<string, string>>();
  for (const el of els) if (el.type === 'node' && el.tags?.highway) specialNodes.set(el.id, el.tags);
  const markingRoads = roads
    .filter((w) => w.nodes?.length === w.geometry.length)
    .map((w) => ({ id: w.id, nodes: w.nodes!, points: w.geometry.map((p) => px(toTile(p))), tags: w.tags!, widthPx: roadWidth(w.tags!) * TILE_SIZE }));
  // Road as drawn, pixel-exact: diagonal-cut edge tiles are road only on their road side.
  const squareAreas = (() => {
    const groups = new Map<string, { kind: string; rings: { x: number; y: number }[][] }>();
    for (const q of squareShapes) {
      const k = `${q.kind}:${q.group}`;
      if (!groups.has(k)) groups.set(k, { kind: q.kind, rings: [] });
      groups.get(k)!.rings.push(q.points.map(([x, y]) => ({ x, y })));
    }
    return [...groups.values()];
  })();
  const squareIndex = new ShapeIndex([], [], squareAreas);
  // Markings are drawn by rules over the emitted shapes (see scripts/lib/markings.ts).
  const crossable = vectorRoads.filter((v) => (v.kind === 'asphalt' || v.kind === 'cobble') && v.highway !== 'tram' && !v.bridge).map((v) => ({ key: v.key, osm: v.osm, points: v.points, widthPx: v.widthPx, startNormal: v.startNormal, endNormal: v.endNormal }));
  const mPerPx = METRES_PER_TILE / TILE_SIZE;
  // Bike paths get a bike crossing (dashed lines); footways and gravel paths a zebra, set beside any bike crossing at the same spot.
  const bikeCross = pathCrossings(lanes, crossable, mPerPx, 'bike');
  // The solid band under each bike crossing's squares: the same centreline, a little over each kerb so it joins the visible path, drawn over the asphalt like any raised lane.
  for (const c of bikeCross) {
    if (!c.centre || !c.widthPx) continue;
    const pts = c.centre.map(([x, y]) => [x, y] as Vec);
    const grow = (from: Vec, to: Vec): Vec => {
      const l = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
      return [to[0] + ((to[0] - from[0]) / l) * 3, to[1] + ((to[1] - from[1]) / l) * 3];
    };
    pts[0] = grow(pts[1], pts[0]);
    pts[pts.length - 1] = grow(pts[pts.length - 2], pts[pts.length - 1]);
    raisedLanes.push({ flatStart: true, flatEnd: true, raised: true, key: c.marks[0].key.replace('crossing:bike:', 'lane:cross:').replace(/#\d$/, ''), osm: c.marks[0].osm[0], points: pts.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as Vec), widthPx: c.widthPx });
  }
  const footCross = pathCrossings(
    vectorRoads.filter((v) => (v.kind === 'footway' || v.kind === 'gravel') && !v.bridge).map((v) => ({ key: v.key, osm: v.osm, points: v.points, widthPx: v.widthPx })),
    crossable,
    mPerPx,
    'foot',
    bikeCross,
  );
  const markings: Marking[] = [...bikeCross, ...footCross].flatMap((c) => c.marks).filter((mk) => mk.kind === 'arrow' ? inside(mk) : mk.points.some(inside));
  // Crossings mapped as nodes that no path leads to: on the road through the node (at a junction only on an arm that has a bike crossing).
  markings.push(
    ...nodeCrossings(
      els.flatMap((e) => {
        if (e.type !== 'node' || e.tags?.highway !== 'crossing') return [];
        const through = roads.filter((w) => w.nodes?.includes(e.id));
        return through
          .filter((w) => w.nodes!.length === w.geometry.length && !w.tags!.bridge)
          .sort((a, b) => a.id - b.id)
          .map((w) => {
            const [x, y] = straightRoad.get(w)![w.nodes!.indexOf(e.id)];
            return { id: e.id, osm: `way/${w.id}`, x: x * TILE_SIZE, y: y * TILE_SIZE, tags: e.tags!, junction: through.length > 1 };
          });
      }),
      crossable,
      markings,
      mPerPx,
      bikeCross,
    ).filter((mk) => mk.kind === 'zebra' && mk.points.some(inside)),
  );
  // A crossing over a street drawn as several road shapes got a zebra per shape: one each.
  markings.splice(0, markings.length, ...joinZebras(markings));
  // Parking stalls: on plain asphalt tiles of the lot that no road, bike lane or decor covers. Surface car parks get them
  // by default; the editor's yes/no decisions (layer `parking`, op `set`, `slots`) override that for any lot or asphalt square.
  const decisions = new Map<string, boolean>();
  for (const e of readEdits())
    if (e.layer === 'parking' && e.op === 'set' && e.target && typeof e.set?.slots === 'boolean') decisions.set(e.target, e.set.slots);
  let lotsWithSlots = 0;
  for (const [i, lot] of lots.entries()) {
    const decided = decisions.get(lot.key);
    const want = decided ?? (lot.tagged && SLOT_PARKING.has(lot.parkingTag));
    const name = tag(lot.el, 'name');
    lot.name = name;
    lot.status = lot.tagged ? 'skipped' : 'candidate';
    if (!want) {
      lot.why = decided === false ? 'turned off in the editor' : lot.tagged ? `parking=${lot.parkingTag}` : 'asphalt square, not tagged as parking';
      continue;
    }
    if (lot.cells.length < 20) {
      lot.why = 'too small';
      continue;
    }
    const cs = lot.cells.map((p) => p[0]);
    const rs = lot.cells.map((p) => p[1]);
    // Open lot ground: plain asphalt of this lot that no road, bike lane or decor covers, and wholly inside the lot's outline
    // (the game draws the lot from the polygon, so a tile cell may stick out over its edge).
    const free = (c: number, r: number) => {
      if (c < 0 || r < 0 || c >= cols || r >= rows || lotAt.get(c, r) !== i || roadStroked.get(c, r) || laneVector.get(c, r)) return false;
      if (ground.get(c, r) !== 'asphalt' || decorIds[r * cols + c] >= 0) return false;
      const [x0, y0, x1, y1] = [c * TILE_SIZE + 1, r * TILE_SIZE + 1, (c + 1) * TILE_SIZE - 1, (r + 1) * TILE_SIZE - 1];
      return [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].every(([x, y]) => squareIndex.kindAt(x, y) === 'asphalt');
    };
    const lay = layoutLot({
      key: `${lot.el.type}/${lot.el.id}`,
      bbox: { x0: Math.min(...cs) * TILE_SIZE, y0: Math.min(...rs) * TILE_SIZE, x1: (Math.max(...cs) + 1) * TILE_SIZE, y1: (Math.max(...rs) + 1) * TILE_SIZE },
      tileFree: free,
    });
    if (!lay.stalls) {
      lot.why = 'no room for stalls (too little open asphalt)';
      continue;
    }
    lot.status = 'stalls';
    lot.stalls = lay.stalls;
    lotsWithSlots++;
    markings.push(...lay.markings.filter((mk) => mk.points.some(inside)));
    console.log(`  parking ${lot.el.type}/${lot.el.id}${name ? ` ${name}` : ''}: ${lay.stalls} stalls`);
  }
  console.log(`Parking stalls painted in ${lotsWithSlots} of ${lots.length} lots`);
  const markingCounts: Record<string, number> = {};
  for (const mk of markings) markingCounts[mk.kind] = (markingCounts[mk.kind] ?? 0) + 1;
  console.log('Road markings:', Object.entries(markingCounts).map(([k, v]) => `${k} ${v}`).join(', '));

  // 8. Tram routes: each direction of each line as one path with its stops, for NPC trams.
  const tramRoutes = buildTramRoutes(els, (p) => px(toTile(p)), inside);
  console.log(`Tram routes: ${tramRoutes.map((r) => `${r.line} (${r.stops.length} stops)`).join(', ')}`);

  // 9. Road signs, on open ground beside the road and clear of lamp posts.
  const nearLamp = (x: number, y: number) => {
    const [gx, gy] = lampKey(x, y).split(',').map(Number);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const l of lampGrid.get(`${gx + dx},${gy + dy}`) ?? []) if (Math.hypot(l.x - x, l.y - y) < SIGN_LAMP_GAP_M / METRES_PER_TILE * TILE_SIZE) return true;
    return false;
  };
  const roadSigns = buildSigns(markingRoads, specialNodes, METRES_PER_TILE / TILE_SIZE, (x, y) => inside({ x, y }) && lampSpot(x, y) && !nearLamp(x, y));
  const signCounts: Record<string, number> = {};
  for (const sg of roadSigns) signCounts[sg.kind] = (signCounts[sg.kind] ?? 0) + 1;
  console.log('Road signs:', Object.entries(signCounts).map(([k, v]) => `${k} ${v}`).join(', '));

  // Validation: conflicts between the emitted shapes, reported before anything is rendered.
  {
    const ways = new Map<number, OsmWay>();
    for (const w of els) if (w.type === 'way') ways.set(w.id, w);
    const conflicts = validateShapes([...vectorRoads.filter((v) => v.kind !== 'footway' && v.kind !== 'steps' && v.kind !== 'boardwalk'), ...lanes], ways, (x, y) => ground.get(Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE)) === 'water').filter((c) => c.at[0] >= 0 && c.at[1] >= 0 && c.at[0] <= cols * TILE_SIZE && c.at[1] <= rows * TILE_SIZE);
    writeFileSync('data/map-conflicts.json', JSON.stringify(conflicts, null, 1) + '\n');
    console.log(`Validation: ${conflicts.length} shape conflicts (data/map-conflicts.json)`);
  }

  return { cols, rows, groundIds, decorIds, spawn, rotation, origin, minU, maxV, tileToLatLon, ground, trees, streets: named, tram, lamps, bridges, markings, tramRoutes, roadSigns, lots, lanes: [...lanes, ...raisedLanes], vectorRoads, areaShapes, islands, roundabouts, squareShapes, plates, shopSigns, barriers, furniture, entrances, buildings, buildingAt };
}

function findSpawn(ground: Grid<Ground>, mainRoad: Grid<boolean>, cols: number, rows: number) {
  const road = (c: number, r: number) => isRoad(ground.get(c, r));
  const run = (c: number, r: number, dc: number, dr: number) => {
    let n = 0;
    while (n < 30 && road(c + dc * (n + 1), r + dr * (n + 1))) n++;
    return n;
  };
  let best: { c: number; r: number; d: number; heading: number } | undefined;
  for (let r = 2; r < rows - 2; r++)
    for (let c = 2; c < cols - 2; c++) {
      if (!mainRoad.get(c, r)) continue;
      // Middle of the carriageway: road on both sides, and a long straight run along one axis.
      const [e, w, s, n] = [run(c, r, 1, 0), run(c, r, -1, 0), run(c, r, 0, 1), run(c, r, 0, -1)];
      const half = Math.floor(MAIN_ROAD_TILES / 2);
      const horizontal = e >= 16 && w >= 16 && n >= half && s >= half && n + s < MAIN_ROAD_TILES;
      const vertical = n >= 16 && s >= 16 && e >= half && w >= half && e + w < MAIN_ROAD_TILES;
      if (!horizontal && !vertical) continue;
      const d = Math.hypot(c - cols / 2, r - rows / 2);
      if (!best || d < best.d) best = { c, r, d, heading: horizontal ? 0 : -90 };
    }
  if (!best) throw new Error('No spawn point found');
  return { x: (best.c + 0.5) * TILE_SIZE, y: (best.r + 0.5) * TILE_SIZE, heading: best.heading };
}

function hash(x: number, y: number, seed: number) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function toTiled(m: ReturnType<typeof buildMap>, cache: Cache) {
  const gid = (id: number) => (id < 0 ? 0 : id + 1);
  const tiles = [];
  for (let id = 0; id < TILE_COUNT; id++) {
    const surface = surfaceOfTileId(id);
    const name = tileName(id);
    const properties = [];
    if (name) properties.push({ name: 'name', type: 'string', value: name });
    if (surface) properties.push({ name: 'surface', type: 'string', value: surface });
    if (properties.length) tiles.push({ id, properties });
  }
  const layer = (id: number, name: string, data: number[]) => ({
    id,
    name,
    type: 'tilelayer',
    x: 0,
    y: 0,
    width: m.cols,
    height: m.rows,
    opacity: 1,
    visible: true,
    data: data.map(gid),
  });
  const nw = m.tileToLatLon(0, 0);
  return {
    type: 'map',
    version: '1.10',
    tiledversion: '1.11.0',
    orientation: 'orthogonal',
    renderorder: 'right-down',
    infinite: false,
    compressionlevel: -1,
    width: m.cols,
    height: m.rows,
    tilewidth: TILE_SIZE,
    tileheight: TILE_SIZE,
    nextlayerid: 23,
    nextobjectid: m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + m.bridges.length + m.markings.length + m.tramRoutes.length + m.roadSigns.length + m.lots.length + m.lanes.length + m.vectorRoads.length + m.areaShapes.length + m.islands.length + m.squareShapes.length + m.roundabouts.length + 2,
    properties: [
      { name: 'attribution', type: 'string', value: cache.attribution },
      { name: 'osmTimestamp', type: 'string', value: cache.features.osm3s?.timestamp_osm_base ?? cache.fetchedAt },
      { name: 'metresPerTile', type: 'float', value: METRES_PER_TILE },
      { name: 'gridRotationDeg', type: 'float', value: Number(m.rotation.toFixed(4)) },
      { name: 'originLat', type: 'float', value: m.origin.lat },
      { name: 'originLon', type: 'float', value: m.origin.lon },
      { name: 'frameMinU', type: 'float', value: Number(m.minU.toFixed(3)) },
      { name: 'frameMaxV', type: 'float', value: Number(m.maxV.toFixed(3)) },
      { name: 'nwCornerLatLon', type: 'string', value: `${nw.lat.toFixed(6)},${nw.lon.toFixed(6)}` },
    ],
    tilesets: [
      {
        firstgid: 1,
        name: 'tiles',
        image: '../tiles/tiles.png',
        imagewidth: TILESET_COLUMNS * TILE_SIZE,
        imageheight: TILESET_ROWS * TILE_SIZE,
        tilewidth: TILE_SIZE,
        tileheight: TILE_SIZE,
        columns: TILESET_COLUMNS,
        tilecount: TILE_COUNT,
        margin: 0,
        spacing: 0,
        tiles,
      },
    ],
    layers: [
      layer(1, 'ground', m.groundIds),
      layer(2, 'decor', m.decorIds),
      {
        id: 3,
        name: 'objects',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: true,
        x: 0,
        y: 0,
        objects: [
          {
            id: 1,
            name: 'spawn',
            type: 'spawn',
            x: m.spawn.x,
            y: m.spawn.y,
            width: 0,
            height: 0,
            point: true,
            rotation: 0,
            visible: true,
            properties: [{ name: 'heading', type: 'float', value: m.spawn.heading }],
          },
        ],
      },
      {
        id: 4,
        name: 'streets',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: true,
        x: 0,
        y: 0,
        objects: m.streets.map((st, i) => {
          const [o] = st.points;
          const rel = st.points.map((p) => ({ x: Math.round((p.x - o.x) * 10) / 10, y: Math.round((p.y - o.y) * 10) / 10 }));
          return {
            id: i + 2,
            name: st.name,
            type: st.kind,
            x: o.x,
            y: o.y,
            width: 0,
            height: 0,
            rotation: 0,
            visible: true,
            ...(st.kind === 'street' ? { polyline: rel } : { polygon: rel }),
            properties: [
              { name: 'highway', type: 'string', value: st.highway },
              { name: 'widthPx', type: 'float', value: st.widthPx },
              ...(st.oneway ? [{ name: 'oneway', type: 'int', value: st.oneway }] : []),
              ...(st.bikeBothWays ? [{ name: 'bikeBothWays', type: 'bool', value: true }] : []),
              ...(st.roundabout ? [{ name: 'roundabout', type: 'bool', value: true }] : []),
              ...(st.noCars ? [{ name: 'noCars', type: 'bool', value: true }] : []),
              ...(st.noBikes ? [{ name: 'noBikes', type: 'bool', value: true }] : []),
            ],
          };
        }),
      },
      {
        // Tram tracks (one polyline per track centreline) and stops; the game draws the rails.
        id: 5,
        name: 'tram',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: true,
        x: 0,
        y: 0,
        objects: [
          ...m.tram.tracks.map((t, i) => {
            const [o] = t.points;
            return {
              id: m.streets.length + 2 + i,
              name: t.lines ? `Linje ${t.lines}` : t.service || 'track',
              type: 'track',
              x: o.x,
              y: o.y,
              width: 0,
              height: 0,
              rotation: 0,
              visible: true,
              polyline: t.points.map((p) => ({ x: Math.round((p.x - o.x) * 10) / 10, y: Math.round((p.y - o.y) * 10) / 10 })),
              properties: [
                { name: 'osmId', type: 'int', value: t.id },
                { name: 'lines', type: 'string', value: t.lines },
                { name: 'service', type: 'string', value: t.service },
                { name: 'bridge', type: 'bool', value: t.bridge },
              ],
            };
          }),
          ...m.tram.stops.map((st, i) => ({
            id: m.streets.length + m.tram.tracks.length + 2 + i,
            name: st.name,
            type: 'stop',
            x: st.x,
            y: st.y,
            width: 0,
            height: 0,
            point: true,
            rotation: 0,
            visible: true,
            properties: [{ name: 'osmId', type: 'int', value: st.id }],
          })),
        ],
      },
      {
        // Street lamps as points at the foot of the post; 'source' is osm or generated.
        id: 6,
        name: 'lights',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: true,
        x: 0,
        y: 0,
        objects: m.lamps.map((l, i) => ({
          id: m.streets.length + m.tram.tracks.length + m.tram.stops.length + 2 + i,
          name: '',
          type: 'street_lamp',
          x: l.x,
          y: l.y,
          width: 0,
          height: 0,
          point: true,
          rotation: 0,
          visible: true,
          properties: [{ name: 'source', type: 'string', value: l.source }, ...provenanceProps(l)],
        })),
      },
      {
        // Spans over water (bridges, tram decks) as rectangles: drivable on top, a boat passes underneath.
        id: 7,
        name: 'bridges',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.bridges.map((b, i) => ({
          id: m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + 2 + i,
          name: '',
          type: 'bridge',
          x: b.c * TILE_SIZE,
          y: b.r * TILE_SIZE,
          width: b.w * TILE_SIZE,
          height: TILE_SIZE,
          rotation: 0,
          visible: true,
        })),
      },
      {
        // Painted road markings; the game draws them. Lines/stop lines/give-way rows/zebras are polylines,
        // turn arrows are points (rotation = direction of travel, 0 = east).
        id: 8,
        name: 'markings',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: true,
        x: 0,
        y: 0,
        objects: m.markings.map((mk, i) =>
          markingObject(mk, m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + m.bridges.length + 2 + i),
        ),
      },
      {
        // One polyline per direction of each tram line, with its stops as distances (px) along it.
        id: 9,
        name: 'tramRoutes',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.tramRoutes.map((r, i) => ({
          id: m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + m.bridges.length + m.markings.length + 2 + i,
          name: r.name,
          type: 'route',
          x: r.path[0].x,
          y: r.path[0].y,
          width: 0,
          height: 0,
          rotation: 0,
          visible: true,
          polyline: r.path.map((p) => ({ x: Math.round((p.x - r.path[0].x) * 10) / 10, y: Math.round((p.y - r.path[0].y) * 10) / 10 })),
          properties: [
            { name: 'line', type: 'string', value: r.line },
            { name: 'osmId', type: 'int', value: r.osmId },
            { name: 'stops', type: 'string', value: JSON.stringify(r.stops) },
          ],
        })),
      },
      {
        // Road signs as points at the foot of the post. 'facing' is the travel direction of the traffic
        // the sign is for (degrees, 0 = east); 'frame' indexes public/assets/sprites/signs.png.
        id: 10,
        name: 'signs',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: true,
        x: 0,
        y: 0,
        objects: m.roadSigns.map((sg: Sign, i) => ({
          id: m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + m.bridges.length + m.markings.length + m.tramRoutes.length + 2 + i,
          name: sg.kind === 'speed' ? `${sg.value} km/h` : sg.kind,
          type: sg.kind,
          x: sg.x,
          y: sg.y,
          width: 0,
          height: 0,
          point: true,
          rotation: 0,
          visible: true,
          properties: [
            ...provenanceProps(sg),
            { name: 'frame', type: 'int', value: signFrame(sg.kind, sg.value)! },
            { name: 'facing', type: 'float', value: Math.round((sg.facing * 180) / Math.PI) },
            ...(sg.value !== undefined ? [{ name: 'value', type: 'int', value: sg.value }] : []),
            ...(sg.group !== undefined ? [{ name: 'group', type: 'int', value: sg.group }, { name: 'groups', type: 'int', value: sg.groups! }] : []),
          ],
        })),
      },
      {
        // Every car park and asphalt square as a polygon, for the map editor's yes/no review of painted stalls.
        // `status`: stalls (painted), skipped or candidate; `why` says why not. Editor decisions arrive as the `slots` property.
        id: 11,
        name: 'parking',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.lots.map((lot: ParkingLot, i) => {
          const pts = lot.ring.map(([c, r]) => ({ x: Math.round(c * TILE_SIZE * 10) / 10, y: Math.round(r * TILE_SIZE * 10) / 10 }));
          return {
            id: m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + m.bridges.length + m.markings.length + m.tramRoutes.length + m.roadSigns.length + 2 + i,
            name: lot.name ?? '',
            type: 'lot',
            x: pts[0].x,
            y: pts[0].y,
            width: 0,
            height: 0,
            rotation: 0,
            visible: true,
            polygon: pts.map((q) => ({ x: Math.round((q.x - pts[0].x) * 10) / 10, y: Math.round((q.y - pts[0].y) * 10) / 10 })),
            properties: [
              { name: 'key', type: 'string', value: lot.key },
              { name: 'rule', type: 'string', value: 'parking.lot' },
              { name: 'osm', type: 'string', value: `${lot.el.type}/${lot.el.id}` },
              { name: 'status', type: 'string', value: lot.status ?? 'skipped' },
              { name: 'why', type: 'string', value: lot.why ?? '' },
              { name: 'stalls', type: 'int', value: lot.stalls ?? 0 },
              { name: 'tiles', type: 'int', value: lot.cells.length },
              { name: 'parking', type: 'string', value: lot.parkingTag },
              { name: 'access', type: 'string', value: lot.el.tags?.access ?? '' },
            ],
          };
        }),
      },
      {
        // Every building as its OSM outline plus the tiles it ended up with, for the map editor (colours, floors, roof, hand-reshaping).
        // `cells` is run-length text (see encodeCells); `wallTint`/`roofTint` index WALL_TINTS/ROOF_TINTS as generated (editor overrides arrive as `wall`/`roof`).
        id: 30,
        name: 'buildings',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.buildings.flatMap((b, i) => {
          const cells = b.cells.filter(([c, r]) => m.buildingAt.get(c, r) === i && m.ground.get(c, r) === 'building');
          if (!cells.length) return [];
          const pts = b.ring.slice(0, -1).map(([c, r]) => ({ x: Math.round(c * TILE_SIZE * 10) / 10, y: Math.round(r * TILE_SIZE * 10) / 10 }));
          const tags = b.el.tags ?? {};
          return [{
            id: 1_000_000 + i,
            name: tags.name ?? '',
            type: 'building',
            x: pts[0].x,
            y: pts[0].y,
            width: 0,
            height: 0,
            rotation: 0,
            visible: true,
            polygon: pts.map((q) => ({ x: Math.round((q.x - pts[0].x) * 10) / 10, y: Math.round((q.y - pts[0].y) * 10) / 10 })),
            properties: [
              { name: 'key', type: 'string', value: b.key },
              { name: 'rule', type: 'string', value: 'building.osm' },
              { name: 'osm', type: 'string', value: `${b.el.type}/${b.el.id}` },
              { name: 'style', type: 'string', value: b.style },
              { name: 'wallTint', type: 'int', value: b.wallTint },
              { name: 'roofTint', type: 'int', value: b.roofTint },
              { name: 'floors', type: 'int', value: b.floors },
              { name: 'roofShape', type: 'string', value: b.roofShape ?? 'plain' },
              { name: 'dormers', type: 'bool', value: b.dormers },
              { name: 'cells', type: 'string', value: encodeCells(cells) },
            ],
          }];
        }),
      },
      {
        // Bike lane stretches at an angle to the tile grid, as centreline polylines; the game strokes them at pixel resolution.
        id: 12,
        name: 'lanes',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: true,
        x: 0,
        y: 0,
        objects: m.lanes.map((lane: VectorLane, i) => {
          const [o] = lane.points;
          return {
            id: m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + m.bridges.length + m.markings.length + m.tramRoutes.length + m.roadSigns.length + m.lots.length + 2 + i,
            name: '',
            type: 'bikelane',
            x: o[0],
            y: o[1],
            width: 0,
            height: 0,
            rotation: 0,
            visible: true,
            polyline: lane.points.map((p) => ({ x: Math.round((p[0] - o[0]) * 10) / 10, y: Math.round((p[1] - o[1]) * 10) / 10 })),
            properties: [
              { name: 'key', type: 'string', value: lane.key },
              { name: 'rule', type: 'string', value: 'bikelane.vector' },
              ...(lane.bridge ? [{ name: 'bridge', type: 'bool', value: true }] : []),
              ...(lane.raised ? [{ name: 'raised', type: 'bool', value: true }] : []),
              ...(lane.flatStart ? [{ name: 'flatStart', type: 'bool', value: true }] : []),
              ...(lane.flatEnd ? [{ name: 'flatEnd', type: 'bool', value: true }] : []),
              { name: 'osm', type: 'string', value: lane.osm },
              { name: 'widthPx', type: 'float', value: lane.widthPx },
            ],
          };
        }),
      },
      {
        // Road stretches at an angle to the tile grid, as centreline polylines; the game strokes them at pixel resolution.
        id: 13,
        name: 'roadshapes',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: true,
        x: 0,
        y: 0,
        objects: m.vectorRoads.map((road: VectorRoad, i) => {
          const [o] = road.points;
          return {
            id: m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + m.bridges.length + m.markings.length + m.tramRoutes.length + m.roadSigns.length + m.lots.length + m.lanes.length + 2 + i,
            name: '',
            type: 'road',
            x: o[0],
            y: o[1],
            width: 0,
            height: 0,
            rotation: 0,
            visible: true,
            polyline: road.points.map((p) => ({ x: Math.round((p[0] - o[0]) * 10) / 10, y: Math.round((p[1] - o[1]) * 10) / 10 })),
            properties: [
              { name: 'key', type: 'string', value: road.key },
              { name: 'rule', type: 'string', value: 'road.vector' },
              { name: 'osm', type: 'string', value: road.osm },
              { name: 'kind', type: 'string', value: road.kind },
              { name: 'highway', type: 'string', value: road.highway },
              { name: 'widthPx', type: 'float', value: road.widthPx },
              ...(road.bridge ? [{ name: 'bridge', type: 'bool', value: true }] : []),
              ...(road.flatStart ? [{ name: 'flatStart', type: 'bool', value: true }] : []),
              ...(road.flatEnd ? [{ name: 'flatEnd', type: 'bool', value: true }] : []),
              ...(road.startNormal ? [{ name: 'startNx', type: 'float', value: road.startNormal[0] }, { name: 'startNy', type: 'float', value: road.startNormal[1] }] : []),
              ...(road.endNormal ? [{ name: 'endNx', type: 'float', value: road.endNormal[0] }, { name: 'endNy', type: 'float', value: road.endNormal[1] }] : []),
            ],
          };
        }),
      },
      {
        // Outlines of grass and water areas; the game draws the boundary between grass, paving and water from them.
        id: 14,
        name: 'areashapes',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.areaShapes.map((a: AreaShape, i) => {
          const [o] = a.points;
          return {
            id: m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + m.bridges.length + m.markings.length + m.tramRoutes.length + m.roadSigns.length + m.lots.length + m.lanes.length + m.vectorRoads.length + 2 + i,
            name: '',
            type: a.kind,
            x: o[0],
            y: o[1],
            width: 0,
            height: 0,
            rotation: 0,
            visible: true,
            polygon: a.points.map((p) => ({ x: Math.round((p[0] - o[0]) * 10) / 10, y: Math.round((p[1] - o[1]) * 10) / 10 })),
            properties: [
              { name: 'key', type: 'string', value: a.key },
              { name: 'rule', type: 'string', value: `area.${a.kind}` },
              { name: 'group', type: 'string', value: a.group },
            ],
          };
        }),
      },
      {
        // Splitter islands in roundabout approaches: paving polygons carved out of the road shapes.
        id: 15,
        name: 'islands',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: true,
        x: 0,
        y: 0,
        objects: m.islands.map((isl: RoadIsland, i) => {
          const [o] = isl.points;
          return {
            id: m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + m.bridges.length + m.markings.length + m.tramRoutes.length + m.roadSigns.length + m.lots.length + m.lanes.length + m.vectorRoads.length + m.areaShapes.length + 2 + i,
            name: '',
            type: 'island',
            x: o[0],
            y: o[1],
            width: 0,
            height: 0,
            rotation: 0,
            visible: true,
            polygon: isl.points.map((p) => ({ x: Math.round((p[0] - o[0]) * 10) / 10, y: Math.round((p[1] - o[1]) * 10) / 10 })),
            properties: [
              { name: 'key', type: 'string', value: isl.key },
              { name: 'rule', type: 'string', value: isl.rule ?? 'road.island' },
              { name: 'osm', type: 'string', value: isl.osm },
            ],
          };
        }),
      },
      {
        // Middles of roundabouts (circles: x/y centre, `r` radius in px): people keep out.
        id: 17,
        name: 'roundabouts',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.roundabouts.map((rb: Roundabout, i) => ({
          id: m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + m.bridges.length + m.markings.length + m.tramRoutes.length + m.roadSigns.length + m.lots.length + m.lanes.length + m.vectorRoads.length + m.areaShapes.length + m.islands.length + m.squareShapes.length + 2 + i,
          name: '',
          type: 'roundabout',
          x: rb.x,
          y: rb.y,
          width: 0,
          height: 0,
          rotation: 0,
          visible: true,
          properties: [
            { name: 'key', type: 'string', value: rb.key },
            { name: 'r', type: 'float', value: rb.r },
          ],
        })),
      },
      {
        // House-number plates (points at the top-left of the facade tile they sit on); the game draws them with the pixel font.
        id: 18,
        name: 'plates',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.plates.map((p: HousePlate, i) => ({
          id: 200000 + i,
          name: '',
          type: 'plate',
          x: p.x,
          y: p.y,
          width: 0,
          height: 0,
          point: true,
          rotation: 0,
          visible: true,
          properties: [
            { name: 'key', type: 'string', value: p.key },
            { name: 'rule', type: 'string', value: 'plate.housenumber' },
            { name: 'osm', type: 'string', value: p.osm },
            { name: 'text', type: 'string', value: p.text },
            { name: 'ax', type: 'int', value: p.ax },
            { name: 'street', type: 'string', value: p.street },
          ],
        })),
      },
      {
        // Fences, walls, hedges, rails (polylines) and bollards, blocks (points); gates are either. The game draws them and makes all but gates solid (src/game/Barriers.ts).
        id: 19,
        name: 'barriers',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.barriers.map((b: BarrierObj, i) => {
          const [o] = b.points ?? [[b.x!, b.y!]];
          return {
            id: 300000 + i,
            name: '',
            type: 'barrier',
            x: o[0],
            y: o[1],
            width: 0,
            height: 0,
            rotation: 0,
            visible: true,
            ...(b.points ? { polyline: b.points.map((p) => ({ x: Math.round((p[0] - o[0]) * 10) / 10, y: Math.round((p[1] - o[1]) * 10) / 10 })) } : { point: true }),
            properties: [
              { name: 'key', type: 'string', value: b.key },
              { name: 'rule', type: 'string', value: 'barrier.osm' },
              { name: 'osm', type: 'string', value: b.osm },
              { name: 'kind', type: 'string', value: b.kind },
            ],
          };
        }),
      },
      {
        // Street furniture as points (x, y = where it stands); the game draws it and makes the sturdier kinds solid (src/game/Furniture.ts).
        id: 20,
        name: 'furniture',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.furniture.map((f: FurnitureObj, i) => ({
          id: 400000 + i,
          name: '',
          type: 'furniture',
          x: f.x,
          y: f.y,
          width: 0,
          height: 0,
          point: true,
          rotation: 0,
          visible: true,
          properties: [
            { name: 'key', type: 'string', value: f.key },
            { name: 'rule', type: 'string', value: 'furniture.osm' },
            { name: 'osm', type: 'string', value: f.osm },
            { name: 'kind', type: 'string', value: f.kind },
            { name: 'horizontal', type: 'bool', value: f.horizontal },
            ...(f.length ? [{ name: 'length', type: 'int', value: f.length }] : []),
            ...(f.kind === 'bench' ? [{ name: 'backrest', type: 'bool', value: f.backrest }] : []),
            ...(f.name ? [{ name: 'name', type: 'string', value: f.name }] : []),
            ...(f.artist ? [{ name: 'artist', type: 'string', value: f.artist }] : []),
            ...(f.labelOnly ? [{ name: 'labelOnly', type: 'bool', value: true }] : []),
          ],
        })),
      },
      {
        // Entrances (points on the wall edge, `facing` = the side the door opens to): the game draws a stoop and canopy and lights the door at night (src/game/Entrances.ts).
        id: 21,
        name: 'entrances',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.entrances.map((en: EntranceObj, i) => ({
          id: 500000 + i,
          name: '',
          type: 'entrance',
          x: en.x,
          y: en.y,
          width: 0,
          height: 0,
          point: true,
          rotation: 0,
          visible: true,
          properties: [
            { name: 'key', type: 'string', value: en.key },
            { name: 'rule', type: 'string', value: 'entrance.osm' },
            { name: 'osm', type: 'string', value: en.osm },
            { name: 'facing', type: 'string', value: en.facing },
            { name: 'kind', type: 'string', value: en.kind },
          ],
        })),
      },
      {
        // Squares and car parks as polygons; the game draws them at pixel resolution (cobble or asphalt with a curb).
        id: 16,
        name: 'squareshapes',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.squareShapes.map((sq: SquareShape, i) => {
          const [o] = sq.points;
          return {
            id: m.streets.length + m.tram.tracks.length + m.tram.stops.length + m.lamps.length + m.bridges.length + m.markings.length + m.tramRoutes.length + m.roadSigns.length + m.lots.length + m.lanes.length + m.vectorRoads.length + m.areaShapes.length + m.islands.length + 2 + i,
            name: '',
            type: sq.kind,
            x: o[0],
            y: o[1],
            width: 0,
            height: 0,
            rotation: 0,
            visible: true,
            polygon: sq.points.map((p) => ({ x: Math.round((p[0] - o[0]) * 10) / 10, y: Math.round((p[1] - o[1]) * 10) / 10 })),
            properties: [
              { name: 'key', type: 'string', value: sq.key },
              { name: 'rule', type: 'string', value: sq.parking ? 'area.parking' : 'area.square' },
              { name: 'group', type: 'string', value: sq.group },
            ],
          };
        }),
      },
      {
        // Signs over storefronts: what the place is, in Swedish; the game draws them with the pixel font (src/game/ShopSigns.ts).
        id: 22,
        name: 'shopsigns',
        type: 'objectgroup',
        draworder: 'topdown',
        opacity: 1,
        visible: false,
        x: 0,
        y: 0,
        objects: m.shopSigns.map((sg: ShopSign, i) => ({
          id: 210000 + i,
          name: '',
          type: 'shopsign',
          x: sg.x,
          y: sg.y,
          width: sg.width,
          height: 0,
          rotation: 0,
          visible: true,
          properties: [
            { name: 'key', type: 'string', value: sg.key },
            { name: 'rule', type: 'string', value: 'shop.sign' },
            { name: 'osm', type: 'string', value: sg.osm },
            { name: 'text', type: 'string', value: sg.text },
            { name: 'facade', type: 'string', value: sg.facade },
          ],
        })),
      },
    ],
  };
}

function markingObject(mk: Marking, id: number) {
  const base = { id, name: '', type: mk.kind, width: 0, height: 0, rotation: 0, visible: true };
  const r = (v: number) => Math.round(v * 10) / 10;
  if (mk.kind === 'arrow')
    return {
      ...base,
      x: r(mk.x),
      y: r(mk.y),
      point: true,
      rotation: r((mk.angle * 180) / Math.PI),
      properties: [{ name: 'turn', type: 'string', value: mk.turn }, ...provenanceProps(mk)],
    };
  const [o] = mk.points;
  const props =
    mk.kind === 'line'
      ? [
          { name: 'style', type: 'string', value: mk.style },
          { name: 'dash', type: 'float', value: r(mk.dash) },
          { name: 'gap', type: 'float', value: r(mk.gap) },
        ]
      : mk.kind === 'stop'
        ? [{ name: 'width', type: 'float', value: mk.width }]
        : mk.kind === 'zebra'
          ? [{ name: 'depth', type: 'float', value: r(mk.depth) }]
          : mk.kind === 'slots'
            ? [
                { name: 'depth', type: 'float', value: r(mk.depth) },
                { name: 'pitch', type: 'float', value: r(mk.pitch) },
              ]
          : [
              { name: 'towardsX', type: 'float', value: r(mk.towards.x) },
              { name: 'towardsY', type: 'float', value: r(mk.towards.y) },
            ];
  return { ...base, x: r(o.x), y: r(o.y), polyline: mk.points.map((p) => ({ x: r(p.x - o.x), y: r(p.y - o.y) })), properties: [...props, ...provenanceProps(mk)] };
}

/** Tiled properties recording where a generated feature came from (used by the map editor and edit analysis). */
function provenanceProps(p: { key: string; rule: string; osm: string[] }) {
  return [
    { name: 'key', type: 'string', value: p.key },
    { name: 'rule', type: 'string', value: p.rule },
    { name: 'osm', type: 'string', value: p.osm.join(' ') },
  ];
}

/** A house-number plate on a facade tile. */
interface HousePlate {
  key: string;
  text: string;
  street: string;
  /** Top-left of the facade tile, px. */
  x: number;
  y: number;
  /** Where the plate is centred across the tile, px (above the door when there is one). */
  ax: number;
  osm: string;
}

/** A sign over a storefront: the top-left of the leftmost tile of its run, and the run's width in px. */
interface ShopSign {
  key: string;
  text: string;
  facade: string;
  x: number;
  y: number;
  width: number;
  osm: string;
}

/** An entrance on a wall: the point on the wall's edge and the side it opens to. */
interface EntranceObj {
  key: string;
  osm: string;
  x: number;
  y: number;
  facing: 'N' | 'E' | 'S' | 'W';
  kind: 'main' | 'staircase' | 'yes';
}

/** A piece of street furniture: where it stands, which way it lies, and (for areas such as bike racks) how long it is. */
interface FurnitureObj {
  key: string;
  kind: string;
  osm: string;
  x: number;
  y: number;
  horizontal: boolean;
  length?: number;
  backrest: boolean;
  /** Bus stops, artworks and memorials: their name, and the artist; the game shows them on a sign when you pass. */
  name?: string;
  artist?: string;
  /** Drawn elsewhere (as a tile): the object only carries the label. */
  labelOnly?: boolean;
}

/** What the game draws for an OSM element of street furniture (undefined: not drawn). */
function furnitureKind(e: OsmElement): string | undefined {
  const t = e.tags;
  if (!t) return undefined;
  switch (t.amenity) {
    case 'bench': return 'bench';
    case 'waste_basket': case 'waste_disposal': return 'bin';
    case 'shelter': return 'shelter';
    case 'bicycle_parking': return 'bikerack';
    case 'post_box': return 'postbox';
    case 'recycling': return 'recycling';
    case 'fountain': case 'drinking_water': return 'fountain';
    case 'vending_machine': return 'vending';
    case 'charging_station': return 'charger';
  }
  if (t.highway === 'bus_stop') return 'busstop';
  if (t.tourism === 'artwork') {
    const at = t.artwork_type;
    return at === 'statue' || at === 'bust' ? 'statue' : at === 'fountain' ? 'fountain' : at === 'monument' || at === 'obelisk' ? 'monument' : 'sculpture';
  }
  if (t.historic === 'memorial') return t.memorial === 'statue' || t.memorial === 'bust' ? 'statue' : 'stele';
  if (t.historic === 'monument') return 'monument';
  if (t.man_made === 'flagpole') return 'flagpole';
  if (t.leisure === 'picnic_table') return 'picnic';
  if (t.leisure === 'playground') return 'playground';
  return undefined;
}

/** A barrier from the extras cache: a polyline (`points`) or a single point (`x`, `y`). */
interface BarrierObj {
  key: string;
  kind: string;
  osm: string;
  points?: Vec[];
  x?: number;
  y?: number;
}

/** What the game draws for an OSM `barrier=*` element (undefined: not drawn). Gates and bollards also come as nodes. */
function barrierKind(e: OsmElement): string | undefined {
  const b = e.tags?.barrier;
  if (!b) return undefined;
  if (e.type === 'node') {
    if (['gate', 'swing_gate', 'lift_gate', 'sliding_gate', 'kissing_gate'].includes(b)) return 'gate';
    if (b === 'bollard') return 'bollard';
    if (b === 'block' || b === 'jersey_barrier') return 'block';
    return undefined;
  }
  if (e.type !== 'way') return undefined;
  if (b === 'fence' || b === 'wall' || b === 'hedge' || b === 'retaining_wall' || b === 'guard_rail' || b === 'gate') return b;
  return b === 'city_wall' ? 'wall' : undefined;
}

/** Douglas-Peucker: drops points that lie within `eps` of the line between their neighbours. */
function thinLine(pts: Vec[], eps: number): Vec[] {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  let far = 0;
  let farD = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((b[0] - a[0]) * (a[1] - pts[i][1]) - (a[0] - pts[i][0]) * (b[1] - a[1])) / len;
    if (d > farD) (far = i), (farD = d);
  }
  if (farD <= eps) return [a, b];
  return [...thinLine(pts.slice(0, far + 1), eps).slice(0, -1), ...thinLine(pts.slice(far), eps)];
}

/** Furniture kinds that carry a name for the HUD sign. */
const LABELLED = new Set(['busstop', 'statue', 'sculpture', 'stele', 'monument', 'fountain']);

/** A bus stop node that is not on open ground looks this far (px) for the kerb to put its sign on. */
const BUS_STOP_SNAP_PX = 56;
/** Other furniture off open ground looks this far (px) for the nearest open pixel before it is dropped. */
const FURNITURE_SNAP_PX = 10;
/** A bus stop sign stands this far (px) beyond the carriageway's edge. */
const BUS_STOP_KERB_MARGIN_PX = 3;

/** An entrance node belongs to a facade tile if it lies within this many tiles of the tile's south edge. */
const ENTRANCE_REACH_TILES = 0.9;
/** Share of street-level tiles of a house with no mapped entrance that get a door anyway. */
const DOOR_SHARE = 0.22;

/** A plate is put on a facade within this many tiles of the street it names. */
const PLATE_REACH_TILES = 20;

/** Text for a plate: the first number of `addr:housenumber` ("12;14" -> "12"), at most 3 characters of the pixel font's digits, letters and hyphen. */
function plateText(value: string | undefined): string | undefined {
  const first = value?.split(/[;,/ ]/)[0].toUpperCase().replace(/[^A-Z0-9-]/g, '');
  return first && /\d/.test(first) && first.length <= 3 ? first : undefined;
}

/** One pixel per tile, coloured by what's drawn there — a quick sanity check of the whole map. */
function preview(m: ReturnType<typeof buildMap>): Img {
  const roofColour: Record<BuildingStyle, number> = {
    residential: PALETTE.roof,
    church: PALETTE.copper,
    civic: PALETTE.slate,
    industrial: PALETTE.tin,
    commercial: PALETTE.flat,
    strykjarnet: PALETTE.plaster,
    strykbradan: PALETTE.plaster,
    stadsbibliotek: PALETTE.brutalist,
  };
  const storefront: Partial<Record<Facade, number>> = {
    restaurant: PALETTE.awningRed,
    cafe: PALETTE.awningGreen,
    bar: PALETTE.woodDark,
    shop: PALETTE.awningBlue,
  };
  const colourOf = (id: number): number => {
    const bt = buildingTile(id);
    if (bt) {
      if (isRoofPart(bt.part)) return bt.tint ? ROOF_TINT_COLOURS[ROOF_TINTS[bt.tint] as 'black'].base : roofColour[BUILDING_STYLES[bt.index]];
      if (bt.tint) return WALL_TINT_COLOURS[WALL_TINTS[bt.tint]].base;
      if (bt.part === 'upper' || bt.part === 'mid') return roofColour[BUILDING_STYLES[bt.index]];
      const f = FACADES[bt.index];
      return storefront[f] ?? roofColour[f as BuildingStyle] ?? PALETTE.wall;
    }
    const s = surfaceOfTileId(id);
    if (id >= T.PLATFORM && id < T.PLATFORM + 16) return PALETTE.gold;
    if (isBikeLaneId(id)) return PALETTE.bikeLane;
    return s === 'asphalt' ? PALETTE.asphalt : s === 'cobble' ? PALETTE.cobble : s === 'grass' ? PALETTE.grass : s === 'water' ? PALETTE.water : PALETTE.paving;
  };
  const img = new Img(m.cols, m.rows);
  for (let i = 0; i < m.cols * m.rows; i++) {
    const d = m.decorIds[i];
    const shop = shopOfTileId(d);
    const colour =
      d === T.STEEPLE || d === T.GULL_OLLE ? PALETTE.gold : d === T.CAFE_TABLES ? PALETTE.awningRed : shop ? PALETTE[SHOPS[shop.slot].board] : d >= 0 ? PALETTE.tree : colourOf(m.groundIds[i]);
    img.set(i % m.cols, Math.floor(i / m.cols), colour);
  }
  for (const l of m.lamps) img.set(Math.floor(l.x / TILE_SIZE), Math.floor(l.y / TILE_SIZE), PALETTE.lamp);
  for (const t of m.tram.tracks)
    for (let i = 1; i < t.points.length; i++) {
      const a = t.points[i - 1];
      const b = t.points[i];
      const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4);
      for (let k = 0; k <= steps; k++)
        img.set(Math.floor((a.x + ((b.x - a.x) * k) / steps) / TILE_SIZE), Math.floor((a.y + ((b.y - a.y) * k) / steps) / TILE_SIZE), PALETTE.ink);
    }
  return img;
}

async function main() {
  const cache = await loadData(process.argv.includes('--refresh'));
  cache.extras = await loadExtras(cache, process.argv.includes('--refresh') || process.argv.includes('--refresh-extras'));
  const m = buildMap(cache);
  mkdirSync(dirname(MAP_FILE), { recursive: true });
  const tiled = toTiled(m, cache);
  // Map-editor corrections, re-applied on every rebuild (see src/editor/edits.ts). This also snaps every
  // zebra crossing to its road's edges, so it runs even without an edit log.
  const edits = readEdits();
  const report = applyEdits(tiled, edits);
  console.log(`Edits: ${report.applied.length} applied, ${report.orphaned.length} orphaned (target no longer generated)`);
  console.log(`Zebra crossings snapped to the road edge: ${report.zebrasSnapped}`);
  for (const e of report.orphaned) console.log(`  orphaned ${e.op} ${e.layer} ${e.target ?? ''} (${e.reason}) ${e.id}`);
  writeFileSync(MAP_FILE, JSON.stringify(tiled));
  writeFileSync(PREVIEW_FILE, preview(m).toPNG());
  console.log(`Spawn at (${m.spawn.x}, ${m.spawn.y}) heading ${m.spawn.heading}°`);
  console.log(`Wrote ${MAP_FILE}\nWrote ${PREVIEW_FILE} (1 px per tile)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
