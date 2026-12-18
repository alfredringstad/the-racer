// Generates placeholder PNGs (tileset, car sprite, pixel font) into public/assets.
// Existing files are left alone so hand-made art isn't clobbered; pass --force to overwrite.
//
//   npm run gen-placeholders [-- --force]

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Img } from './lib/png';
import { FIRM_PAINT, PALETTE as P, ROOF_TINT_COLOURS, WALL_TINT_COLOURS } from '../src/game/palette';
import {
  BUILDING_STYLES,
  DIAG_INDEX,
  DIAG_MASKS,
  E,
  FACADES,
  LIB,
  LIB_COUNT,
  LINDEN_VARIANTS,
  lindenId,
  treeTrunk,
  N,
  S,
  T,
  TILE_SIZE,
  TILESET_COLUMNS,
  TILESET_ROWS,
  ROOF_DETAILS,
  ROOF_TINTS,
  ROOF_SLOPES,
  slopeId,
  type RoofSlope,
  WALL_TINTS,
  roofDetailId,
  type RoofDetail,
  W,
  lowerWallId,
  roofId,
  upperWallId,
  midWallId,
  type BuildingStyle,
  type Facade,
} from '../src/game/tiles';
import { FONT, GLYPHS, fontSafe } from '../src/game/font';
import { CAR_MODELS, type CarModel } from '../src/game/npc-cars';
import { SHOPS, shopTileId, type ShopDef, type ShopIcon } from '../src/game/shops';
import { drawCacti, drawKaktusBed } from './lib/cacti';
import { drawCyclists, drawDogs, drawKids, drawPeople, drawStoryPeople } from './lib/people';
import { SIGN_FOOT_ROW, SIGN_FRAME_COUNT, SIGN_H, SIGN_KINDS, SIGN_W, SPEED_LIMITS, signFrame } from '../src/game/signs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const force = process.argv.includes('--force');
const only = process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length); // overwrite just the outputs whose path contains this
const S16 = TILE_SIZE;

/** Cheap deterministic per-pixel hash so textures look "random" but are stable. */
const hash = (x: number, y: number, seed: number) => {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};

