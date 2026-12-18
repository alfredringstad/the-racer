// Tile index contract shared by the map generator (scripts/) and the game (src/).
// Indices are 0-based tileset ids; Tiled GIDs are id + 1 (firstgid = 1).
//
// Tileset layout (16 columns, 16x16 px tiles):
//   row 0 : ground + decor (see T below; big trees are 2×2: TL TR / BL BR)
//   row 1 : asphalt road autotiles, id = ROAD_ASPHALT + mask
//   row 2 : cobblestone road autotiles, id = ROAD_COBBLE + mask
//   row 3 : diagonal road edges, id = ROAD_*_DIAG + DIAG_INDEX[mask] (asphalt 48–51, cobble 52–55)
//   row 4 : roofs (64 + style) and upper facades (72 + style)
//   row 5 : lower facades / storefronts (80 + facade)
//   row 6 : tram/bus platforms, id = PLATFORM + mask (yellow tactile edge where the mask bit is unset)
//   row 8 : asphalt road corners cut at 45° against water (railing baked in), id = ROAD_ASPHALT_WATER_DIAG + DIAG_INDEX[mask]
//   row 7 : bridge railings (decor), id = BRIDGE_RAIL + mask (rail along each side whose bit is set: the side facing water)
//   row 14 : bike lane autotiles (asphalt, tinted), id = BIKE_LANE + mask (bit set = road or bike lane continues that way; the other sides get a curb)
//   row 15 : bike lane corners cut at 45°, id = BIKE_LANE_DIAG + DIAG_INDEX[mask] (paving on the cut side, 240–243) or BIKE_LANE_DIAG + 4 + ... (grass, 244–247)
//   rows 19–58 : tinted walls and roofs, see TINT_START / buildingTile
//   rows 10–13 : shop fronts (decor overlays on roof edges), id = SHOP + slot * SHOP_SPAN_MAX + part (part 0 = northmost tile)
// Road mask is a 4-bit neighbour mask: N=1, E=2, S=4, W=8 (bit set = road continues that way).

export const TILE_SIZE = 16;
export const TILESET_COLUMNS = 16;
export const TILESET_ROWS = 59;

export const N = 1;
export const E = 2;
export const S = 4;
export const W = 8;

export const T = {
  GRASS: 0,
  GRASS_FLOWERS: 1,
  PAVING: 2,
  WATER: 3,
  WATER_SHORE: 4, // water with land to the north
  TREE_SMALL: 5, // decor
  CAFE_TABLES: 6, // decor, not solid
  STEEPLE: 7, // decor on church roofs
  TREE_TL: 8, // decor, 2×2 tree
  TREE_TR: 9,
  TREE_BL: 10,
  TREE_BR: 11,
  TREE_TINY: 132, // decor, one-tile bush (woods)
  TREE_MID: 133, // decor, one-tile tree that fills its tile (woods)
  TREE_HUGE: 134, // decor, 3×3 crown in 134–142, row by row (woods)
  STOP_SIGN: 12, // decor, tram stop sign; not solid
  STATUE: 13, // decor, bronze statue on a plinth (Moa Martinsson); solid
  GULL_OLLE: 14, // decor on the Rådhuset roof, the golden statue Gull-Olle
  GRAVEL: 15, // texture of unpaved paths and roads (drawn by VectorOverlay, never placed as a map tile)
  ROAD_ASPHALT: 16,
  ROAD_COBBLE: 32,
  ROAD_ASPHALT_DIAG: 48,
  ROAD_COBBLE_DIAG: 52,
  ROOF: 64,
  WALL_UPPER: 72,
  WALL_LOWER: 80,
  PLATFORM: 96,
  BRIDGE_RAIL: 112, // decor, 16 masks (mask 0 unused); not solid, the water beside it already is
  ROAD_ASPHALT_WATER_DIAG: 128, // 4 tiles: like ROAD_ASPHALT_DIAG but water (with a rail) on the cut side
  ROOF_DETAIL: 256, // 3 kinds (ridge, chimney, skylight) × one tile per building style, see roofDetailId; used on large roofs
  BIKE_LANE: 224, // 16 masks, like ROAD_ASPHALT but flush with it: bike lanes beside roads, between road and sidewalk
  BIKE_LANE_DIAG: 240, // 8 tiles: 4 outer-corner cuts with paving on the open side, then the same 4 with grass
  LINDEN: 56, // decor: lime trees along Promenaderna, LINDEN_VARIANTS big 2×2 crowns (TL TR BL BR) in 56–63 and 153–156, then LINDEN_SMALL
  LINDEN_SMALL: 157, // decor, one-tile lime tree
  LIBRARY: 280, // LIB_COUNT tiles for Stadsbiblioteket, see LIB
  SHOP: 160, // decor: named shop fronts along Drottninggatan, SHOP_SLOTS × SHOP_SPAN_MAX tiles (see shops.ts); not solid
} as const;

