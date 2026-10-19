/**
 * The Kaktusplanteringen in Karl Johans park: a half-moon flowerbed (OSM way 93314170, landuse=flowerbed) with a horseshoe border,
 * drawn as one sprite (scripts/lib/cacti.ts) and placed by the game (Landmarks). Shared by the generator and the game.
 */
export const BED = {
  key: 'kaktusbed',
  width: 140,
  height: 78,
  /** The sprite's point that sits on the bed's anchor: the middle of its flat north edge. */
  anchorX: 70,
  anchorY: 4,
  /** That point on the map (the middle of the OSM outline's straight north edge). */
  lat: 58.5942155,
  lon: 16.1845489,
} as const;