/** Drawing context for one tile: coordinates are tile-local and clipped to the tile. */
class TileCtx {
  constructor(
    private img: Img,
    readonly ox: number,
    readonly oy: number,
  ) {}
  px(x: number, y: number, c: number) {
    if (x >= 0 && y >= 0 && x < S16 && y < S16) this.img.set(this.ox + x, this.oy + y, c);
  }
  rect(x: number, y: number, w: number, h: number, c: number) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) this.px(xx, yy, c);
  }
  pattern(x: number, y: number, rows: string[], colors: Record<string, number>) {
    rows.forEach((row, yy) => [...row].forEach((ch, xx) => colors[ch] !== undefined && this.px(x + xx, y + yy, colors[ch])));
  }
  /** Mix a rectangle of this tile towards `colour` by `amount` (0–1). */
  blend(x: number, y: number, w: number, h: number, colour: number, amount: number) {
    const d = this.img.data;
    const mix = (a: number, b: number) => Math.round(a + (b - a) * amount);
    for (let yy = Math.max(0, y); yy < Math.min(S16, y + h); yy++)
      for (let xx = Math.max(0, x); xx < Math.min(S16, x + w); xx++) {
        const i = ((this.oy + yy) * this.img.width + this.ox + xx) * 4;
        if (!d[i + 3]) continue;
        d[i] = mix(d[i], (colour >> 16) & 255);
        d[i + 1] = mix(d[i + 1], (colour >> 8) & 255);
        d[i + 2] = mix(d[i + 2], colour & 255);
      }
  }
  /** Replace whole colours (0xRRGGBB) in this tile. */
  recolour(map: Map<number, number>) {
    for (let y = 0; y < S16; y++)
      for (let x = 0; x < S16; x++) {
        const i = ((this.oy + y) * this.img.width + this.ox + x) * 4;
        const d = this.img.data;
        const to = map.get((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
        if (to !== undefined && d[i + 3]) this.img.set(this.ox + x, this.oy + y, to);
      }
  }
  /** Run `draw`, then restore every pixel where `keep(x, y)` is false (cheap masking). */
  masked(keep: (x: number, y: number) => boolean, draw: () => void) {
    const idx = (x: number, y: number) => ((this.oy + y) * this.img.width + this.ox + x) * 4;
    const saved = new Map<number, Uint8Array>();
    for (let y = 0; y < S16; y++) for (let x = 0; x < S16; x++) if (!keep(x, y)) saved.set(idx(x, y), this.img.data.slice(idx(x, y), idx(x, y) + 4));
    draw();
    for (const [i, rgba] of saved) this.img.data.set(rgba, i);
  }
}

// ---------------------------------------------------------------------------
// Ground
// ---------------------------------------------------------------------------

function grass(t: TileCtx, seed: number) {
  t.rect(0, 0, S16, S16, P.grass);
  for (let y = 0; y < S16; y++)
    for (let x = 0; x < S16; x++) {
      const r = hash(x, y, seed);
      if (r < 0.06) t.px(x, y, P.grassDark);
      else if (r < 0.1) t.px(x, y, P.grassLight);
    }
  t.pattern(3, 4, ['#.#', '.#.'], { '#': P.grassDark });
  t.pattern(10, 11, ['#.#', '.#.'], { '#': P.grassDark });
}

function paving(t: TileCtx) {
  t.rect(0, 0, S16, S16, P.paving);
  for (let i = 0; i < S16; i++) {
    t.px(i, 7, P.pavingDark);
    t.px(i, 15, P.pavingDark);
    t.px(7, i % 8, P.pavingDark);
    t.px(15, 8 + (i % 8), P.pavingDark);
  }
}

function water(t: TileCtx) {
  t.rect(0, 0, S16, S16, P.water);
  t.pattern(2, 4, ['.##.', '#..#'], { '#': P.waterLight });
  t.pattern(9, 11, ['.##.', '#..#'], { '#': P.waterLight });
}

function roadBase(t: TileCtx, cobble: boolean, seed: number) {
  if (cobble) {
    t.rect(0, 0, S16, S16, P.cobble);
    for (let y = 0; y < S16; y += 4)
      for (let x = (y / 4) % 2 ? 2 : 0; x <= S16; x += 4) {
        if (x > 0) t.rect(x - 1, y, 1, 4, P.cobbleDark);
        t.px(x, y + 1, P.cobbleLight);
      }
    for (let y = 3; y < S16; y += 4) t.rect(0, y, S16, 1, P.cobbleDark);
  } else {
    t.rect(0, 0, S16, S16, P.asphalt);
    for (let y = 0; y < S16; y++) for (let x = 0; x < S16; x++) if (hash(x, y, seed) < 0.07) t.px(x, y, P.asphaltDark);
  }
}

/** Bike lane surface: asphalt with a warm tint. */
function bikeBase(t: TileCtx, seed: number) {
  t.rect(0, 0, S16, S16, P.bikeLane);
  for (let y = 0; y < S16; y++) for (let x = 0; x < S16; x++) if (hash(x, y, seed) < 0.07) t.px(x, y, P.bikeLaneDark);
}

function road(t: TileCtx, mask: number, cobble: boolean, bike = false) {
  if (bike) bikeBase(t, 90 + mask);
  else roadBase(t, cobble, 7 + mask);
  // Curbs on every side without a road neighbour: 2px curb + 1px gutter shadow.
  for (const side of [N, E, S, W]) {
    if (mask & side) continue;
    for (let i = 0; i < S16; i++) {
      const pts: Array<[number, number, number]> =
        side === N ? [[i, 0, P.curb], [i, 1, P.curb], [i, 2, P.shadow]]
        : side === S ? [[i, 15, P.curb], [i, 14, P.curb], [i, 13, P.asphaltDark]]
        : side === W ? [[0, i, P.curb], [1, i, P.curb], [2, i, P.asphaltDark]]
        : [[15, i, P.curb], [14, i, P.curb], [13, i, P.asphaltDark]];
      for (const [x, y, c] of pts) t.px(x, y, c);
    }
  }
  for (const [sx, sy, a, b] of [[0, 0, N, W], [14, 0, N, E], [0, 14, S, W], [14, 14, S, E]] as const)
    if (!(mask & a) && !(mask & b)) t.rect(sx, sy, 2, 2, P.curb);
}

/**
 * Outer corner cut along the diagonal: road in the triangle towards the two road
 * neighbours, sidewalk in the other. Chained, these give smooth 45° road edges.
 */
function roadDiag(t: TileCtx, mask: number, cobble: boolean, bike: 'paving' | 'grass' | false = false) {
  // Distance from the diagonal in px, > 0 on the road side.
  const side = (x: number, y: number) => {
    const cx = x + 0.5;
    const cy = y + 0.5;
    const d =
      mask === (N | E) ? cx - cy // road in the top-right
      : mask === (S | W) ? cy - cx // bottom-left
      : mask === (E | S) ? cx + cy - S16 // bottom-right
      : S16 - cx - cy; // W|N: top-left
    return d / Math.SQRT2;
  };
  if (bike === 'grass') grass(t, 60 + mask);
  else paving(t);
  t.masked((x, y) => side(x, y) > 0, () => (bike ? bikeBase(t, 90 + mask) : roadBase(t, cobble, 40 + mask)));
  for (let y = 0; y < S16; y++)
    for (let x = 0; x < S16; x++) {
      const d = side(x, y);
      if (d > -0.4 && d <= 1.6) t.px(x, y, P.curb);
      else if (d > 1.6 && d <= 2.4) t.px(x, y, P.asphaltDark);
    }
}

/** Asphalt corner cut at 45° against water: like roadDiag, with an ironwork rail along the cut and water beyond it. */
function roadWaterDiag(t: TileCtx, mask: number) {
  const side = (x: number, y: number) => {
    const cx = x + 0.5;
    const cy = y + 0.5;
    const d =
      mask === (N | E) ? cx - cy
      : mask === (S | W) ? cy - cx
      : mask === (E | S) ? cx + cy - S16
      : S16 - cx - cy;
    return d / Math.SQRT2;
  };
  water(t);
  t.masked((x, y) => side(x, y) > 0, () => roadBase(t, false, 40 + mask));
  for (let y = 0; y < S16; y++)
    for (let x = 0; x < S16; x++) {
      const d = side(x, y);
      const post = x % 7 < 2; // posts every 7 px along the cut
      if (d > -0.9 && d <= -0.1) t.px(x, y, P.railDark);
      else if (d > -0.1 && d <= 0.9) t.px(x, y, P.ink);
      else if (d > 0.9 && d <= 1.8) t.px(x, y, post ? P.ink : P.shadow);
      else if (d > 1.8 && d <= 2.6) t.px(x, y, P.shadow);
    }
}

// ---------------------------------------------------------------------------
// Buildings
// ---------------------------------------------------------------------------

function roof(t: TileCtx, style: BuildingStyle) {
  switch (style) {
    case 'residential':
      t.rect(0, 0, S16, S16, P.roof);
      for (let y = 3; y < S16; y += 4) t.rect(0, y, S16, 1, P.roofDark);
      for (let y = 0; y < S16; y += 4) for (let x = (y / 4) % 2 ? 2 : 0; x < S16; x += 4) t.px(x, y, P.roofLight);
      break;
    case 'church': // standing-seam copper
      t.rect(0, 0, S16, S16, P.copper);
      for (let x = 1; x < S16; x += 4) t.rect(x, 0, 1, S16, P.copperLight);
      for (let x = 3; x < S16; x += 4) t.rect(x, 0, 1, S16, P.copperDark);
      break;
    case 'civic': // slate shingles
      t.rect(0, 0, S16, S16, P.slate);
      for (let y = 0; y < S16; y += 4) {
        t.rect(0, y + 3, S16, 1, P.slateDark);
        for (let x = (y / 4) % 2 ? 0 : 4; x < S16; x += 8) t.rect(x, y, 1, 3, P.slateDark);
        for (let x = (y / 4) % 2 ? 1 : 5; x < S16; x += 8) t.px(x, y, P.slateLight);
      }
      break;
    case 'industrial': // sawtooth roof
      for (let y = 0; y < S16; y++) t.rect(0, y, S16, 1, [P.tinLight, P.tin, P.tin, P.tin, P.tin, P.tinDark, P.tinDark, P.ink][y % 8]);
      break;
    case 'strykbradan': // long black standing-seam roof
      t.rect(0, 0, S16, S16, P.blackRoof);
      for (let x = 0; x < S16; x += 4) {
        t.rect(x, 0, 1, S16, P.blackRoofLight);
        t.rect(x + 1, 0, 1, S16, P.blackRoofDark);
      }
      break;
    case 'strykjarnet': // black roofing felt in horizontal courses
      t.rect(0, 0, S16, S16, P.blackRoof);
      for (let y = 0; y < S16; y += 4) {
        t.rect(0, y, S16, 1, P.blackRoofLight);
        t.rect(0, y + 3, S16, 1, P.blackRoofDark);
      }
      break;
    case 'stadsbibliotek': // board-marked concrete slabs between dark ribbed louvres
      t.rect(0, 0, S16, S16, P.brutalist);
      t.rect(0, 0, S16, 1, P.brutalistLight);
      t.rect(0, 1, S16, 1, P.brutalistDark);
      for (let y = 4; y < S16; y += 6) {
        t.rect(0, y, S16, 1, P.ribbedRoofDark);
        t.rect(0, y + 1, S16, 2, P.ribbedRoof);
        t.rect(0, y + 3, S16, 1, P.ribbedRoofLight);
        t.rect(0, y + 4, S16, 1, P.brutalistLight);
      }
      for (let x = 5; x < S16; x += 8) t.px(x, 2, P.brutalistDark); // form-tie holes
      break;
    case 'commercial': // flat gravel roof
      t.rect(0, 0, S16, S16, P.flat);
      for (let y = 0; y < S16; y++) for (let x = 0; x < S16; x++) if (hash(x, y, 91) < 0.12) t.px(x, y, P.flatDark);
      break;
  }
}

/** Roof with a detail on it (ridge cap across the tile, chimney, skylight) for large roofs. */
function roofDetail(t: TileCtx, style: BuildingStyle, detail: RoofDetail) {
  roof(t, style);
  if (detail === 'ridge') {
    const [cap, capDark] = {
      residential: [P.roofLight, P.roofDark], church: [P.copperLight, P.copperDark], civic: [P.slateLight, P.slateDark],
      industrial: [P.tinLight, P.tinDark], commercial: [P.paint, P.flatDark], strykjarnet: [P.blackRoofLight, P.blackRoofDark],
      strykbradan: [P.blackRoofLight, P.blackRoofDark], stadsbibliotek: [P.brutalistLight, P.brutalistDark],
    }[style];
    t.rect(0, 6, S16, 1, cap);
    t.rect(0, 7, S16, 2, cap);
    t.rect(0, 9, S16, 1, capDark);
    t.rect(0, 10, S16, 1, P.shadow);
  } else if (detail === 'chimney') {
    t.rect(7, 6, 5, 6, P.shadow); // shadow cast to the south-east
    t.rect(5, 3, 5, 6, P.brick);
    t.rect(5, 3, 5, 1, P.brickDark);
    t.rect(9, 3, 1, 6, P.brickDark);
    t.rect(6, 4, 3, 1, P.ink);
  } else {
    t.rect(3, 4, 10, 8, P.shadow);
    t.rect(2, 3, 10, 8, P.stone);
    t.rect(3, 4, 8, 6, P.waterLight);
    t.rect(3, 4, 8, 1, P.water);
    t.rect(6, 4, 1, 6, P.stone);
    t.rect(3, 7, 8, 1, P.stone);
  }
}

/** Stadsbiblioteket parts (see LIB in tiles.ts): flat fields and 1 px lines, so the big building stays calm. */
function libraryPart(t: TileCtx, part: number) {
  const B = P.brutalist, BL = P.brutalistLight, BD = P.brutalistDark;
  const glass = (x: number, y: number, w: number, h: number) => {
    t.rect(x, y, w, h, P.window);
    t.rect(x, y, w, 1, P.carGlass);
    t.rect(7, y, 1, h, BD); // mullion
  };
  const slab = () => { // floor slab edge along the bottom of a storey
    t.rect(0, 12, S16, 4, B);
    t.rect(0, 12, S16, 1, BL);
    t.rect(0, 15, S16, 1, BD);
  };
  const eave = () => t.rect(0, 0, S16, 2, BD);
  const ties = (y: number) => { for (const x of [4, 11]) t.px(x, y, BD); }; // form-tie holes
  t.rect(0, 0, S16, S16, B);
  switch (part) {
    case LIB.GROUND_GLASS: // one big pane, no mullions
      t.rect(0, 0, S16, 1, BD); // shadow under the slab above
      t.rect(0, 2, S16, 12, P.window);
      t.rect(0, 2, S16, 1, P.carGlass);
      t.rect(0, 14, S16, 2, BD); // plinth
      break;
    case LIB.GROUND_PIER: // concrete pier between the big panes
      t.rect(0, 0, S16, 1, BD);
      t.rect(3, 2, 13, 12, P.window);
      t.rect(3, 2, 13, 1, P.carGlass);
      t.rect(2, 2, 1, 12, BD);
      t.rect(0, 14, S16, 2, BD);
      break;
    case LIB.ENTRY_L:
    case LIB.ENTRY_M:
    case LIB.ENTRY_R: { // four-tile glass entrance under a deep canopy: door leaves split every tile, concrete jambs at the ends
      t.rect(0, 0, S16, 4, BD); // canopy
      t.rect(0, 0, S16, 1, BL);
      t.rect(0, 4, S16, 10, P.window);
      t.rect(0, 4, S16, 1, P.carGlass);
      t.rect(7, 4, 2, 10, BD); // leaf split
      if (part === LIB.ENTRY_L) t.rect(0, 4, 3, 10, B);
      if (part === LIB.ENTRY_R) t.rect(13, 4, 3, 10, B);
      t.rect(0, 14, S16, 2, P.paving); // threshold
      break;
    }
    case LIB.MID_GLASS:
      glass(2, 1, 12, 10);
      slab();
      break;
    case LIB.MID_SOLID:
      ties(4);
      ties(8);
      slab();
      break;
    case LIB.TOP_GLASS:
      eave();
      glass(2, 4, 12, 7);
      slab();
      break;
    case LIB.TOP_SLIT:
      eave();
      for (const x of [2, 9]) t.rect(x, 5, 5, 4, P.window);
      slab();
      break;
    case LIB.TOP_SOLID:
      eave();
      ties(6);
      ties(9);
      slab();
      break;
    case LIB.TERRACE:
      t.rect(0, 0, S16, 1, BL);
      t.rect(0, 0, 1, S16, BL);
      break;
    default: { // ROOF_RIB, CREASE_BACK, CREASE_FWD: louvres; a crease is a light 45° line with a shadow beside it
      for (let y = 0; y < S16; y++) t.rect(0, y, S16, 1, [P.ribbedRoofLight, P.ribbedRoof, P.ribbedRoof, P.ribbedRoofDark][y % 4]);
      for (let i = 0; i < S16; i++) {
        if (part === LIB.CREASE_BACK) { t.px(i, i, BL); t.px(i + 1, i, P.ribbedRoofDark); t.px(i + 2, i, P.ribbedRoofDark); }
        if (part === LIB.CREASE_FWD) { t.px(S16 - 1 - i, i, BL); t.px(S16 - i, i, P.ribbedRoofDark); t.px(S16 + 1 - i, i, P.ribbedRoofDark); }
      }
    }
  }
}

const SLOPE_LIGHT = 0.16; // mix towards white on the sunlit slope
const SLOPE_DARK = 0.22; // mix towards ink on the shaded slope

/** A pitched-roof piece drawn over the style's roof texture (already tinted): lit or shaded slope, ridge cap, or shaded slope with a dormer. */
function roofSlope(t: TileCtx, kind: RoofSlope) {
  const light = (x: number, y: number, w: number, h: number, a = SLOPE_LIGHT) => t.blend(x, y, w, h, 0xffffff, a);
  const dark = (x: number, y: number, w: number, h: number, a = SLOPE_DARK) => t.blend(x, y, w, h, P.ink, a);
  switch (kind) {
    case 'light':
      light(0, 0, S16, S16);
      break;
    case 'dark':
      dark(0, 0, S16, S16);
      break;
    case 'ridgeH': // lit half above, cap, shaded half below
      light(0, 0, S16, 6);
      light(0, 6, S16, 2, 0.42);
      dark(0, 8, S16, 1, 0.4);
      dark(0, 9, S16, 7);
      break;
    case 'ridgeV':
      light(0, 0, 6, S16);
      light(6, 0, 2, S16, 0.42);
      dark(8, 0, 1, S16, 0.4);
      dark(9, 0, 7, S16);
      break;
    case 'dormer':
      dark(0, 0, S16, S16);
      t.rect(5, 12, 8, 1, P.shadow); // shadow cast to the south-east
      t.rect(4, 7, 8, 5, P.wall); // front of the dormer
      t.rect(6, 8, 4, 3, P.window);
      t.px(6, 8, P.carGlass);
      t.rect(3, 5, 10, 2, P.stoneDark); // its little zinc roof
      t.rect(3, 5, 10, 1, P.stone);
      break;
  }
}

/** Unpaved ground: beige with darker and lighter pebbles, tileable. */
function gravel(t: TileCtx) {
  t.rect(0, 0, S16, S16, P.gravel);
  for (let y = 0; y < S16; y++)
    for (let x = 0; x < S16; x++) {
      const h = hash(x, y, 151);
      if (h < 0.12) t.px(x, y, P.gravelDark);
      else if (h > 0.9) t.px(x, y, P.gravelLight);
      else if (h > 0.84 && hash(x + 1, y, 151) > 0.84) t.px(x, y, P.gravelLight); // a pair of pebbles side by side
    }
}

/** The wall colours of a style or facade that a wall tint replaces: [base, dark], or undefined when the art has no such wall (glass, timber, landmarks). */
function wallColours(s: Facade): [number, number] | undefined {
  switch (s) {
    case 'residential': case 'plain': case 'restaurant': case 'cafe': case 'shop': return [P.wall, P.wallDark];
    case 'church': case 'civic': return [P.stone, P.stoneDark];
    case 'industrial': return [P.brick, P.brickDark];
    default: return undefined;
  }
}

/** The roof colours of a style that a roof tint replaces: [base, dark, light]. */
function roofColours(s: BuildingStyle): [number, number, number | undefined] | undefined {
  switch (s) {
    case 'residential': return [P.roof, P.roofDark, P.roofLight];
    case 'church': return [P.copper, P.copperDark, P.copperLight];
    case 'civic': return [P.slate, P.slateDark, P.slateLight];
    case 'industrial': return [P.tin, P.tinDark, P.tinLight];
    case 'commercial': return [P.flat, P.flatDark, undefined];
    default: return undefined;
  }
}

/** Swaps a tile's source colours (base, dark, light) for a tint's; colours the tint does not cover (windows, shadows, ink) stay. */
function recolour(t: TileCtx, from: [number, number] | [number, number, number | undefined] | undefined, base: number, dark: number, light?: number) {
  if (!from) return;
  const map = new Map<number, number>([[from[0], base], [from[1], dark]]);
  if (from[2] !== undefined && light !== undefined) map.set(from[2], light);
  t.recolour(map);
}

/** Upper facade: eave at the top, windows below. */
function wallUpper(t: TileCtx, style: BuildingStyle, mid = false) {
  const eave = {
    residential: P.roofDark, church: P.copperDark, civic: P.slateDark, industrial: P.tinDark, commercial: P.flatDark,
    strykjarnet: P.blackRoofDark, strykbradan: P.blackRoofDark, stadsbibliotek: P.brutalistDark,
  }[style];
  const body = {
    residential: P.wall, church: P.stone, civic: P.stone, industrial: P.brick, commercial: P.window,
    strykjarnet: P.plaster, strykbradan: P.plaster, stadsbibliotek: P.brutalist,
  }[style];
  t.rect(0, 0, S16, S16, body);
  if (style === 'industrial') {
    for (let y = 4; y < S16; y += 3) t.rect(0, y, S16, 1, P.brickDark);
    for (let y = 4; y < S16; y += 3) for (let x = (y % 2) * 2; x < S16; x += 4) t.px(x, y + 1, P.brickDark);
    t.rect(3, 7, 3, 5, P.window);
    t.rect(10, 7, 3, 5, P.window);
  } else if (style === 'strykbradan') {
    // tall, narrow white-framed windows in a tight row
    for (const wx of [1, 6, 11]) {
      t.rect(wx, 5, 4, 9, P.uiText);
      t.rect(wx + 1, 6, 2, 7, P.window);
      t.px(wx + 1, 6, P.carGlass);
      t.rect(wx, 14, 4, 1, P.plasterDark); // sill shadow
    }
  } else if (style === 'strykjarnet') {
    // two broad windows with a mullion cross
    for (const wx of [1, 9]) {
      t.rect(wx, 5, 6, 8, P.uiText);
      t.rect(wx + 1, 6, 4, 6, P.window);
      t.rect(wx + 2, 6, 1, 6, P.uiText);
      t.rect(wx + 1, 8, 4, 1, P.uiText);
      t.px(wx + 1, 6, P.carGlass);
    }
    t.rect(0, 14, S16, 1, P.plasterLight); // cornice band
  } else if (style === 'stadsbibliotek') {
    // first storey: concrete spandrel, deep-set ribbon window between piers, projecting slab edge below
    t.rect(0, 0, S16, S16, P.brutalist);
    t.rect(0, 4, S16, 7, P.window);
    t.rect(0, 4, S16, 1, P.brutalistDark); // lintel shadow
    t.rect(2, 5, S16 - 2, 1, P.carGlass);
    for (const x of [0, 7, 14]) t.rect(x, 4, 2, 7, P.brutalist);
    for (const x of [1, 8, 15]) t.rect(x, 4, 1, 7, P.brutalistDark);
    t.rect(0, 12, S16, 4, P.brutalist);
    t.rect(0, 12, S16, 1, P.brutalistLight);
    t.rect(0, 15, S16, 1, P.brutalistDark);
    for (let x = 3; x < S16; x += 8) t.rect(x, 13, 1, 2, P.brutalistDark); // board-mark joints
  } else if (style === 'commercial') {
    for (let x = 0; x < S16; x += 4) t.rect(x, 3, 1, S16 - 3, P.flatDark);
    t.rect(0, 9, S16, 1, P.flatDark);
    t.px(2, 5, P.carGlass);
    t.px(6, 5, P.carGlass);
    t.px(10, 11, P.carGlass);
  } else if (style === 'church') {
    // tall arched stained-glass window
    t.pattern(5, 5, ['.##.', '#ss#', '#ss#', '#ss#', '#ss#', '#ss#', '#ss#', '####'], { '#': P.stoneDark, s: P.stained });
    t.px(6, 7, P.gold);
    t.rect(0, 15, S16, 1, P.stoneDark);
  } else if (style === 'civic') {
    for (const x of [1, 6, 11]) t.rect(x, 4, 2, 12, P.paving); // pilasters
    for (const x of [1, 6, 11]) t.rect(x + 1, 4, 1, 12, P.stoneDark);
    for (const x of [3, 8, 13]) t.rect(x, 7, 2, 5, P.window);
  } else {
    for (const wx of [2, 9]) {
      t.rect(wx, 6, 5, 6, P.wallDark);
      t.rect(wx + 1, 7, 3, 4, P.window);
      t.px(wx + 1, 7, P.carGlass);
    }
  }
  if (!mid) {
    t.rect(0, 0, S16, 3, eave);
    t.rect(0, 3, S16, 1, P.shadow);
  }
}

function awning(t: TileCtx, a: number, b: number) {
  for (let x = 0; x < S16; x++) t.rect(x, 0, 1, 5, Math.floor(x / 2) % 2 ? b : a);
  for (let x = 0; x < S16; x += 2) t.px(x, 5, Math.floor(x / 2) % 2 ? b : a); // scalloped edge
  t.rect(0, 6, S16, 1, P.shadow);
}

/** Lower facade: street level, where doors and storefronts go. */
function wallLower(t: TileCtx, facade: Facade) {
  switch (facade) {
    case 'plain': // a house front without a door: two ground-floor windows
      t.rect(0, 0, S16, S16, P.wall);
      for (const wx of [2, 9]) {
        t.rect(wx, 4, 5, 6, P.wallDark);
        t.rect(wx + 1, 5, 3, 4, P.window);
        t.px(wx + 1, 5, P.carGlass);
      }
      break;
    case 'residential':
      t.rect(0, 0, S16, S16, P.wall);
      t.rect(2, 3, 5, 6, P.wallDark);
      t.rect(3, 4, 3, 4, P.window);
      t.rect(10, 6, 4, 10, P.woodDark);
      t.rect(11, 7, 2, 9, P.wood);
      t.px(12, 11, P.gold);
      break;
    case 'church':
      t.rect(0, 0, S16, S16, P.stone);
      t.pattern(4, 3, ['..####..', '.#wwww#.', '#wwwwww#', '#wwwwww#', '#wwwwww#', '#wwwwww#', '#wwwwww#', '#wwwwww#', '#wwwwww#', '#wwwwww#', '#wwwwww#', '#wwwwww#', '########'], { '#': P.stoneDark, w: P.wood });
      t.rect(7, 5, 1, 10, P.woodDark);
      t.px(6, 10, P.gold);
      t.px(9, 10, P.gold);
      break;
    case 'civic':
      t.rect(0, 0, S16, S16, P.stone);
      for (const x of [1, 6, 11]) t.rect(x, 0, 2, 12, P.paving);
      for (const x of [1, 6, 11]) t.rect(x + 1, 0, 1, 12, P.stoneDark);
      t.rect(3, 4, 3, 8, P.woodDark);
      t.rect(8, 4, 3, 8, P.woodDark);
      t.rect(0, 12, S16, 2, P.pavingDark); // steps
      t.rect(0, 14, S16, 2, P.paving);
      break;
    case 'industrial':
      t.rect(0, 0, S16, S16, P.brick);
      for (let y = 1; y < S16; y += 3) t.rect(0, y, S16, 1, P.brickDark);
      t.rect(3, 4, 10, 12, P.tinDark); // loading gate
      for (let y = 5; y < S16; y += 2) t.rect(3, y, 10, 1, P.tin);
      break;
    case 'strykbradan':
      t.rect(0, 0, S16, S16, P.plaster);
      t.rect(0, 13, S16, 3, P.stoneDark); // plinth
      for (const wx of [1, 11]) {
        t.rect(wx, 3, 4, 8, P.uiText);
        t.rect(wx + 1, 4, 2, 6, P.window);
      }
      t.rect(6, 4, 4, 12, P.uiText); // door
      t.rect(7, 5, 2, 11, P.woodDark);
      t.px(8, 10, P.gold);
      break;
    case 'strykjarnet':
      t.rect(0, 0, S16, S16, P.plaster);
      t.rect(0, 14, S16, 2, P.stoneDark); // plinth
      t.rect(1, 3, 5, 7, P.uiText);
      t.rect(2, 4, 3, 5, P.window);
      t.rect(10, 3, 5, 7, P.uiText);
      t.rect(11, 4, 3, 5, P.window);
      t.pattern(6, 5, ['.##.', '#ww#', '#ww#', '#ww#', '#ww#', '#ww#', '#ww#', '#ww#', '#ww#', '#ww#', '#ww#'], { '#': P.uiText, w: P.woodDark }); // arched door
      break;
    case 'stadsbibliotek': // concrete piers between dark glazed ribbon windows
      t.rect(0, 0, S16, S16, P.brutalist);
      t.rect(0, 0, S16, 1, P.brutalistDark); // shadow under the beam
      t.rect(0, 14, S16, 2, P.brutalistDark); // plinth
      t.rect(0, 3, S16, 9, P.window);
      for (const x of [0, 7, 14]) t.rect(x, 2, 2, 12, P.brutalist);
      for (const x of [1, 8, 15]) t.rect(x, 2, 1, 12, P.brutalistDark);
      t.rect(2, 3, S16 - 2, 1, P.carGlass);
      t.rect(0, 7, S16, 1, P.brutalistDark); // transom
      t.rect(9, 8, 4, 6, P.ribbedRoofDark); // doorway
      break;
    case 'commercial':
      t.rect(0, 0, S16, S16, P.flatDark);
      t.rect(1, 2, 14, 13, P.window);
      for (const x of [5, 10]) t.rect(x, 2, 1, 13, P.flatDark);
      for (const x of [2, 7, 12]) t.px(x, 3, P.carGlass);
      break;
    case 'restaurant':
      t.rect(0, 0, S16, S16, P.wall);
      t.rect(1, 8, 9, 7, P.window);
      t.px(3, 11, P.lamp);
      t.px(7, 12, P.lamp);
      t.rect(11, 8, 4, 8, P.wood);
      awning(t, P.awningRed, P.uiText);
      break;
    case 'cafe':
      t.rect(0, 0, S16, S16, P.wall);
      t.rect(1, 8, 14, 6, P.window);
      t.pattern(4, 10, ['w.w', 'c.c'], { w: P.uiText, c: P.wood }); // cups in the window
      t.pattern(10, 10, ['w', 'c'], { w: P.uiText, c: P.wood });
      awning(t, P.awningGreen, P.paving);
      break;
    case 'bar':
      t.rect(0, 0, S16, S16, P.woodDark);
      for (let y = 1; y < S16; y += 3) t.rect(0, y, S16, 1, P.wood);
      t.rect(2, 5, 6, 6, P.ink);
      t.rect(3, 6, 4, 4, P.lamp);
      t.rect(10, 4, 4, 12, P.ink);
      t.rect(11, 1, 2, 2, P.lamp); // lantern
      break;
    case 'shop':
      t.rect(0, 0, S16, S16, P.wall);
      t.rect(1, 8, 14, 7, P.window);
      t.pattern(2, 11, ['r.g.y.b', 'r.g.y.b'], { r: P.awningRed, g: P.grassLight, y: P.gold, b: P.carGlass });
      awning(t, P.awningBlue, P.uiText);
      break;
  }
}

// ---------------------------------------------------------------------------
// Decor
// ---------------------------------------------------------------------------

function smallTree(t: TileCtx) {
  for (let y = 0; y < S16; y++)
    for (let x = 0; x < S16; x++) {
      const dx = x - 7.5;
      const dy = y - 7;
      const d = Math.hypot(dx, dy);
      if (d < 6.5) t.px(x, y, d > 5.6 ? P.treeDark : dx + dy > 3 ? P.treeDark : dx + dy < -5 ? P.treeLight : P.tree);
    }
}

/** A 32×32 canopy split over four tiles; `qx`, `qy` pick the quarter. */
function bigTree(t: TileCtx, qx: number, qy: number) {
  for (let y = 0; y < S16; y++)
    for (let x = 0; x < S16; x++) {
      const gx = qx * S16 + x - 15.5;
      const gy = qy * S16 + y - 14.5;
      const d = Math.hypot(gx, gy);
      const r = 13 + Math.sin(Math.atan2(gy, gx) * 5) * 1.2; // lumpy outline
      if (d >= r) continue;
      const shade = gx + gy > 8 ? P.treeDark : gx + gy < -10 ? P.treeLight : P.tree;
      t.px(x, y, d > r - 1.2 ? P.treeDark : hash(qx * 16 + x, qy * 16 + y, 5) < 0.08 ? P.treeLight : shade);
    }
}

/** A crown drawn into a tile of a larger canopy: the tile sits at (`ox`, `oy`) px inside a canopy of radius `radius` centred at (`cx`, `cy`). */
function crown(t: TileCtx, ox: number, oy: number, cx: number, cy: number, radius: number, seed: number) {
  for (let y = 0; y < S16; y++)
    for (let x = 0; x < S16; x++) {
      const gx = ox + x - cx;
      const gy = oy + y - cy;
      const d = Math.hypot(gx, gy);
      const r = radius + Math.sin(Math.atan2(gy, gx) * 6 + seed) * radius * 0.08;
      if (d >= r) continue;
      const shade = gx + gy > radius * 0.6 ? P.treeDark : gx + gy < -radius * 0.8 ? P.treeLight : P.tree;
      t.px(x, y, d > r - 1.2 ? P.treeDark : hash(ox + x, oy + y, seed + 5) < 0.08 ? P.treeLight : shade);
    }
}

/**
 * Linden (lind): rounder, fuller crown than the generic tree, lime-green with pale leaf clusters on the lit side.
 * Variants differ in outline lumps, size and where the clusters sit. 32×32 canopy over four tiles.
 */
function lindenBig(t: TileCtx, qx: number, qy: number, variant: number) {
  const base = [13.5, 12.5, 14][variant % 3];
  const lumps = [7, 6, 9][variant % 3];
  const phase = variant * 1.7;
  const cx = [15.5, 16, 15][variant % 3];
  const cy = [14.5, 15, 14][variant % 3];
  for (let y = 0; y < S16; y++)
    for (let x = 0; x < S16; x++) {
      const gx = qx * S16 + x - cx;
      const gy = qy * S16 + y - cy;
      const d = Math.hypot(gx, gy);
      const r = base + Math.sin(Math.atan2(gy, gx) * lumps + phase) * 1.3;
      if (d >= r) continue;
      // Leaf clusters: round blobs on a jittered 6px grid, lit towards the top left.
      const gxp = qx * S16 + x + variant * 2;
      const gyp = qy * S16 + y + variant;
      const cellX = Math.floor(gxp / 6);
      const cellY = Math.floor(gyp / 6);
      const bx = cellX * 6 + 1 + hash(cellX, cellY, 21 + variant) * 4;
      const by = cellY * 6 + 1 + hash(cellX, cellY, 31 + variant) * 4;
      const inBlob = Math.hypot(gxp - bx, gyp - by) < 2.6;
      const pick = hash(cellX, cellY, 41 + variant);
      const light = inBlob && (gx + gy < 0 ? pick < 0.7 : pick < 0.2);
      const dark = !light && gx + gy > 2 && (inBlob || hash(x + qx * 16, y + qy * 16, 51) < 0.12);
      let c: number = P.linden;
      if (light) c = P.lindenLight;
      else if (dark) c = P.lindenDark;
      if (d > r - 1.2) c = P.lindenDark;
      t.px(x, y, c);
    }
}

function lindenSmall(t: TileCtx) {
  for (let y = 0; y < S16; y++)
    for (let x = 0; x < S16; x++) {
      const dx = x - 7.5;
      const dy = y - 7;
      const d = Math.hypot(dx, dy);
      if (d < 6.5) t.px(x, y, d > 5.6 ? P.lindenDark : dx + dy > 3 ? P.lindenDark : dx + dy < -4 ? P.lindenLight : P.linden);
    }
}

function cafeTables(t: TileCtx) {
  for (const [cx, cy] of [[4, 4], [11, 10]] as const) {
    for (let y = -3; y <= 3; y++)
      for (let x = -3; x <= 3; x++) {
        if (Math.hypot(x, y) >= 3.6) continue;
        const segment = Math.floor(((Math.atan2(y, x) + Math.PI) / (Math.PI * 2)) * 6);
        t.px(cx + x, cy + y, segment % 2 ? P.awningRed : P.uiText); // striped parasol
      }
    t.px(cx, cy, P.ink);
    t.px(cx + 4, cy + 2, P.wood); // chairs
    t.px(cx - 4, cy - 2, P.wood);
  }
}

function steeple(t: TileCtx) {
  // Four-sided spire seen from above, with a gold cross on top.
  for (let y = 0; y < S16; y++)
    for (let x = 0; x < S16; x++) {
      const dx = x - 7.5;
      const dy = y - 7.5;
      if (Math.abs(dx) + Math.abs(dy) > 8) continue;
      t.px(x, y, Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? P.copperDark : P.copperLight) : dy > 0 ? P.copperDark : P.copper);
    }
  t.pattern(6, 5, ['.#.', '###', '.#.', '.#.'], { '#': P.gold });
}