/** Stadsbiblioteket is drawn from its own parts (3 storeys + roof) instead of the generic style tiles: offsets from T.LIBRARY. */
export const LIB = {
  GROUND_GLASS: 0, ENTRY_L: 1, GROUND_PIER: 2,
  MID_GLASS: 3, MID_SOLID: 4,
  TOP_GLASS: 5, TOP_SLIT: 6, TOP_SOLID: 7,
  TERRACE: 8, ROOF_RIB: 9, CREASE_BACK: 10, CREASE_FWD: 11, ENTRY_R: 12, ENTRY_M: 13,
} as const;
export const LIB_COUNT = 14;
export const libId = (k: keyof typeof LIB) => T.LIBRARY + LIB[k];
/** Library tiles with lit glass: they glow at night. */
export const LIB_GLASS = [LIB.GROUND_GLASS, LIB.ENTRY_L, LIB.ENTRY_R, LIB.ENTRY_M, LIB.MID_GLASS, LIB.TOP_GLASS].map((i) => T.LIBRARY + i);

/** Big linden crowns: first tile id of each variant (4 tiles: TL TR BL BR). */
export const LINDEN_BIG = [56, 60, 153] as const;
export const LINDEN_VARIANTS = LINDEN_BIG.length;
/** `part` 0–3 = TL TR BL BR. */
export const lindenId = (variant: number, part: number) => LINDEN_BIG[variant % LINDEN_VARIANTS] + part;
const isLindenId = (id: number) => LINDEN_BIG.some((b) => id >= b && id < b + 4) || id === T.LINDEN_SMALL;

/** Named shop fronts: each owns SHOP_SPAN_MAX consecutive tiles from T.SHOP (a front spans 3 or 4 of them, north to south). */
/** Texture key of the tileset loaded as a spritesheet (frame = tile id), for decor drawn as sprites (BootScene, TrackMap). */
export const TILE_SHEET = 'tile-sheet';
export const SHOP_SPAN_MAX = 4;
export const SHOP_SLOTS = 16;

/** Outer-corner road masks get a diagonal curb instead of a square corner. */
export const DIAG_INDEX: Partial<Record<number, number>> = { [N | E]: 0, [E | S]: 1, [S | W]: 2, [W | N]: 3 };
export const DIAG_MASKS = [N | E, E | S, S | W, W | N] as const;
/** For each diagonal road mask, the offset (dc, dr) of the outer corner; the two open sides are the neighbours at (dc, 0) and (0, dr). */
const DIAG_OUTER: Record<number, [number, number]> = { [N | E]: [-1, 1], [E | S]: [-1, -1], [S | W]: [1, -1], [W | N]: [1, 1] };

/**
 * Tile id for an asphalt road tile whose neighbour mask is a diagonal corner: the cut tile with water on the open side
 * when the two open sides and the corner between them are all water, else the cut tile with paving.
 * Returns undefined for masks that aren't corners (and for cobble, which has no water variant).
 */
