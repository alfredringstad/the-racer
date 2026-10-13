// Maps OSM tags to building styles and storefront facades. This is the place to
// tweak when a building or shop is drawn the wrong way.

import { ROOF_TINT_COLOURS, WALL_TINT_COLOURS } from '../../src/game/palette';
import { MAX_FACADE_ROWS, ROOF_TINTS, WALL_TINTS, type BuildingStyle, type Facade } from '../../src/game/tiles';

type Tags = Record<string, string> | undefined;

const CHURCH_BUILDINGS = new Set(['church', 'chapel', 'cathedral', 'basilica', 'religious', 'mosque', 'synagogue', 'temple']);
const CIVIC_BUILDINGS = new Set([
  'civic', 'public', 'government', 'townhall', 'school', 'university', 'college', 'library', 'museum', 'theatre',
  'hospital', 'train_station', 'transportation', 'fire_station', 'kindergarten', 'courthouse', 'concert_hall',
]);
const CIVIC_AMENITIES = new Set([
  'townhall', 'library', 'theatre', 'cinema', 'arts_centre', 'school', 'university', 'college', 'hospital', 'police',
  'fire_station', 'courthouse', 'concert_hall', 'conference_centre',
]);
const INDUSTRIAL_BUILDINGS = new Set(['industrial', 'warehouse', 'factory', 'manufacture', 'service', 'hangar', 'storage_tank', 'boathouse']);
const COMMERCIAL_BUILDINGS = new Set(['commercial', 'retail', 'office', 'supermarket', 'kiosk', 'hotel', 'mall', 'department_store', 'parking']);

/** Style for a whole building, from the building's own tags (and whether it contains a place of worship). */
export function buildingStyle(tags: Tags, containsPlaceOfWorship: boolean): BuildingStyle {
  // Landmarks in Industrilandskapet: yellow plaster, black roof.
  if (tags?.name === 'Strykjärnet') return 'strykjarnet';
  if (tags?.name === 'Strykbrädan') return 'strykbradan';
  if (tags?.name === 'Stadsbiblioteket') return 'stadsbibliotek';
  const b = tags?.building ?? 'yes';
  const amenity = tags?.amenity ?? '';
  if (CHURCH_BUILDINGS.has(b) || amenity === 'place_of_worship' || containsPlaceOfWorship) return 'church';
  if (CIVIC_BUILDINGS.has(b) || CIVIC_AMENITIES.has(amenity) || ['museum', 'gallery'].includes(tags?.tourism ?? '')) return 'civic';
  if (INDUSTRIAL_BUILDINGS.has(b)) return 'industrial';
  if (COMMERCIAL_BUILDINGS.has(b) || (tags?.shop && tags.shop !== 'vacant') || tags?.tourism === 'hotel') return 'commercial';
  return 'residential';
}

/** Storefront for a point of interest, or undefined if it doesn't get one. */
export function poiFacade(tags: Tags): Facade | undefined {
  const amenity = tags?.amenity ?? '';
  if (['restaurant', 'fast_food', 'food_court', 'ice_cream'].includes(amenity)) return 'restaurant';
  if (amenity === 'cafe') return 'cafe';
  if (['bar', 'pub', 'biergarten', 'nightclub'].includes(amenity)) return 'bar';
  if (tags?.shop && tags.shop !== 'vacant') return 'shop';
  return undefined;
}