/** Bronze figure on a stone plinth (Moa Martinsson), seen in 3/4 view. */
function statue(t: TileCtx) {
  t.pattern(0, 0, [
    '................',
    '......dccd......',
    '.....dlcccd.....',
    '.....dlcccd.....',
    '......dccd......',
    '....dlcccccd....',
    '....dlccccccd...',
    '....dlccccccd...',
    '....dlcccccdd...',
    '.....dccccdd....',
    '.....dcccdd.....',
    '...ssssssssss...',
    '...stssssssst...',
    '...stssssssst...',
    '...tttttttttt...',
    '..kkkkkkkkkkkk..',
  ], { d: P.ink, c: P.copperDark, l: P.copper, s: P.stoneDark, t: P.shadow, k: P.shadow });
}

/** Gull-Olle: the golden figure on top of the Rådhuset, seen from above-ish, on a small stone block. */
function gullOlle(t: TileCtx) {
  t.pattern(0, 0, [
    '................',
    '.......dd.......',
    '......dyyd......',
    '......dlyd......',
    '.......dd.......',
    '.....dyyyyd.....',
    '....dlyyyyyd....',
    '...dyldyyydyd...',
    '...dyl.dyy.yd...',
    '....d..dyyd.d...',
    '......dyyyyd....',
    '.....dyyddyyd...',
    '....ssssssssss..',
    '....stssssssst..',
    '....kkkkkkkkkk..',
    '................',
  ], { d: P.tramYellowDark, y: P.gold, l: P.lane, s: P.stoneDark, t: P.shadow, k: P.shadow });
}