export function diagRoadId(mask: number, asphalt: boolean, isWater: (dc: number, dr: number) => boolean): number | undefined {
  const idx = DIAG_INDEX[mask];
  if (idx === undefined) return undefined;
  const [dc, dr] = DIAG_OUTER[mask];
  if (asphalt && isWater(dc, 0) && isWater(0, dr) && isWater(dc, dr)) return T.ROAD_ASPHALT_WATER_DIAG + idx;
  return (asphalt ? T.ROAD_ASPHALT_DIAG : T.ROAD_COBBLE_DIAG) + idx;
}

/** Whole-building styles: pick the roof and upper facade. strykjarnet/strykbradan are the yellow landmark buildings in Industrilandskapet, stadsbibliotek the brutalist concrete library. */
export const BUILDING_STYLES = ['residential', 'church', 'civic', 'industrial', 'commercial', 'strykjarnet', 'strykbradan', 'stadsbibliotek'] as const;
export type BuildingStyle = (typeof BUILDING_STYLES)[number];

/** Ground-floor facades: one per building style plus storefronts placed from POIs. */
export const FACADES = [...BUILDING_STYLES, 'restaurant', 'cafe', 'bar', 'shop', 'plain'] as const;
export type Facade = (typeof FACADES)[number];
/** The facades that are shopfronts (they glow at night). `plain` is a house front without a door: doors come from mapped entrances. */
export const STOREFRONTS: readonly Facade[] = ['restaurant', 'cafe', 'bar', 'shop'];

/** Roof tiles with a ridge cap, a chimney or a skylight on them: breaks up the big flat roofs of block-sized buildings. */
export const ROOF_DETAILS = ['ridge', 'chimney', 'skylight'] as const;
export type RoofDetail = (typeof ROOF_DETAILS)[number];

/**
 * Tints: a building's wall colour and roof colour are picked per building (OSM `building:colour`/`roof:colour` and the material
 * tags, else a hash). Tint 0 is the style's own art (the tiles above); tint k > 0 lives in a bank of tiles after the library
 * (ids from `TINT_START`): first the wall banks (`WALL_BANK` tiles each: 8 upper facades, then the 12 lower facades), then the
 * roof banks (`ROOF_BANK` tiles each: 8 roofs, then the 3 details × 8 styles). Colours are in palette.ts.
 */
export const WALL_TINTS = ['cream', 'yellow', 'ochre', 'white', 'salmon', 'falu', 'brick', 'grey', 'sage'] as const;
export type WallTintName = (typeof WALL_TINTS)[number];
export const ROOF_TINTS = ['default', 'black', 'grey', 'brown', 'copper', 'tile'] as const;
export type RoofTintName = (typeof ROOF_TINTS)[number];

/** Most facade rows (storeys drawn in the 3/4 view, ground floor to eave) a building gets. */
export const MAX_FACADE_ROWS = 5;

const STYLE_COUNT = BUILDING_STYLES.length;
const WALL_BANK = STYLE_COUNT * 2 + FACADES.length;
const ROOF_BANK = STYLE_COUNT * (1 + ROOF_DETAILS.length);
const TINT_START = 304;
const ROOF_TINT_START = TINT_START + (WALL_TINTS.length - 1) * WALL_BANK;
const TINT_END = ROOF_TINT_START + (ROOF_TINTS.length - 1) * ROOF_BANK;
/** The untinted middle storeys (one tile per style) come last. */
const MID_START = TINT_END;

/**
 * Roof pieces of pitched roofs, one tile per style, then per roof tint (tint 0 included): the lit slope (north/west side), the shaded
 * slope (south/east), a ridge running east-west or north-south (lit half, cap, shaded half), and a shaded slope with a dormer window.
 */