/** Swedish sign text for what a place is (pixel font: uppercase, ÅÄÖ allowed). A sign is up to 3 tiles wide: 11 letters at most. */
const AMENITY_LABELS: Record<string, string> = {
  restaurant: 'RESTAURANG', fast_food: 'SNABBMAT', food_court: 'MATHALL', ice_cream: 'GLASS', cafe: 'CAFÉ',
  bar: 'BAR', pub: 'PUB', biergarten: 'BAR', nightclub: 'KLUBB',
};
const SHOP_LABELS: Record<string, string> = {
  hairdresser: 'FRISÖR', hairdresser_supply: 'FRISÖR', clothes: 'KLÄDER', shoes: 'SKOR', supermarket: 'MATBUTIK', convenience: 'LIVS', kiosk: 'KIOSK',
  confectionery: 'GODIS', beauty: 'SKÖNHET', cosmetics: 'KOSMETIKA', jewelry: 'SMYCKEN', bakery: 'BAGERI', pastry: 'KONDITORI', books: 'BOKHANDEL',
  mobile_phone: 'MOBIL', toys: 'LEKSAKER', sports: 'SPORT', outdoor: 'FRILUFT', electronics: 'ELEKTRONIK', charity: 'LOPPIS', optician: 'OPTIKER',
  tea: 'TE', florist: 'BLOMMOR', car_repair: 'BILVERKSTAD', music: 'MUSIK', deli: 'DELIKATESS', bicycle: 'CYKEL', massage: 'MASSAGE',
  funeral_directors: 'BEGRAVNING', photo: 'FOTO', tattoo: 'TATUERING', interior_decoration: 'INREDNING', gift: 'PRESENTER', variety_store: 'VARUHUS',
  department_store: 'VARUHUS', mall: 'GALLERIA', chemist: 'APOTEK', alcohol: 'BOLAG', greengrocer: 'GRÖNSAKER', butcher: 'SLAKT', seafood: 'FISK',
  furniture: 'MÖBLER', garden_centre: 'TRÄDGÅRD', hardware: 'JÄRNHANDEL', computer: 'DATOR', copyshop: 'KOPIERING', laundry: 'TVÄTT', dry_cleaning: 'TVÄTT',
  travel_agency: 'RESOR', pet: 'DJUR', art: 'KONST', antiques: 'ANTIK', second_hand: 'LOPPIS', stationery: 'PAPPER', video_games: 'SPEL', games: 'SPEL',
};
/** Shorter text for the labels that are too long for a narrow storefront (tried when the first one doesn't fit). */
const SHORT_LABELS: Record<string, string> = {
  RESTAURANG: 'MAT', SNABBMAT: 'MAT', MATHALL: 'MAT', MATBUTIK: 'LIVS', ELEKTRONIK: 'EL', BILVERKSTAD: 'BIL', KONDITORI: 'FIKA', BOKHANDEL: 'BÖCKER',
  KOSMETIKA: 'SKÖNHET', DELIKATESS: 'DELI', TATUERING: 'TATTOO', INREDNING: 'HEM', LEKSAKER: 'LEK', GRÖNSAKER: 'FRUKT', JÄRNHANDEL: 'JÄRN',
  TRÄDGÅRD: 'GRÖNT', BEGRAVNING: 'FRID', PRESENTER: 'GÅVOR', CAFÉ: 'FIKA', KLÄDER: 'MODE', SMYCKEN: 'GULD', FRISÖR: 'HÅR', MASSAGE: 'SPA',
};
/** How many letters fit on a sign `px` wide (3 px letters, 1 px between, 1 px border). */
export const signChars = (px: number) => Math.floor((px - 1) / 4);

/**
 * The text on the sign over a storefront `px` wide: what the place is, in Swedish, a shorter word when the first doesn't fit, or undefined when
 * nothing fits. Nothing is taken from `name`.
 */
export function poiLabel(tags: Tags, px: number): string | undefined {
  const amenity = tags?.amenity ?? '';
  const label = AMENITY_LABELS[amenity] ?? SHOP_LABELS[tags?.shop ?? ''] ?? 'BUTIK';
  const max = signChars(px);
  if (label.length <= max) return label;
  const short = SHORT_LABELS[label];
  return short && short.length <= max ? short : undefined;
}

/** POIs that get outdoor tables when there's no visible facade to hang an awning on. */
export const hasOutdoorSeating = (f: Facade | undefined) => f === 'restaurant' || f === 'cafe' || f === 'bar';

/** Overpass clauses for the POI nodes we care about. */
export const POI_QUERY = `
  node["amenity"~"^(restaurant|fast_food|food_court|ice_cream|cafe|bar|pub|biergarten|nightclub|place_of_worship)$"];
  node["shop"];`;

// ---------------------------------------------------------------------------
// Wall and roof colours
// ---------------------------------------------------------------------------