/** Raised platform: concrete slabs with a yellow tactile strip along open edges. */
function platform(t: TileCtx, mask: number) {
  t.rect(0, 0, S16, S16, P.brutalist);
  for (let i = 0; i < S16; i += 8) {
    t.rect(i, 0, 1, S16, P.brutalistDark);
    t.rect(0, i, S16, 1, P.brutalistDark);
  }
  const edge = (side: number, x: number, y: number, w: number, h: number) => {
    if (mask & side) return;
    t.rect(x, y, w, h, P.gold);
    for (let i = 0; i < S16; i += 2) t.px(w === S16 ? i : x + (side === W ? 0 : 1), h === S16 ? i : y + (side === N ? 0 : 1), P.lane);
  };
  edge(N, 0, 1, S16, 2);
  edge(S, 0, 13, S16, 2);
  edge(W, 1, 0, 2, S16);
  edge(E, 13, 0, 2, S16);
  // curb drop shadow on the south side so platforms read as raised
  if (!(mask & S)) t.rect(0, 15, S16, 1, P.shadow);
}

function bridgeRail(t: TileCtx, mask: number) {
  // Black ironwork. The top rail runs along the water's edge; balusters and posts reach in towards the deck,
  // and the rail casts a shadow onto it. Posts sit at the same offsets on every tile so rails join up.
  // Drawn for the north/west sides; the south/east sides are the mirror image.
  const POSTS = [0, 7, 14];
  const horizontal = (flip: boolean) => {
    const rect = (x: number, y: number, w: number, h: number, c: number) => t.rect(x, flip ? S16 - y - h : y, w, h, c);
    rect(0, 0, S16, 1, P.railDark); // top rail, lit edge
    rect(0, 1, S16, 1, P.ink);
    for (const x of [3, 5, 10, 12]) rect(x, 2, 1, 1, P.ink); // balusters
    for (const x of POSTS) rect(x, 0, 2, 3, P.ink); // posts
    for (const x of POSTS) rect(x, 0, 1, 1, P.railDark);
    rect(0, 3, S16, 1, P.shadow);
  };
  const vertical = (flip: boolean) => {
    const rect = (x: number, y: number, w: number, h: number, c: number) => t.rect(flip ? S16 - x - w : x, y, w, h, c);
    rect(0, 0, 1, S16, P.railDark); // top rail, lit edge
    rect(1, 0, 1, S16, P.ink);
    for (const y of [3, 5, 10, 12]) rect(2, y, 1, 1, P.ink); // balusters
    for (const y of POSTS) rect(0, y, 3, 2, P.ink); // posts
    for (const y of POSTS) rect(0, y, 1, 1, P.railDark);
    rect(3, 0, 1, S16, P.shadow);
  };
  if (mask & N) horizontal(false);
  if (mask & S) horizontal(true);
  if (mask & W) vertical(false);
  if (mask & E) vertical(true);
}