export const ROOF_SLOPES = ['light', 'dark', 'ridgeH', 'ridgeV', 'dormer'] as const;
export type RoofSlope = (typeof ROOF_SLOPES)[number];
const SLOPE_START = MID_START + STYLE_COUNT;
const SLOPE_END = SLOPE_START + ROOF_TINTS.length * ROOF_SLOPES.length * STYLE_COUNT;
export const BUILDING_TILES_END = SLOPE_END;
export const slopeId = (v: RoofSlope, s: BuildingStyle, tint = 0) =>
  SLOPE_START + (tint * ROOF_SLOPES.length + ROOF_SLOPES.indexOf(v)) * STYLE_COUNT + BUILDING_STYLES.indexOf(s);

export const roofId = (s: BuildingStyle, tint = 0) =>
  tint ? ROOF_TINT_START + (tint - 1) * ROOF_BANK + BUILDING_STYLES.indexOf(s) : T.ROOF + BUILDING_STYLES.indexOf(s);
export const roofDetailId = (d: RoofDetail, s: BuildingStyle, tint = 0) => {
  const i = ROOF_DETAILS.indexOf(d) * STYLE_COUNT + BUILDING_STYLES.indexOf(s);
  return tint ? ROOF_TINT_START + (tint - 1) * ROOF_BANK + STYLE_COUNT + i : T.ROOF_DETAIL + i;
};
export const upperWallId = (s: BuildingStyle, tint = 0) =>
  tint ? TINT_START + (tint - 1) * WALL_BANK + BUILDING_STYLES.indexOf(s) : T.WALL_UPPER + BUILDING_STYLES.indexOf(s);
/** A storey between the street-level facade and the top one (eave): windows only, repeated for tall buildings. */
export const midWallId = (s: BuildingStyle, tint = 0) =>
  tint ? TINT_START + (tint - 1) * WALL_BANK + STYLE_COUNT + BUILDING_STYLES.indexOf(s) : MID_START + BUILDING_STYLES.indexOf(s);
export const lowerWallId = (f: Facade, tint = 0) =>
  tint ? TINT_START + (tint - 1) * WALL_BANK + STYLE_COUNT * 2 + FACADES.indexOf(f) : T.WALL_LOWER + FACADES.indexOf(f);

/** What a building tile is, whichever bank it is in. `index` is a BUILDING_STYLES index, or a FACADES index for `lower`; `detail` indexes ROOF_DETAILS. */
export interface BuildingTile {
  part: 'roof' | 'detail' | 'slope' | 'upper' | 'mid' | 'lower';
  index: number;
  detail?: number;
  /** Wall tint of a wall tile, roof tint of a roof tile (0 = the style's own colours). */
  tint: number;
}

/** Whether a building tile belongs to the roof (its tint is a roof tint) rather than a wall. */
export const isRoofPart = (part: BuildingTile['part']) => part === 'roof' || part === 'detail' || part === 'slope';

export function buildingTile(id: number): BuildingTile | undefined {
  if (inRange(id, T.ROOF, STYLE_COUNT)) return { part: 'roof', index: id - T.ROOF, tint: 0 };
  if (inRange(id, T.ROOF_DETAIL, ROOF_DETAILS.length * STYLE_COUNT)) {
    const i = id - T.ROOF_DETAIL;
    return { part: 'detail', index: i % STYLE_COUNT, detail: Math.floor(i / STYLE_COUNT), tint: 0 };
  }
  if (inRange(id, T.WALL_UPPER, STYLE_COUNT)) return { part: 'upper', index: id - T.WALL_UPPER, tint: 0 };
  if (inRange(id, T.WALL_LOWER, FACADES.length)) return { part: 'lower', index: id - T.WALL_LOWER, tint: 0 };
  if (id >= TINT_START && id < ROOF_TINT_START) {
    const o = id - TINT_START;
    const tint = Math.floor(o / WALL_BANK) + 1;
    const i = o % WALL_BANK;
    if (i < STYLE_COUNT) return { part: 'upper', index: i, tint };
    return i < STYLE_COUNT * 2 ? { part: 'mid', index: i - STYLE_COUNT, tint } : { part: 'lower', index: i - STYLE_COUNT * 2, tint };
  }
  if (inRange(id, MID_START, STYLE_COUNT)) return { part: 'mid', index: id - MID_START, tint: 0 };
  if (id >= SLOPE_START && id < SLOPE_END) {
    const o = id - SLOPE_START;
    const per = ROOF_SLOPES.length * STYLE_COUNT;
    return { part: 'slope', index: o % STYLE_COUNT, detail: Math.floor((o % per) / STYLE_COUNT), tint: Math.floor(o / per) };
  }
  if (id >= ROOF_TINT_START && id < TINT_END) {
    const o = id - ROOF_TINT_START;
    const tint = Math.floor(o / ROOF_BANK) + 1;
    const i = o % ROOF_BANK;
    return i < STYLE_COUNT ? { part: 'roof', index: i, tint } : { part: 'detail', index: (i - STYLE_COUNT) % STYLE_COUNT, detail: Math.floor((i - STYLE_COUNT) / STYLE_COUNT), tint };
  }
  return undefined;
}