/** CSS colour names that show up in OSM `building:colour` / `roof:colour`. */
const CSS_COLOURS: Record<string, number> = {
  white: 0xffffff, ivory: 0xfffff0, snow: 0xfffafa, beige: 0xf5f5dc, linen: 0xfaf0e6, lightyellow: 0xffffe0, yellow: 0xffff00,
  gold: 0xffd700, khaki: 0xf0e68c, darkkhaki: 0xbdb76b, tan: 0xd2b48c, burlywood: 0xdeb887, wheat: 0xf5deb3, orange: 0xffa500,
  peachpuff: 0xffdab9, salmon: 0xfa8072, pink: 0xffc0cb, rosybrown: 0xbc8f8f, lightcoral: 0xf08080, firebrick: 0xb22222,
  red: 0xff0000, darkred: 0x8b0000, brown: 0xa52a2a, maroon: 0x800000, saddlebrown: 0x8b4513, sienna: 0xa0522d, chocolate: 0xd2691e,
  lightgrey: 0xd3d3d3, lightgray: 0xd3d3d3, silver: 0xc0c0c0, grey: 0x808080, gray: 0x808080, darkgrey: 0xa9a9a9, darkgray: 0xa9a9a9,
  dark_grey: 0x505050, dark_gray: 0x505050, dimgrey: 0x696969, dimgray: 0x696969, slategrey: 0x708090, slategray: 0x708090, black: 0x000000,
  green: 0x008000, darkgreen: 0x006400, lightgreen: 0x90ee90, olive: 0x808000, teal: 0x008080, blue: 0x0000ff, lightblue: 0xadd8e6,
};

function parseColour(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v)?.[1];
  if (hex) return parseInt(hex.length === 3 ? [...hex].map((ch) => ch + ch).join('') : hex, 16);
  return CSS_COLOURS[v];
}

const dist = (a: number, b: number) =>
  Math.hypot(((a >> 16) & 255) - ((b >> 16) & 255), ((a >> 8) & 255) - ((b >> 8) & 255), (a & 255) - (b & 255));

const nearest = <K extends string>(colour: number, candidates: [K, number][], maxDist = Infinity): K | undefined => {
  let best: { k: K; d: number } | undefined;
  for (const [k, c] of candidates) {
    const d = dist(colour, c);
    if (!best || d < best.d) best = { k, d };
  }
  return best && best.d <= maxDist ? best.k : undefined;
};

/** Pick by cumulative weight; `r` is in [0, 1). */
function weighted<T>(r: number, options: [T, number][]): T {
  let acc = 0;
  for (const [v, w] of options) if (r < (acc += w)) return v;
  return options[options.length - 1][0];
}

/** Styles whose walls take a tint; the landmarks keep their own colours. */
const TINTED_WALLS = new Set<BuildingStyle>(['residential', 'church', 'civic', 'industrial', 'commercial']);

/**
 * Wall tint (index into WALL_TINTS, 0 = the style's own colours) for a building. `building:colour` wins, then
 * `building:material`; without either, ordinary houses get a plaster colour by hash `r` (0–1), as a town of one
 * colour would look off.
 */
export function wallTintOf(tags: Tags, style: BuildingStyle, r: number): number {
  if (!TINTED_WALLS.has(style)) return 0;
  const walls = WALL_TINTS.map((k) => [k, WALL_TINT_COLOURS[k].base] as [(typeof WALL_TINTS)[number], number]);
  const colour = parseColour(tags?.['building:colour']);
  if (colour !== undefined) return WALL_TINTS.indexOf(nearest(colour, walls)!);
  switch (tags?.['building:material']) {
    case 'brick': return WALL_TINTS.indexOf('brick');
    case 'stone': case 'concrete': case 'cement_block': return WALL_TINTS.indexOf('grey');
    case 'wood': case 'timber_framing': return WALL_TINTS.indexOf('falu');
  }
  if (style !== 'residential') return 0;
  return WALL_TINTS.indexOf(
    weighted(r, [['cream', 0.3], ['yellow', 0.18], ['white', 0.12], ['ochre', 0.08], ['grey', 0.08], ['salmon', 0.07], ['falu', 0.07], ['brick', 0.05], ['sage', 0.05]]),
  );
}