/** 5-row sign symbols, drawn like letters ('#' = text colour, 'a' = accent). */
const SHOP_ICONS: Record<ShopIcon, string[]> = {
  bowl: ['.a.a.', '#####', '#####', '.###.', '..#..'],
  teddy: ['##.##', '##.##', '.###.', '#####', '.#.#.'],
  record: ['.###.', '#####', '##a##', '#####', '.###.'],
  martini: ['#####', '.###.', '..#..', '..#..', '.###.'],
  cup: ['.#.#..', '#####.', '#####.#', '#####.#', '.###..'],
  plant: ['.a.a.', '.aaa.', '..#..', '.###.', '.###.'],
  shirt: ['##.##', '#####', '.###.', '.###.', '.###.'],
  bean: ['.###.', '#.a##', '##a.#', '#.a##', '.###.'],
  sushi: ['.###.', '#aaa#', '#a.a#', '#aaa#', '.###.'],
  candy: ['.......', '#.aaa.#', '#######', '#.aaa.#', '.......'],
  dice: ['#####', '#a#a#', '##a##', '#a#a#', '#####'],
  burger: ['.###.', '#####', 'aaaaa', '#####', '.###.'],
  bun: ['.###.', '#...#', '#.#.#', '#..##', '.###.'],
  dumbbell: ['.#...#.', '##...##', '#######', '##...##', '.#...#.'],
  cupcake: ['..a..', '.aaa.', '#####', '.###.', '.###.'],
};

/**
 * A named shop front seen from above: a strip along the roof edge facing the street, drawn into `span` decor tiles
 * (north to south). From the street outwards: scalloped striped awning, shadow, then a sign board with the name set in
 * the 3×5 font, rotated so the letters stand on the street side and read along the wall (as if you walked past it).
 * `u` is the distance from the street edge, `v` the position along the strip.
 */
function shopFront(at: (id: number) => TileCtx, slot: number, shop: ShopDef) {
  const len = shop.span * S16;
  const put = (u: number, v: number, c: number) => {
    if (v < 0 || v >= len) return;
    at(shopTileId(slot, Math.floor(v / S16))).px(shop.facing === 'W' ? u : S16 - 1 - u, v % S16, c);
  };
  const [stripeA, stripeB] = shop.awning.map((k) => P[k]);
  const board = P[shop.board];
  const text = P[shop.text];
  const last = len - 2; // strip runs v = 1 .. len - 2
  for (let v = 1; v <= last; v++) {
    const stripe = Math.floor((v - 1) / 3) % 2 ? stripeB : stripeA;
    for (let u = 0; u <= 1; u++) if (u === 1 || (v - 1) % 3 === 1) put(u, v, stripe); // scallops: only the middle pixel of a stripe reaches the edge
    put(2, v, P.ink);
    for (let u = 3; u <= 10; u++) put(u, v, board);
    put(11, v, P.ink);
  }
  for (let u = 2; u <= 11; u++) {
    put(u, 1, P.ink);
    put(u, last, P.ink);
  }
  // Icon, then name: letters and icon stand on u = 4 (body 4..8; accents reach u = 10), tops towards the building.
  // Facing W the sign reads north to south, facing E south to north, so it is never mirrored.
  const name = fontSafe(shop.name);
  const icon = SHOP_ICONS[shop.icon];
  const iconW = Math.max(...icon.map((r) => r.length));
  const textLen = name.length * 4 - 1;
  const groupLen = iconW + 2 + textLen;
  if (groupLen > len - 4) throw new Error(`Shop sign "${shop.name}" is too long for ${shop.span} tiles (${groupLen} > ${len - 4})`);
  const start = 2 + Math.floor((len - 4 - groupLen) / 2);
  const putAlong = (a: number, u: number, c: number) => put(u, shop.facing === 'W' ? start + a : start + groupLen - 1 - a, c);
  icon.forEach((row, gy) => [...row].forEach((px, gx) => px !== '.' && putAlong(gx, 8 - gy, px === 'a' ? P[shop.accent] : text)));
  [...name].forEach((ch, i) => {
    const glyph = GLYPHS[ch];
    if (!glyph) return;
    const top = glyph.length - 5; // 2 rows of accent room on top of 7-row glyphs
    glyph.forEach((row, gy) => [...row].forEach((px, gx) => px === '#' && putAlong(iconW + 2 + i * 4 + gx, 8 + top - gy, text)));
  });
}

function stopSign(t: TileCtx) {
  // Pole with a round yellow sign and a green tram glyph; small shadow at the foot.
  t.rect(7, 6, 2, 9, P.railDark);
  t.rect(6, 15, 4, 1, P.shadow);
  t.pattern(4, 0, ['.####.', '######', '##gg##', '#gggg#', '##gg##', '.####.', '..##..'], { '#': P.gold, g: P.awningGreen });
}

// ---------------------------------------------------------------------------

function drawTileset(): Img {
  const img = new Img(TILESET_COLUMNS * S16, TILESET_ROWS * S16);
  const at = (id: number) => new TileCtx(img, (id % TILESET_COLUMNS) * S16, Math.floor(id / TILESET_COLUMNS) * S16);

  gravel(at(T.GRAVEL));
  grass(at(T.GRASS), 1);
  const flowers = at(T.GRASS_FLOWERS);
  grass(flowers, 2);
  flowers.pattern(4, 9, ['.w.', 'wyw', '.w.'], { w: P.uiText, y: P.lane });
  flowers.pattern(10, 3, ['.w.', 'wyw', '.w.'], { w: P.roofLight, y: P.lane });
  paving(at(T.PAVING));
  water(at(T.WATER));
  const shore = at(T.WATER_SHORE);
  water(shore);
  shore.rect(0, 0, S16, 2, P.pavingDark); // stone quay edge
  shore.rect(0, 2, S16, 2, P.waterDark);
  smallTree(at(T.TREE_SMALL));
  cafeTables(at(T.CAFE_TABLES));
  steeple(at(T.STEEPLE));
  gullOlle(at(T.GULL_OLLE));
  bigTree(at(T.TREE_TL), 0, 0);
  bigTree(at(T.TREE_TR), 1, 0);
  bigTree(at(T.TREE_BL), 0, 1);
  bigTree(at(T.TREE_BR), 1, 1);
  crown(at(T.TREE_TINY), 0, 0, 7.5, 8, 4.8, 1);
  crown(at(T.TREE_MID), 0, 0, 7.5, 7.5, 8, 2);
  for (let i = 0; i < 9; i++) crown(at(T.TREE_HUGE + i), (i % 3) * S16, Math.floor(i / 3) * S16, 23.5, 23.5, 22.5, 3);
  for (let v = 0; v < LINDEN_VARIANTS; v++)
    for (let part = 0; part < 4; part++) lindenBig(at(lindenId(v, part)), part % 2, part >> 1, v);
  lindenSmall(at(T.LINDEN_SMALL));
  // Every tree's trunk, the pixels that are solid in the game (treeTrunk in tiles.ts).
  for (let id = 0; id < TILESET_COLUMNS * TILESET_ROWS; id++) {
    const trunk = treeTrunk(id);
    if (trunk) at(id).rect(...trunk, P.trunk);
  }
  stopSign(at(T.STOP_SIGN));
  statue(at(T.STATUE));
  for (let mask = 0; mask < 16; mask++) platform(at(T.PLATFORM + mask), mask);
  for (let mask = 1; mask < 16; mask++) bridgeRail(at(T.BRIDGE_RAIL + mask), mask);

  for (let mask = 0; mask < 16; mask++) {
    road(at(T.ROAD_ASPHALT + mask), mask, false);
    road(at(T.ROAD_COBBLE + mask), mask, true);
    road(at(T.BIKE_LANE + mask), mask, false, true);
  }
  for (const mask of DIAG_MASKS) {
    roadDiag(at(T.ROAD_ASPHALT_DIAG + DIAG_INDEX[mask]!), mask, false);
    roadDiag(at(T.ROAD_COBBLE_DIAG + DIAG_INDEX[mask]!), mask, true);
    roadWaterDiag(at(T.ROAD_ASPHALT_WATER_DIAG + DIAG_INDEX[mask]!), mask);
    roadDiag(at(T.BIKE_LANE_DIAG + DIAG_INDEX[mask]!), mask, false, 'paving');
    roadDiag(at(T.BIKE_LANE_DIAG + 4 + DIAG_INDEX[mask]!), mask, false, 'grass');
  }
  for (const s of BUILDING_STYLES) {
    roof(at(roofId(s)), s);
    for (const d of ROOF_DETAILS) roofDetail(at(roofDetailId(d, s)), s, d);
    wallUpper(at(upperWallId(s)), s);
    wallUpper(at(midWallId(s)), s, true);
  }
  for (const f of FACADES) wallLower(at(lowerWallId(f)), f);
  // Tinted banks: the same art, with the style's wall or roof colours swapped for the tint's.
  for (let k = 1; k < WALL_TINTS.length; k++) {
    const { base, dark } = WALL_TINT_COLOURS[WALL_TINTS[k]];
    for (const s of BUILDING_STYLES) {
      const t = at(upperWallId(s, k));
      wallUpper(t, s);
      recolour(t, wallColours(s), base, dark);
      const tm = at(midWallId(s, k));
      wallUpper(tm, s, true);
      recolour(tm, wallColours(s), base, dark);
    }
    for (const f of FACADES) {
      const t = at(lowerWallId(f, k));
      wallLower(t, f);
      recolour(t, wallColours(f), base, dark);
    }
  }
  for (let k = 0; k < ROOF_TINTS.length; k++) {
    const tint = k ? ROOF_TINT_COLOURS[ROOF_TINTS[k] as keyof typeof ROOF_TINT_COLOURS] : undefined;
    for (const s of BUILDING_STYLES)
      for (const v of ROOF_SLOPES) {
        const t = at(slopeId(v, s, k));
        roof(t, s);
        if (tint) recolour(t, roofColours(s), tint.base, tint.dark, tint.light);
        if (s !== 'stadsbibliotek') roofSlope(t, v);
      }
  }
  for (let k = 1; k < ROOF_TINTS.length; k++) {
    const { base, dark, light } = ROOF_TINT_COLOURS[ROOF_TINTS[k] as keyof typeof ROOF_TINT_COLOURS];
    for (const s of BUILDING_STYLES) {
      const t = at(roofId(s, k));
      roof(t, s);
      recolour(t, roofColours(s), base, dark, light);
      for (const d of ROOF_DETAILS) {
        const td = at(roofDetailId(d, s, k));
        roofDetail(td, s, d);
        recolour(td, roofColours(s), base, dark, light);
      }
    }
  }
  for (let i = 0; i < LIB_COUNT; i++) libraryPart(at(T.LIBRARY + i), i);
  SHOPS.forEach((shop, slot) => shopFront(at, slot, shop));
  return img;
}