/**
 * The same building tile in other colours: `wall` re-tints wall tiles, `roof` roof tiles (either may be undefined to leave that part alone).
 * Anything that isn't a building tile comes back unchanged. Used by the map editor's colour overrides.
 */
export function retintBuildingTile(id: number, wall?: number, roof?: number): number {
  const bt = buildingTile(id);
  if (!bt) return id;
  const tint = isRoofPart(bt.part) ? roof : wall;
  if (tint === undefined || tint === bt.tint) return id;
  const style = BUILDING_STYLES[bt.index];
  switch (bt.part) {
    case 'roof': return roofId(style, tint);
    case 'detail': return roofDetailId(ROOF_DETAILS[bt.detail!], style, tint);
    case 'slope': return slopeId(ROOF_SLOPES[bt.detail!], style, tint);
    case 'upper': return upperWallId(style, tint);
    case 'mid': return midWallId(style, tint);
    case 'lower': return lowerWallId(FACADES[bt.index], tint);
  }
}

export type Surface = 'grass' | 'paving' | 'asphalt' | 'cobble' | 'gravel' | 'water' | 'building' | 'tree';

const inRange = (id: number, start: number, count: number) => id >= start && id < start + count;

/** Bike lane tiles are asphalt for physics, but drawn tinted so they read as a separate lane. */
export const isBikeLaneId = (id: number) => inRange(id, T.BIKE_LANE, 16) || inRange(id, T.BIKE_LANE_DIAG, 8);

/**
 * Tile id for a bike lane tile with the given neighbour mask. Outer corners get the 45° cut tile (so a diagonal lane has a
 * smooth edge) when both open sides are paving or both grass-or-paving; `open(dc, dr)` says what lies at an offset
 * ('paving', 'grass', or undefined for anything else, which keeps the square corner).
 */
export function bikeLaneId(mask: number, open: (dc: number, dr: number) => 'paving' | 'grass' | undefined): number {
  const idx = DIAG_INDEX[mask];
  if (idx !== undefined) {
    const [dc, dr] = DIAG_OUTER[mask];
    const a = open(dc, 0);
    const b = open(0, dr);
    if (a && b) return T.BIKE_LANE_DIAG + (a === 'grass' && b === 'grass' ? 4 : 0) + idx;
  }
  return T.BIKE_LANE + mask;
}

