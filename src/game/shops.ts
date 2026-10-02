// Named shops along Drottninggatan. The street runs north–south, so the shop fronts face east or west and the 3/4
// view never shows them. Each shop is instead drawn as a decor strip along the roof edge facing the street: striped
// awning, then a sign board with an icon and an invented name (rotated 3×5 font). Shared by the map generator (placement), the tileset
// generator (art) and the game (night glow).

import type { PaletteKey } from './palette';
import { SHOP_SLOTS, SHOP_SPAN_MAX, T } from './tiles';

/** Sign symbols; the pixel art is in scripts/gen-placeholders.ts (`SHOP_ICONS`). */
export type ShopIcon = 'bowl' | 'teddy' | 'record' | 'martini' | 'cup' | 'plant' | 'shirt' | 'bean' | 'sushi' | 'candy' | 'dice' | 'burger' | 'bun' | 'dumbbell' | 'cupcake';

export interface ShopDef {
  /** Invented sign text; must be drawable with the pixel font (uppercase, ÅÄÖ allowed). Must fit next to the icon: about 8 characters for span 3, 12 for span 4. */
  name: string;
  /** Symbol shown before the name. */
  icon: ShopIcon;
  /** OSM node of the real shop this one stands in for: it decides where the front goes (the nearest roof edge) and what kind of shop it is. */
  osm: number;
  /** Which way the front looks: 'W' = street is west of the building (shop on the east side of the street), 'E' = street is east. */
  facing: 'W' | 'E';
  /** Tiles along the street (north to south). */
  span: 3 | 4;
  board: PaletteKey;
  text: PaletteKey;
  /** Second colour of the icon. */
  accent: PaletteKey;
  /** Two awning stripe colours. */
  awning: [PaletteKey, PaletteKey];
  /** Outdoor tables on the paving in front, if there is any. */
  tables?: boolean;
}

/**
 * Fictional shops, one per kind of real place along Drottninggatan (north to south; order = tileset slot). The comment
 * names the real shop each one stands in for.
 */
export const SHOPS: readonly ShopDef[] = [
  // Peking House, Chinese restaurant
  { name: 'WOK & ROLL', icon: 'bowl', osm: 1185240375, facing: 'E', span: 4, board: 'awningRed', text: 'gold', accent: 'uiText', awning: ['gold', 'awningRed'], tables: true },
  // Hobbyhörnan, toy shop
  { name: 'BYGGBJÖRNEN', icon: 'teddy', osm: 833710303, facing: 'E', span: 4, board: 'awningBlue', text: 'lane', accent: 'roofLight', awning: ['awningBlue', 'uiText'] },
  // Vaxkupan, record shop
  { name: 'VINYLVALPEN', icon: 'record', osm: 1126292049, facing: 'W', span: 4, board: 'stained', text: 'uiText', accent: 'lane', awning: ['stained', 'uiText'] },
  // Star Bar
  { name: 'FULLA FISKEN', icon: 'martini', osm: 1313912283, facing: 'E', span: 4, board: 'blackRoof', text: 'gold', accent: 'awningRed', awning: ['blackRoof', 'gold'], tables: true },
  // Teaterbaren, café by the theatre
  { name: 'DRAMA-LATTE', icon: 'cup', osm: 4280211293, facing: 'W', span: 4, board: 'brickDark', text: 'lamp', accent: 'uiText', awning: ['brick', 'wall'], tables: true },
  // Lagerhaus, homeware
  { name: 'PRYLBODEN', icon: 'plant', osm: 8039656011, facing: 'W', span: 4, board: 'slateDark', text: 'uiText', accent: 'awningGreen', awning: ['slate', 'uiText'] },
  // New Yorker, clothes
  { name: 'FASHIONISTAN', icon: 'shirt', osm: 8039656012, facing: 'W', span: 4, board: 'ink', text: 'uiText', accent: 'awningRed', awning: ['ink', 'awningRed'] },
  // Espresso House, coffee chain
  { name: 'BÖNBANKEN', icon: 'bean', osm: 4136463691, facing: 'E', span: 4, board: 'treeDark', text: 'wall', accent: 'trunk', awning: ['tree', 'wall'], tables: true },
  // Sushi Yama, sushi restaurant
  { name: 'FISKFEST', icon: 'sushi', osm: 2096504863, facing: 'W', span: 3, board: 'ink', text: 'uiText', accent: 'awningRed', awning: ['awningRed', 'ink'], tables: true },
  // Hemmakväll, sweets
  { name: 'SOCKERCHOCK', icon: 'candy', osm: 8039656015, facing: 'E', span: 4, board: 'roofLight', text: 'uiText', accent: 'awningBlue', awning: ['roofLight', 'uiText'] },
  // Lekia, toys and games
  { name: 'LEKPLATS', icon: 'dice', osm: 12542144197, facing: 'W', span: 3, board: 'gold', text: 'awningBlue', accent: 'awningRed', awning: ['awningBlue', 'gold'] },
  // McDonald's, burger chain
  { name: 'GREASY GUS', icon: 'burger', osm: 518943123, facing: 'E', span: 4, board: 'awningRed', text: 'gold', accent: 'awningGreen', awning: ['gold', 'awningRed'] },
  // Waynes Coffee, café and bakery
  { name: 'KANELSNURRAN', icon: 'bun', osm: 2341946793, facing: 'W', span: 4, board: 'woodDark', text: 'gold', accent: 'uiText', awning: ['wood', 'wall'], tables: true },
  // Stadium, sports clothing
  { name: 'SVETTBANDET', icon: 'dumbbell', osm: 4109188493, facing: 'W', span: 4, board: 'awningGreen', text: 'uiText', accent: 'gold', awning: ['ink', 'uiText'] },
  // Åby Konditori, pastry shop
  { name: 'BULLKUNGEN', icon: 'cupcake', osm: 1178048644, facing: 'E', span: 4, board: 'wall', text: 'woodDark', accent: 'awningRed', awning: ['awningGreen', 'uiText'], tables: true },
];

if (SHOPS.length > SHOP_SLOTS) throw new Error(`Too many shops: ${SHOPS.length} > ${SHOP_SLOTS}`);

/** Tile id of tile `part` (0 = northmost) of the shop in `slot`. */
export const shopTileId = (slot: number, part: number) => T.SHOP + slot * SHOP_SPAN_MAX + part;

/** Which shop (index into SHOPS) and part a decor tile id belongs to; undefined for other tiles or empty slots. */
export function shopOfTileId(id: number): { slot: number; part: number } | undefined {
  const i = id - T.SHOP;
  if (i < 0 || i >= SHOP_SLOTS * SHOP_SPAN_MAX) return undefined;
  const slot = Math.floor(i / SHOP_SPAN_MAX);
  const part = i % SHOP_SPAN_MAX;
  return slot < SHOPS.length && part < SHOPS[slot].span ? { slot, part } : undefined;
}