function drawCar(): Img {
  return car({ b: P.carBody, d: P.carDark, y: P.lane }, 'gbbbbgg');
}

/** Copper-green, a size up from the hatchback, with a long panoramic glass roof and cool white headlights. */
function drawEv(): Img {
  const img = new Img(16, 16);
  const cabin = '.kbdgggggggggbk.';
  img.pattern(0, 0, [
    '................',
    '................',
    '...tt......tt...',
    '.kkkkkkkkkkkkkk.',
    '.kbbbbbbbbbbbyk.',
    cabin,
    cabin,
    cabin,
    cabin,
    cabin,
    cabin,
    '.kbbbbbbbbbbbyk.',
    '.kkkkkkkkkkkkkk.',
    '...tt......tt...',
    '................',
    '................',
  ], { k: P.ink, b: P.copper, d: P.copperDark, g: P.carGlass, y: P.uiText, t: P.tyre });
  return img;
}

/**
 * Folkabuss (VW Type 2), facing east: two-tone body, cream roof with skylights, split windscreen
 * and the white V on the nose. Engine grille at the back. 20x20 since it's longer than the cars.
 */
function drawBus(): Img {
  const img = new Img(20, 20);
  const roof = '.kdwwwwwwwwwwwwggbk.';
  img.pattern(0, 0, [
    '....................',
    '....................',
    '....................',
    '....................',
    '....tt........tt....',
    '.kkkkkkkkkkkkkkkkkk.',
    '.kdbbbbbbbbbbbbbbyk.',
    '.kdwgwgwgwgwgwwggbk.',
    roof,
    '.kdwwwwwwwwwwwwwwwk.',
    '.kdwwwwwwwwwwwwwwwk.',
    roof,
    '.kdwgwgwgwgwgwwggbk.',
    '.kdbbbbbbbbbbbbbbyk.',
    '.kkkkkkkkkkkkkkkkkk.',
    '....tt........tt....',
    '....................',
    '....................',
    '....................',
    '....................',
  ], { k: P.ink, b: P.busBody, d: P.busDark, w: P.wall, g: P.carGlass, y: P.lamp, t: P.tyre });
  return img;
}

/**
 * Zones of an NPC car's top view, rear to front, as [style, columns]: b body paint, g glass (windows between body-coloured sides), r roof
 * (paint; `rails` adds dark roof rails), p panoramic glass roof, c cargo box in paint with ridges, w fixed white box with ridges, x gap.
 * The columns add up to the body's length minus the front and rear outline.
 */
const CAR_LAYOUTS: Record<string, { zones: [string, number][]; rails?: boolean }> = {
  v70: { zones: [['b', 1], ['g', 1], ['r', 7], ['g', 2], ['b', 4]], rails: true },
  xc60: { zones: [['b', 1], ['g', 1], ['r', 6], ['g', 2], ['b', 5]], rails: true },
  niro: { zones: [['b', 2], ['g', 1], ['r', 5], ['g', 2], ['b', 4]] },
  modelx: { zones: [['b', 2], ['p', 10], ['b', 4]] },
  sedan: { zones: [['b', 3], ['g', 1], ['r', 4], ['g', 2], ['b', 5]] },
  van: { zones: [['c', 9], ['r', 3], ['g', 2], ['b', 2]] },
  bigvan: { zones: [['c', 13], ['r', 3], ['g', 2], ['b', 1]] },
  truck: { zones: [['w', 14], ['x', 1], ['r', 3], ['g', 2], ['b', 2]] },
};

/** One NPC car facing east, in the placeholder paint colours (see src/game/npc-cars.ts). The canvas has a 1 px margin round the body, and the wheels stick out at the sides. */
function drawCarModel(m: CarModel): Img {
  const layout = CAR_LAYOUTS[m.id];
  const img = new Img(m.length + 2, m.width + 4);
  const x0 = 1;
  const x1 = m.length;
  const y0 = 2;
  const y1 = m.width + 1;
  const mid = Math.floor((y0 + y1) / 2);
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const corner = (x === x0 || x === x1) && (y === y0 || y === y1);
      if (!corner) img.set(x, y, x === x0 || x === x1 || y === y0 || y === y1 ? P.ink : P.carBody);
    }
  let x = x0 + 1;
  for (const [style, len] of layout.zones)
    for (let i = 0; i < len; i++, x++)
      for (let y = y0 + 1; y < y1; y++) {
        const side = y === y0 + 1 || y === y1 - 1;
        let c: number = P.carBody;
        if (style === 'g') c = side ? P.carBody : P.carGlass;
        else if (style === 'p') c = side ? P.carBody : y === mid ? P.carDark : P.carGlass;
        else if (style === 'r') c = layout.rails && (y === y0 + 2 || y === y1 - 2) ? P.carDark : P.carBody;
        else if (style === 'c') c = i % 3 === 2 ? P.carDark : P.carBody;
        else if (style === 'w') c = i % 4 === 3 ? P.vanWhiteDark : P.vanWhite;
        else if (style === 'x') c = P.ink;
        img.set(x, y, c);
      }
  if (x !== x1) throw new Error(`${m.id}: zones fill up to column ${x}, the body ends at ${x1}`);
  for (const y of [y0 + 1, y1 - 1]) {
    img.set(x1, y, P.lamp);
    img.set(x0, y, P.tailLight);
  }
  for (const wx of [x0 + 2, x1 - 5])
    for (const wy of [y0 - 1, y1 + 1]) {
      img.set(wx, wy, P.tyre);
      img.set(wx + 1, wy, P.tyre);
    }
  return img;
}

/**
 * The courier firm's van: the Transporter layout in the firm's yellow, with a white stripe along the cargo roof.
 * `broken`: the left rear lamp (top edge, facing east) is smashed: dark, with a glint of glass beside it.
 */
function drawFirmVan(broken: boolean): Img {
  const van = CAR_MODELS.find((m) => m.id === 'van')!;
  const src = drawCarModel(van);
  const img = new Img(src.width, src.height);
  const map = new Map<number, number>([[P.carBody, FIRM_PAINT.body], [P.carDark, FIRM_PAINT.dark]]);
  for (let y = 0; y < src.height; y++)
    for (let x = 0; x < src.width; x++) {
      const i = (y * src.width + x) * 4;
      if (src.data[i + 3] === 0) continue;
      const rgb = (src.data[i] << 16) | (src.data[i + 1] << 8) | src.data[i + 2];
      img.set(x, y, map.get(rgb) ?? rgb);
    }
  const mid = Math.floor(src.height / 2);
  // White stripe along the cargo roof (the first 9 columns after the rear outline).
  for (let x = 3; x <= 9; x++) img.set(x, mid - 1, P.vanWhite);
  if (broken) {
    img.set(1, 3, P.ink);
    img.set(2, 3, P.lamp);
  }
  return img;
}

/** A folded newspaper lying on the ground, seen from above: grey-white, with a heading bar and lines of text. */
function drawStoryPaper(): Img {
  const img = new Img(11, 8);
  img.pattern(0, 0, [
    '..kkkkkkkkk',
    '.kuuuuuuuuk',
    'kuhhhhuullk',
    'kuuuuuullk.',
    'kulllluuuk.',
    'kuuuuuuuuk.',
    '.kkkkkkkkk.',
    '...........',
  ], { k: P.stoneDark, u: P.uiText, h: P.ink, l: P.stone });
  return img;
}

/**
 * The newspaper's picture of the missing statue: Gull-Olle, the gilded king with a crown, beard, sceptre and orb who sits on his
 * high-backed throne on a granite plinth on top of the Rådhuset, in a framed photo against the sky, with a red question mark over
 * his head (he is gone). 32 × 42 px, drawn at 2× in the paper.
 */
function drawGullOlle(): Img {
  const img = new Img(32, 42);
  for (let y = 0; y < 42; y++)
    for (let x = 0; x < 32; x++) img.set(x, y, (x + y * 2) % 7 === 0 ? P.slateLight : P.slate); // a grey-blue sky, lightly halftoned
  for (let i = 0; i < 32; i++) for (const y of [0, 41]) img.set(i, y, P.ink);
  for (let i = 0; i < 42; i++) for (const x of [0, 31]) img.set(x, i, P.ink);
  img.pattern(3, 3, [
    '..........rrrrrr..........',
    '.........rrrrrrrr.........',
    '........rr......rr........',
    '........rr......rr........',
    '................rr........',
    '...............rr.........',
    '..............rr..........',
    '.............rr...........',
    '.............rr...........',
    '..........................',
    '.............rr...........',
    '.............rr...........',
    '..........................',
    '............g.g.g.........',
    '...........kgggggk........',
    '...........kllgggk........',
    '.....kkkkkkkgkgkgk........',
    '.....klgdkkkgggggk........',
    '.....klgdkgkddgddk........',
    '.....klgdkdkddddddk.......',
    '.....klgdkdkllggggdkk.....',
    '.....klgdkdgggggggdkgk....',
    '.....klgdkdgggggggdgkggk..',
    '.....klgdkdgggldggdgkgk...',
    '.....klgdkdgggggdgdk......',
    '.....klgdkdkgggggggdk.....',
    '.....klgdkdkggggggggdk....',
    '.....klgdkdkgggggggggdk...',
    '.....klgdkdkggggggggggk...',
    '.....klgdkkkdgggggggkdkk..',
    '....kkkkkkkkkkkkkkkkkk....',
    '..kssssssssssssssssssssk..',
    '...kSSSSSSSSSSSSSSSSSSk...',
    '...kSSSSsSSSSSSSSSsSSSk...',
    '...kSSSSsSSSSSSSSSsSSSk...',
    '...kkkkkkkkkkkkkkkkkkkk...',
  ], { k: P.ink, g: P.gold, l: P.lamp, d: P.tramYellowDark, s: P.stone, S: P.stoneDark, r: P.awningRed });
  return img;
}