/** Roof tint (index into ROOF_TINTS, 0 = the style's own roof) for a building: `roof:colour`, then `roof:material`, else a hash `r` for houses. */
export function roofTintOf(tags: Tags, style: BuildingStyle, r: number): number {
  if (!TINTED_WALLS.has(style)) return 0;
  const roofs = (['black', 'grey', 'brown', 'copper', 'tile'] as const).map((k) => [k, ROOF_TINT_COLOURS[k].base] as [(typeof ROOF_TINTS)[number], number]);
  const colour = parseColour(tags?.['roof:colour']);
  if (colour !== undefined) {
    const k = nearest(colour, roofs, 140); // white and the like: no matching roof tint
    if (k) return ROOF_TINTS.indexOf(k);
  }
  switch (tags?.['roof:material']) {
    case 'copper': return ROOF_TINTS.indexOf('copper');
    case 'roof_tiles': return ROOF_TINTS.indexOf('tile');
    case 'metal': case 'tar_paper': return ROOF_TINTS.indexOf('black');
    case 'concrete': case 'stone': return ROOF_TINTS.indexOf('grey');
  }
  if (style !== 'residential') return 0;
  return ROOF_TINTS.indexOf(weighted(r, [['default', 0.55], ['black', 0.2], ['grey', 0.12], ['brown', 0.08], ['tile', 0.05]]));
}

// ---------------------------------------------------------------------------
// Height
// ---------------------------------------------------------------------------

const METRES_PER_LEVEL = 3;

/**
 * Facade rows for a building: 2 (ground floor + top storey) up to `MAX_FACADE_ROWS`, from `building:levels` (else `height`).
 * Untagged apartment blocks get 3. `maxDepth` is the building's deepest column in tiles; a roof row or two is kept when it fits.
 */
export function facadeRows(tags: Tags, maxDepth: number): number {
  const levels = parseFloat(tags?.['building:levels'] ?? '');
  const height = parseFloat(tags?.height ?? '');
  const storeys = levels > 0 ? levels : height > 0 ? height / METRES_PER_LEVEL : undefined;
  const want = storeys === undefined ? (tags?.building === 'apartments' ? 3 : 2) : storeys <= 2 ? 2 : storeys <= 4 ? 3 : storeys <= 6 ? 4 : 5;
  return Math.min(want, MAX_FACADE_ROWS, Math.max(2, maxDepth - 1));
}

// ---------------------------------------------------------------------------
// Roof shape
// ---------------------------------------------------------------------------

export type RoofShape = 'flat' | 'gabled' | 'hipped' | 'skillion';

export interface RoofLook {
  /** Undefined = the style's plain roof texture. */
  shape?: RoofShape;
  /** Pitched roof with dormer windows on the shaded slope. */
  dormers: boolean;
}

const SHAPES: Record<string, RoofShape | undefined> = {
  flat: 'flat', gabled: 'gabled', gambrel: 'gabled', saltbox: 'gabled', hipped: 'hipped', pyramidal: 'hipped', 'half-hipped': 'hipped',
  hip: 'hipped', skillion: 'skillion', lean_to: 'skillion',
};

/** Share of untagged houses narrow enough for a pitched roof that get one (the rest keep the plain texture); gable, hip. */
const DEFAULT_GABLED = 0.6;
const DEFAULT_HIPPED = 0.1;
/** A footprint deeper than this (tiles) is a block, not a house with a pitched roof. */
const MAX_PITCHED_DEPTH = 7;
const DEFAULT_DORMERS = 0.25;

/**
 * Roof shape of a building: `roof:shape` (domes, onions and complex roofs keep the plain texture), else `roof:levels` (0 = flat,
 * 1+ = an attic under a pitched roof), else ordinary houses and churches get a pitched roof by hash `r` (0–1). `minDim` is the
 * footprint's smaller side in tiles.
 */
export function roofLookOf(tags: Tags, style: BuildingStyle, minDim: number, r: number): RoofLook {
  const levels = parseFloat(tags?.['roof:levels'] ?? '');
  const tagged = tags?.['roof:shape'];
  let shape: RoofShape | undefined;
  if (tagged) shape = SHAPES[tagged];
  else if (levels === 0) shape = 'flat';
  else if (levels > 0) shape = 'gabled';
  else if (style === 'church') shape = 'gabled';
  else if (style === 'residential' && minDim <= MAX_PITCHED_DEPTH) shape = r < DEFAULT_GABLED ? 'gabled' : r < DEFAULT_GABLED + DEFAULT_HIPPED ? 'hipped' : undefined;
  const pitched = shape === 'gabled' || shape === 'hipped';
  const dormers = pitched && (levels > 0 || (isNaN(levels) && !tagged && ((r * 977) % 1) < DEFAULT_DORMERS));
  return { shape, dormers };
}