export function surfaceOfTileId(id: number): Surface | undefined {
  if (inRange(id, T.ROAD_ASPHALT, 16) || inRange(id, T.ROAD_ASPHALT_DIAG, 4) || inRange(id, T.ROAD_ASPHALT_WATER_DIAG, 4)) return 'asphalt';
  if (inRange(id, T.ROAD_COBBLE, 16) || inRange(id, T.ROAD_COBBLE_DIAG, 4)) return 'cobble';
  if (isBikeLaneId(id)) return 'asphalt';
  if (buildingTile(id)) return 'building';
  if (inRange(id, T.LIBRARY, LIB_COUNT)) return 'building';
  if (inRange(id, T.PLATFORM, 16)) return 'paving';
  if (isLindenId(id)) return 'tree';
  switch (id) {
    case T.GRASS:
    case T.GRASS_FLOWERS:
      return 'grass';
    case T.PAVING:
      return 'paving';
    case T.WATER:
    case T.WATER_SHORE:
      return 'water';
    case T.STEEPLE:
    case T.STATUE:
    case T.GULL_OLLE:
      return 'building';
    case T.TREE_SMALL:
    case T.TREE_TL:
    case T.TREE_TR:
    case T.TREE_BL:
    case T.TREE_BR:
    case T.TREE_TINY:
    case T.TREE_MID:
      return 'tree';
  }
  if (inRange(id, T.TREE_HUGE, 9)) return 'tree';
  return undefined; // e.g. CAFE_TABLES: decor that doesn't change the ground
}

/**
 * For a decor tile drawn as a standing prop: how many tile rows of the same object lie south of it (0 for the bottom row and one-tile
 * things), so every tile of a tree sorts by the tree's foot (src/world/depth.ts). Shop strips and steeples sit inside a roof that
 * nothing enters, so their own row is enough.
 */
export function decorRowsBelow(id: number): number {
  if (id === T.TREE_TL || id === T.TREE_TR) return 1;
  if (LINDEN_BIG.some((b) => id === b || id === b + 1)) return 1;
  if (inRange(id, T.TREE_HUGE, 9)) return 2 - Math.floor((id - T.TREE_HUGE) / 3);
  return 0;
}

/**
 * A tree's trunk, the only solid part of a tree (cars and people pass under the crown): the part of it in this tile, as [x, y, w, h]
 * in tile px, or undefined. gen-placeholders draws exactly these pixels in trunk brown and TrackMap makes exactly them solid, so
 * what you see is what you hit. 2×2 crowns stand on a trunk under their middle (split over the two bottom tiles), 3×3 ones on
 * the bottom middle tile.
 */
export function treeTrunk(id: number): [number, number, number, number] | undefined {
  if (id === T.TREE_SMALL || id === T.LINDEN_SMALL || id === T.TREE_TINY || id === T.TREE_MID) return [7, 13, 2, 2];
  if (id === T.TREE_BL || LINDEN_BIG.some((b) => id === b + 2)) return [15, 10, 1, 4];
  if (id === T.TREE_BR || LINDEN_BIG.some((b) => id === b + 3)) return [0, 10, 1, 4];
  if (id === T.TREE_HUGE + 7) return [7, 12, 2, 4];
  return undefined;
}