/** Small black-and-white-and-a-little-colour icons for the newspaper's notices, 16 × 16 each, in a row (see Newspaper's `icon`). */
const STORY_ICON_COUNT = 10;
function drawStoryIcons(): Img {
  const img = new Img(16 * STORY_ICON_COUNT, 16);
  const disc = (x0: number, cx: number, cy: number, r: number, fill: number, edge: number) => {
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (d <= r) img.set(x0 + x, y, d > r - 1 ? edge : fill);
      }
  };
  const line = (x0: number, ax: number, ay: number, bx: number, by: number, c: number) => {
    const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
    for (let i = 0; i <= n; i++) img.set(x0 + Math.round(ax + ((bx - ax) * i) / n), Math.round(ay + ((by - ay) * i) / n), c);
  };
  // 0 football
  disc(0, 7.5, 7.5, 6.5, P.uiText, P.ink);
  img.rect(6, 6, 3, 3, P.ink);
  for (const [x, y] of [[7, 2], [2, 6], [12, 6], [4, 11], [10, 11]]) img.set(x, y, P.ink);
  // 1 tram
  img.pattern(16, 3, ['.kkkkkkkkkkkkkk.', 'kggggggggggggggk', 'kgbbgbbgbbgbbggk', 'kgbbgbbgbbgbbggk', 'kggggggggggggggk', 'kkkkkkkkkkkkkkkk', '.kk..........kk.'], { k: P.ink, g: P.tramYellow, b: P.carGlass });
  line(16, 6, 2, 9, 0, P.ink);
  // 2 bicycle
  disc(32, 3.5, 11.5, 3.5, P.uiText, P.ink);
  disc(32, 12.5, 11.5, 3.5, P.uiText, P.ink);
  line(32, 3, 11, 7, 6, P.ink);
  line(32, 7, 6, 12, 11, P.ink);
  line(32, 7, 6, 11, 6, P.ink);
  line(32, 3, 11, 8, 11, P.ink);
  line(32, 8, 11, 7, 6, P.ink);
  line(32, 11, 6, 12, 11, P.ink);
  line(32, 10, 4, 12, 4, P.ink);
  line(32, 6, 4, 8, 4, P.ink);
  // 3 bottle (pant)
  img.pattern(48, 1, ['.......kk.......', '.......ks.......', '.......ks.......', '......kkkk......', '.....kgggsk.....', '.....kgggsk.....', '.....kuuuuk.....', '.....kurruk.....', '.....kuuuuk.....', '.....kgggsk.....', '.....kgggsk.....', '.....kgggsk.....', '.....kkkkkk.....'], { k: P.ink, g: P.awningGreen, s: P.cactusLime, u: P.uiText, r: P.awningRed });
  // 4 star (Kulturnatten)
  for (let a = 0; a < 8; a++) line(64, 7.5, 7.5, 7.5 + Math.cos((a * Math.PI) / 4) * (a % 2 ? 4 : 7), 7.5 + Math.sin((a * Math.PI) / 4) * (a % 2 ? 4 : 7), a % 2 ? P.awningRed : P.gold);
  disc(64, 7.5, 7.5, 2.2, P.gold, P.ink);
  // 5 plate with fork and knife (school lunch)
  disc(80, 8, 8, 4.5, P.uiText, P.ink);
  disc(80, 8, 8, 2.2, P.stone, P.stone);
  line(80, 1, 3, 1, 13, P.ink);
  line(80, 0, 3, 0, 6, P.ink);
  line(80, 2, 3, 2, 6, P.ink);
  line(80, 14, 3, 14, 13, P.ink);
  line(80, 15, 3, 15, 8, P.ink);
  // 6 sun
  for (let a = 0; a < 8; a++) line(96, 7.5 + Math.cos((a * Math.PI) / 4) * 5, 7.5 + Math.sin((a * Math.PI) / 4) * 5, 7.5 + Math.cos((a * Math.PI) / 4) * 7.5, 7.5 + Math.sin((a * Math.PI) / 4) * 7.5, P.gold);
  disc(96, 7.5, 7.5, 4, P.gold, P.tramYellowDark);
  // 7 traffic cone (roadworks)
  img.pattern(112, 1, ['.......kk.......', '......kook......', '......kooK......', '.....kowwok.....', '.....kowwok.....', '....kooooook....', '....kowwwwok....', '...kooooooook...', '..kkkkkkkkkkkk..', '..kssssssssssk..', '..kkkkkkkkkkkk..'], { k: P.ink, o: P.awningRed, w: P.uiText, K: P.ink, s: P.stoneDark });
  // 8 megaphone for the small ads
  img.pattern(128, 3, ['..........kk....', '........kkgk...', '....kkkkgggk...', '..kkggggggggk..', '.kggggggggggk..', '.kgggkkkkkgggk.', '..kkkk...kkkk..'].map((r) => r.padEnd(16, '.')), { k: P.ink, g: P.gold });
  // 9 Eric, in a pale suit with a blue tie
  img.pattern(144, 0, ['................', '.....kkkkkk.....', '....kssssssk....', '....ksffffsk....', '....kfkffkfk....', '....kffffffk....', '.....kffffk.....', '......kffk......', '..kkkkwwwwkkkk..', '.kuuuuuwwuuuuuk.', '.kuuuuuwbwuuuuk.', '.kuuuuuubuuuuuk.', '.kuuuuuubuuuuuk.', '.kuuuuuuuuuuuuk.', '.kkkkkkkkkkkkkk.'], { k: P.ink, s: P.stone, f: P.skinLight, w: P.uiText, u: P.stone, b: P.signBlue });
  return img;
}

function drawBike(): Img {
  const img = new Img(16, 16);
  img.pattern(0, 0, [
    '................',
    '................',
    '................',
    '................',
    '................',
    '....kkkk........',
    '...kbbbbkssk....',
    '.tttkbbhhkfftttt',
    '.tttkbbhhkfftttt',
    '...kbbbbkssk....',
    '....kkkk........',
    '................',
    '................',
    '................',
    '................',
    '................',
  ], { k: P.ink, b: P.awningBlue, h: P.gold, s: P.lamp, f: P.carBody, t: P.tyre });
  return img;
}

/** EPA-traktor: a boxy old estate in dark blue, with the red/orange slow-vehicle triangle on the tailgate. */
function drawEpa(): Img {
  const img = new Img(16, 16);
  const edge = '.kdbbbbbbbbbbyk.';
  const glass = '.kdgbbbbbbggbbk.';
  const sign = '.rogbbbbbbggbbk.';
  img.pattern(0, 0, [
    '................',
    '................',
    '................',
    '...tt......tt...',
    '.kkkkkkkkkkkkkk.',
    edge,
    glass,
    sign,
    sign,
    glass,
    edge,
    '.kkkkkkkkkkkkkk.',
    '...tt......tt...',
    '................',
    '................',
    '................',
  ], { k: P.ink, b: P.signBlue, d: P.slateDark, g: P.carGlass, y: P.lamp, r: P.awningRed, o: P.gold, t: P.tyre });
  return img;
}

/** E-scooter from above: rider standing on a narrow deck, arms out to the handlebar, small wheels. */
function drawScooter(): Img {
  const img = new Img(16, 16);
  const deck = '..tdkbhhkddkt...';
  img.pattern(0, 0, [
    '................',
    '................',
    '................',
    '................',
    '................',
    '.....kkk...k....',
    '....kbbbkssk....',
    deck,
    deck,
    '....kbbbkssk....',
    '.....kkk...k....',
    '................',
    '................',
    '................',
    '................',
    '................',
  ], { k: P.ink, b: P.awningGreen, h: P.trunk, s: P.lamp, d: P.shadow, t: P.tyre });
  return img;
}

/** Small motorboat facing east: pointed bow, wooden cockpit behind a windscreen, outboard motor on the stern. */
function drawBoat(): Img {
  const img = new Img(16, 16);
  const side = '..kwwwwwwwwkk...';
  const mid = '.mkwddddgwwwwk..';
  img.pattern(0, 0, [
    '................',
    '................',
    '................',
    '................',
    '................',
    '...kkkkkkkk.....',
    side,
    mid,
    mid,
    side,
    '...kkkkkkkk.....',
    '................',
    '................',
    '................',
    '................',
    '................',
  ], { k: P.ink, w: P.uiText, d: P.wood, g: P.carGlass, m: P.shadow });
  return img;
}

/**
 * One section of an articulated tram, seen from above and facing east (56×16), in Norrköping's
 * livery: teal-green roof, yellow sides with dark windows, and either a cab (yellow nose with a
 * dark windscreen and lamps at the east end, AC unit on the roof) or a pantograph.
 * The game bends a chain of these along the track.
 */
function drawTramSection(cab: boolean): Img {
  const img = new Img(56, 16);
  img.rect(0, 1, 56, 14, P.ink);
  img.rect(1, 2, 54, 12, P.tramYellow);
  img.rect(1, 5, 54, 6, P.tramGreen);
  img.rect(1, 5, 54, 1, P.tramGreenDark);
  img.rect(1, 10, 54, 1, P.tramGreenDark);
  img.rect(1, 4, 54, 1, P.tramYellowDark);
  img.rect(1, 11, 54, 1, P.tramYellowDark);
  for (let x = 3; x < 50; x += 7) {
    img.rect(x, 3, 5, 1, P.shadow);
    img.rect(x, 12, 5, 1, P.shadow);
  }
  if (cab) {
    img.set(55, 1, 0, 0);
    img.set(55, 14, 0, 0);
    img.rect(49, 2, 6, 12, P.tramYellow);
    img.rect(51, 3, 3, 10, P.shadow);
    img.rect(54, 2, 1, 12, P.ink);
    img.set(54, 3, P.lamp);
    img.set(54, 12, P.lamp);
    img.rect(18, 6, 16, 4, P.tramGreenDark);
  } else {
    img.rect(22, 5, 12, 6, P.tramGreenDark);
    for (let i = 0; i < 12; i++) {
      img.set(22 + i, 5 + Math.round((i * 5) / 11), P.ink);
      img.set(22 + i, 10 - Math.round((i * 5) / 11), P.ink);
    }
  }
  return img;
}

/** Facing east (rotation 0 in Phaser). 16x16 with transparent margin. `roof` is columns 5-11 of the cabin rows. */
function car(colors: { b: number; d: number; y: number }, roof: string): Img {
  const img = new Img(16, 16);
  const cabin = `..kbd${roof}bk.`;
  img.pattern(0, 0, [
    '................',
    '................',
    '................',
    '...tt.....tt....',
    '..kkkkkkkkkkkk..',
    '..kbbbbbbbbbbyk.',
    cabin,
    cabin,
    cabin,
    cabin,
    '..kbbbbbbbbbbyk.',
    '..kkkkkkkkkkkk..',
    '...tt.....tt....',
    '................',
    '................',
    '................',
  ], { k: P.ink, g: P.carGlass, t: P.tyre, ...colors });
  return img;
}

function drawStreetLamp(): Img {
  // 8×24, foot at the bottom centre (the map point), lantern at the top.
  const img = new Img(8, 24);
  img.pattern(0, 0, [
    '..kkkk..',
    '.kllllk.',
    '.kllllk.',
    'kkkkkkkk',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '...pp...',
    '..pppp..',
    '..kkkk..',
    '..ssss..',
    '........',
  ], { k: P.ink, l: P.lamp, p: P.railDark, s: P.shadow });
  return img;
}

/** 4×4 Bayer matrix, for dithered light falloff. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
/**
 * Light falloff style: 0 = smooth gradient; 2–8 = that many hard bands with a dithered edge
 * between them (the more "pixel art" look).
 */
const LIGHT_BANDS = 0;

/** Writes a greyscale light pixel for an intensity in 0–1. */
function bandedLight(img: Img, x: number, y: number, intensity: number) {
  const v = Math.max(0, Math.min(1, intensity));
  let c: number;
  if (LIGHT_BANDS > 0) {
    const scaled = v * LIGHT_BANDS;
    const level = Math.floor(scaled) + (scaled % 1 > BAYER[(y % 4) * 4 + (x % 4)] ? 1 : 0);
    c = Math.round((Math.min(level, LIGHT_BANDS) / LIGHT_BANDS) * 255);
  } else {
    c = Math.round(v * v * (3 - 2 * v) * 255); // smoothstep, so the edge fades out softly
  }
  if (c > 0) img.set(x, y, (c << 16) | (c << 8) | c);
}

function drawRoundLight(size: number): Img {
  const img = new Img(size, size);
  const r = size / 2;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - r, y + 0.5 - r) / r;
      if (d < 1) bandedLight(img, x, y, Math.pow(1 - d, 1.4));
    }
  return img;
}

/** Headlight beam: origin at the middle of the left edge, pointing right. */
function drawConeLight(): Img {
  const w = 112;
  const h = 72;
  const img = new Img(w, h);
  const spread = (24 * Math.PI) / 180;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5;
      const dy = y + 0.5 - h / 2;
      const a = Math.abs(Math.atan2(dy, dx));
      const d = Math.hypot(dx, dy) / w;
      if (a > spread || d > 1) continue;
      bandedLight(img, x, y, (1 - d) * (1 - Math.pow(a / spread, 2)) * 1.15);
    }
  return img;
}

/** Road signs, Swedish style, front-facing on a post. One frame per kind/speed (see src/game/signs.ts). */
function drawSigns(): Img {
  const img = new Img(SIGN_W * SIGN_FRAME_COUNT, SIGN_H);
  const RED = P.signRed;
  const WHITE = P.signWhite;
  const YELLOW = P.signYellow;
  const BLUE = P.signBlue;
  const BLACK = P.ink;
  const cx = SIGN_W / 2; // plate centre x (between pixels 6 and 7)
  const cy = 6.5;
  const frame = (i: number) => {
    const ox = i * SIGN_W;
    const set = (x: number, y: number, c: number) => x >= 0 && x < SIGN_W && img.set(ox + x, y, c);
    // Post and its foot shadow.
    for (let y = 11; y <= SIGN_FOOT_ROW; y++) {
      set(6, y, P.railDark);
      set(7, y, P.shadow);
    }
    for (let x = 5; x <= 8; x++) set(x, SIGN_FOOT_ROW + 1, P.shadow);
    return {
      set,
      shape(inside: (dx: number, dy: number) => number | undefined) {
        for (let y = 0; y < 14; y++)
          for (let x = 0; x < SIGN_W; x++) {
            const c = inside(x + 0.5 - cx, y + 0.5 - cy);
            if (c !== undefined) set(x, y, c);
          }
      },
      text(chars: string, top: number, colour: number) {
        const w = chars.length * 4 - 1;
        let x = Math.round(cx - w / 2);
        for (const ch of chars) {
          const g = GLYPHS[ch];
          g.slice(g.length - 5).forEach((row, yy) => [...row].forEach((p, xx) => p === '#' && set(x + xx, top + yy, colour)));
          x += 4;
        }
      },
    };
  };

  for (const limit of SPEED_LIMITS) {
    const f = frame(signFrame('speed', limit)!);
    f.shape((dx, dy) => {
      const d = Math.hypot(dx, dy);
      return d < 4.6 ? WHITE : d < 6.4 ? RED : undefined;
    });
    f.text(String(limit), 4, BLACK);
  }
  for (const kind of SIGN_KINDS) {
    const f = frame(signFrame(kind)!);
    if (kind === 'give_way') {
      // Point-down triangle, red rim, yellow inside.
      f.shape((dx, dy) => {
        const t = (dy + 6) / 12; // 0 at the top edge, 1 at the point
        if (t < 0 || t > 1) return undefined;
        const half = 6.5 * (1 - t);
        if (Math.abs(dx) > half) return undefined;
        return t < 0.1 || Math.abs(dx) > half - 1.3 ? RED : YELLOW;
      });
    } else if (kind === 'stop') {
      // Octagon (corners clearly cut), thin white rim, and a hint of "STOP" lettering.
      f.shape((dx, dy) => {
        const oct = Math.max(Math.abs(dx), Math.abs(dy), (Math.abs(dx) + Math.abs(dy)) / 1.42);
        return oct < 5.4 ? RED : oct < 6.3 ? WHITE : undefined;
      });
      ['##.###.#.##', '#...#.#.#.#', '.#..#.#.##.', '##..#..#.#.'].forEach((row, y) =>
        [...row].forEach((c, x) => c === '#' && f.set(x + 2, 5 + y, WHITE)),
      );
    } else if (kind === 'no_entry') {
      f.shape((dx, dy) => (Math.hypot(dx, dy) < 6.2 ? (Math.abs(dy) < 1 && Math.abs(dx) < 4 ? WHITE : RED) : undefined));
    } else if (kind === 'oneway') {
      f.shape((dx, dy) => (Math.abs(dx) < 5.5 && Math.abs(dy) < 5.5 ? BLUE : undefined));
      [[6, 2], [7, 2], [5, 3], [6, 3], [7, 3], [8, 3], [4, 4], [5, 4], [6, 4], [7, 4], [8, 4], [9, 4]].forEach(([x, y]) => f.set(x, y, WHITE));
      for (let y = 5; y <= 10; y++) [6, 7].forEach((x) => f.set(x, y, WHITE));
    } else if (kind === 'crossing') {
      f.shape((dx, dy) => (Math.abs(dx) < 5.5 && Math.abs(dy) < 5.5 ? BLUE : undefined));
      f.shape((dx, dy) => {
        const t = (5 - dy) / 9; // white triangle, point up
        return t >= 0 && t <= 1 && Math.abs(dx) <= 4.5 * (1 - t) ? WHITE : undefined;
      });
      [[6, 4], [7, 4], [6, 5], [7, 5], [6, 6], [5, 7], [6, 7], [7, 7], [8, 7], [6, 8], [5, 9], [8, 9]].forEach(([x, y]) => f.set(x, y, BLACK));
    }
  }
  // Traffic signal heads: dark housing on the post, three lamps; red, yellow, green, red + yellow.
  const LAMPS = [RED, YELLOW, P.signalGreen];
  const OFF = [P.signalOffRed, P.signalOffYellow, P.signalOffGreen];
  for (let state = 0; state < 4; state++) {
    const f = frame(signFrame('signal', state)!);
    for (let y = 0; y <= 11; y++) for (let x = 4; x <= 9; x++) f.set(x, y, x === 4 || x === 9 || y === 0 || y === 11 ? P.ink : P.slateDark);
    for (let l = 0; l < 3; l++)
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) f.set(6 + dx, 2 + l * 3 + dy, (state === 3 ? l < 2 : l === state) ? LAMPS[l] : OFF[l]);
  }
  // Pedestrian signal heads: a small housing low on the post, red man above green man; one lit.
  for (let state = 0; state < 2; state++) {
    const f = frame(signFrame('ped_signal', state)!);
    for (let y = 8; y <= 15; y++) for (let x = 5; x <= 8; x++) f.set(x, y, P.ink);
    for (let l = 0; l < 2; l++)
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 2; dx++) f.set(6 + dx, 9 + l * 3 + dy, l === state ? (l === 0 ? LAMPS[0] : LAMPS[2]) : l === 0 ? OFF[0] : OFF[2]);
  }
  return img;
}

function drawFont(): Img {
  const rows = Math.ceil(FONT.chars.length / FONT.charsPerRow);
  const img = new Img(FONT.charsPerRow * FONT.cellWidth, rows * FONT.cellHeight);
  [...FONT.chars].forEach((ch, i) => {
    const g = GLYPHS[ch];
    if (!g) throw new Error(`No glyph for ${ch}`);
    const x = (i % FONT.charsPerRow) * FONT.cellWidth;
    const y = Math.floor(i / FONT.charsPerRow) * FONT.cellHeight + (FONT.cellHeight - g.length);
    img.pattern(x, y, g, { '#': 0xffffff }); // white so it can be tinted in-game
  });
  return img;
}

const outputs: Array<[string, () => Img]> = [
  ['public/assets/tiles/tiles.png', drawTileset],
  ['public/assets/sprites/car.png', drawCar],
  ['public/assets/sprites/ev.png', drawEv],
  ['public/assets/sprites/firmbil.png', () => drawFirmVan(false)],
  ['public/assets/sprites/firmbil-broken.png', () => drawFirmVan(true)],
  ...CAR_MODELS.filter((m) => m.sprite !== 'car').map((m): [string, () => Img] => [`public/assets/sprites/${m.sprite}.png`, () => drawCarModel(m)]),
  ['public/assets/sprites/bike.png', drawBike],
  ['public/assets/sprites/bus.png', drawBus],
  ['public/assets/sprites/epa.png', drawEpa],
  ['public/assets/sprites/scooter.png', drawScooter],
  ['public/assets/sprites/boat.png', drawBoat],
  ['public/assets/sprites/tram-cab.png', () => drawTramSection(true)],
  ['public/assets/sprites/tram-mid.png', () => drawTramSection(false)],
  ['public/assets/sprites/people.png', drawPeople],
  ['public/assets/sprites/story-people.png', drawStoryPeople],
  ['public/assets/sprites/cacti.png', drawCacti],
  ['public/assets/sprites/story-paper.png', drawStoryPaper],
  ['public/assets/sprites/story-gullolle.png', drawGullOlle],
  ['public/assets/sprites/story-icons.png', drawStoryIcons],
  ['public/assets/sprites/kaktusbed.png', drawKaktusBed],
  ['public/assets/sprites/kids.png', drawKids],
  ['public/assets/sprites/dogs.png', drawDogs],
  ['public/assets/sprites/cyclists.png', drawCyclists],
  ['public/' + FONT.path, drawFont],
  ['public/assets/sprites/street-lamp.png', drawStreetLamp],
  ['public/assets/sprites/signs.png', drawSigns],
  ['public/assets/lights/round.png', () => drawRoundLight(128)],
  ['public/assets/lights/small.png', () => drawRoundLight(24)],
  ['public/assets/lights/cone.png', drawConeLight],
];

for (const [rel, draw] of outputs) {
  const file = resolve(ROOT, rel);
  if (existsSync(file) && !(force && (!only || rel.includes(only)))) {
    console.log(`skip  ${rel} (exists; --force to overwrite)`);
    continue;
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, draw().toPNG());
  console.log(`wrote ${rel}`);
}