/** Human-readable tile name, written into the Tiled tileset to make hand-editing easier. */
export function tileName(id: number): string | undefined {
  const named = Object.entries(T).find(([, v]) => v === id)?.[0];
  if (inRange(id, T.ROAD_ASPHALT, 16)) return `road-asphalt-${id - T.ROAD_ASPHALT}`;
  if (inRange(id, T.ROAD_COBBLE, 16)) return `road-cobble-${id - T.ROAD_COBBLE}`;
  if (inRange(id, T.BIKE_LANE_DIAG, 8)) return `bike-lane-diag-${(id - T.BIKE_LANE_DIAG) % 4}${id - T.BIKE_LANE_DIAG >= 4 ? '-grass' : ''}`;
  if (isBikeLaneId(id)) return `bike-lane-${id - T.BIKE_LANE}`;
  if (inRange(id, T.ROAD_ASPHALT_DIAG, 4)) return `road-asphalt-diag-${DIAG_MASKS[id - T.ROAD_ASPHALT_DIAG]}`;
  if (inRange(id, T.ROAD_COBBLE_DIAG, 4)) return `road-cobble-diag-${DIAG_MASKS[id - T.ROAD_COBBLE_DIAG]}`;
  if (inRange(id, T.ROAD_ASPHALT_WATER_DIAG, 4)) return `road-asphalt-water-diag-${DIAG_MASKS[id - T.ROAD_ASPHALT_WATER_DIAG]}`;
  const bt = buildingTile(id);
  if (bt) {
    const name = bt.part === 'roof' ? `roof-${BUILDING_STYLES[bt.index]}` : bt.part === 'detail' ? `roof-${ROOF_DETAILS[bt.detail!]}-${BUILDING_STYLES[bt.index]}` : bt.part === 'slope' ? `roof-${ROOF_SLOPES[bt.detail!]}-${BUILDING_STYLES[bt.index]}` : bt.part === 'upper' ? `wall-upper-${BUILDING_STYLES[bt.index]}` : bt.part === 'mid' ? `wall-mid-${BUILDING_STYLES[bt.index]}` : `wall-lower-${FACADES[bt.index]}`;
    const tints = isRoofPart(bt.part) ? ROOF_TINTS : WALL_TINTS;
    return bt.tint ? `${name}-${tints[bt.tint]}` : name;
  }
  if (inRange(id, T.LIBRARY, LIB_COUNT)) return `library-${Object.keys(LIB)[id - T.LIBRARY].toLowerCase().replace(/_/g, '-')}`;
  if (inRange(id, T.PLATFORM, 16)) return `platform-${id - T.PLATFORM}`;
  if (inRange(id, T.SHOP, SHOP_SLOTS * SHOP_SPAN_MAX)) return `shop-${Math.floor((id - T.SHOP) / SHOP_SPAN_MAX)}-${(id - T.SHOP) % SHOP_SPAN_MAX}`;
  return named?.toLowerCase().replace(/_/g, '-');
}

export const TILE_COUNT = TILESET_COLUMNS * TILESET_ROWS;

/**
 * Whether the pixel (x, y) is road as drawn: diagonal-cut curb tiles are road only on their road side.
 * `idAt` returns the 0-based ground tile id of a tile, or undefined outside the map.
 */
export function roadPixel(idAt: (c: number, r: number) => number | undefined, x: number, y: number): boolean {
  const c = Math.floor(x / TILE_SIZE);
  const r = Math.floor(y / TILE_SIZE);
  const id = idAt(c, r);
  if (id === undefined) return false;
  const water = inRange(id, T.ROAD_ASPHALT_WATER_DIAG, 4);
  const bikeDiag = inRange(id, T.BIKE_LANE_DIAG, 8);
  if (inRange(id, T.ROAD_ASPHALT_DIAG, 8) || water || bikeDiag) {
    const mask = DIAG_MASKS[(water ? id - T.ROAD_ASPHALT_WATER_DIAG : bikeDiag ? id - T.BIKE_LANE_DIAG : id - T.ROAD_ASPHALT_DIAG) % 4];
    const lx = x - c * TILE_SIZE;
    const ly = y - r * TILE_SIZE;
    return mask === (N | E) ? lx > ly : mask === (S | W) ? ly > lx : mask === (E | S) ? lx + ly > TILE_SIZE : lx + ly < TILE_SIZE;
  }
  return inRange(id, T.ROAD_ASPHALT, 16) || inRange(id, T.ROAD_COBBLE, 16) || isBikeLaneId(id);
}

/** Whether the pixel (x, y) of a water-diagonal tile (`id`) is on its water side; false for every other tile. */
export function waterDiagWater(id: number, x: number, y: number): boolean {
  if (!inRange(id, T.ROAD_ASPHALT_WATER_DIAG, 4)) return false;
  const mask = DIAG_MASKS[id - T.ROAD_ASPHALT_WATER_DIAG];
  const lx = x % TILE_SIZE;
  const ly = y % TILE_SIZE;
  return !(mask === (N | E) ? lx > ly : mask === (S | W) ? ly > lx : mask === (E | S) ? lx + ly > TILE_SIZE : lx + ly < TILE_SIZE);
}
