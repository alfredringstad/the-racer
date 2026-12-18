// Cosy GBC/Pokémon-ish palette. Everything placeholder-drawn uses these colours,
// so swapping a value here and re-running `npm run gen-placeholders -- --force`
// recolours the whole game.
import type { RoofTintName, WallTintName } from './tiles';

export const PALETTE = {
  ink: 0x2b2a3a,
  shadow: 0x4a4658,

  asphalt: 0x6b6d7a,
  asphaltDark: 0x5a5b68,
  gravel: 0xcdbf9f, // unpaved paths and roads
  gravelDark: 0xa99a7a,
  gravelLight: 0xe2d6bb,
  bikeLane: 0x7d6a74, // asphalt with a warm tint
  bikeLaneDark: 0x6b5963,
  curb: 0xd9d2bf,
  lane: 0xf2d16b,

  cobble: 0x9a978f,
  cobbleDark: 0x77746d,
  cobbleLight: 0xb8b4aa,

  footway: 0xc9b390, // small setts of paved footways, warmer and darker than the paving
  footwayDark: 0x8f7d62,
  footwayLight: 0xd9c6a4,
  paving: 0xe2d8bf,
  pavingDark: 0xcabfa4,

  grass: 0x8cc068,
  grassDark: 0x6fa352,
  grassLight: 0xa9d784,

  tree: 0x3f7d4a,
  treeDark: 0x2d5c3a,
  treeLight: 0x5c9e5a,
  linden: 0x6fa24a,
  lindenDark: 0x4a7f3c,
  lindenLight: 0x9bc860,
  trunk: 0x7a5136,

  water: 0x5aa6c8,
  waterLight: 0x8ccbe0,
  waterDark: 0x3f86a8,

  roof: 0xc8604d,
  roofDark: 0xa54a3c,
  roofLight: 0xe07e66,
  wall: 0xefe3c8,
  wallDark: 0xd2c3a3,
  window: 0x4a6a8a,

  // building styles
  copper: 0x6fb59a, // church roofs (oxidised copper)
  copperDark: 0x4f8f7a,
  copperLight: 0x9ed4bd,
  slate: 0x7c8aa5, // civic roofs
  slateDark: 0x5d6a84,
  slateLight: 0x9eabc4,
  tin: 0x9a8f86, // industrial roofs
  tinDark: 0x7a6f68,
  tinLight: 0xb7ada3,
  flat: 0xc9c6c0, // commercial flat roofs
  flatDark: 0xaaa7a1,
  plaster: 0xe6bd4c, // Strykjärnet / Strykbrädan: yellow plaster walls
  plasterDark: 0xc79c36,
  plasterLight: 0xf3d77c,
  blackRoof: 0x34333f, // ... and their black roofs
  blackRoofDark: 0x24232d,
  blackRoofLight: 0x504f60,
  brutalist: 0xb3aa9b, // Stadsbiblioteket: board-marked concrete
  brutalistDark: 0x8d8478,
  brutalistLight: 0xcfc7b8,
  ribbedRoof: 0x5d574f, // ... and its dark ribbed cladding
  ribbedRoofDark: 0x403c37,
  ribbedRoofLight: 0x827a6e,
  stone: 0xc4beb2,
  stoneDark: 0x948e84,
  brick: 0xa5523f,
  brickDark: 0x7f3c2f,
  wood: 0x6b4a33,
  woodDark: 0x4e3524,
  gold: 0xf2c14e,
  stained: 0xb86fb0,
  awningRed: 0xd9534f,
  awningGreen: 0x5f9e6e,
  awningBlue: 0x4f7fbf,
  lamp: 0xffe9a8,
  signBlue: 0x2f5d9e,
  paint: 0xf1eee4, // road markings
  rail: 0xd2d5dc, // tram rails (steel)
  railDark: 0x55566a,
  sleeper: 0x7a6250,
  ballast: 0xa7a19a,
  concrete: 0xd6d3cc, // platforms
  concreteDark: 0xb8b4ab,

  // Kaktusplanteringen: succulents and cacti (sampled by eye from the city's aerial photo of the bed).
  cactusDark: 0x2f5d3a,
  cactusSage: 0x8bb08a,
  cactusLime: 0xc9d98a,
  cactusBlue: 0x6f9aa0,
  cactusBlueLight: 0x9fc4c2,
  cactusOchre: 0xd9a441,
  cactusRust: 0xb8742f,
  cactusLilac: 0x9a89aa,
  cactusPink: 0xe58fa0,

  carBody: 0xe04a4a,
  policeBlue: 0x2a4f9e, // police uniforms, car roofs and the cordon tape
  policeWhite: 0xeceae4,
  carDark: 0xa8323a,
  carGlass: 0x9fd3e8,
  tailLight: 0xb5232b, // tail lamps on the NPC cars (not recoloured with the paint)
  vanWhite: 0xece8dc, // the fixed cargo box of a truck
  vanWhiteDark: 0xc7c2b3,
  busBody: 0xe8893a, // folkabuss orange
  busDark: 0xb8682c,
  // Norrköping tram livery, sampled from a photo of a Flexity Classic on line 2
  // (commons.wikimedia.org/wiki/File:Flexity_Classic_Norrköping.jpg, Espen Franck-Nielsen, CC BY 4.0).
  tramYellow: 0xecae2f,
  tramYellowDark: 0xc98a22,
  tramGreen: 0x2a8278,
  tramGreenDark: 0x0e6158,

  // people
  skinLight: 0xf2c9a1,
  skinMid: 0xc68b5e,
  skinDark: 0x8a5a3a,
  tyre: 0x2b2a3a,

  uiBg: 0x2b2a3a,
  uiText: 0xf4ecd8,
  uiAccent: 0xf2d16b,

  sky: 0xe0f0d0,

  // Swedish road signs and signal heads (gen-placeholders `drawSigns`)
  signRed: 0xd23c35,
  signWhite: 0xf6f3ea,
  signYellow: 0xf2c52e,
  signalGreen: 0x3fbf5a,
  signalOffRed: 0x4a2a2c,
  signalOffYellow: 0x4f4a2a,
  signalOffGreen: 0x2a4a33,

  // Night (Lighting.ts): the ambient multiplied over the world, and the light colours added on top of it
  nightAmbient: 0x3a4374,
  lampLight: 0xffd9a0,
  lampGlow: 0xffc870,
  shopLight: 0xffcf8a,
  windowLight: 0xffe0a8,
  glowWhite: 0xfff4d6, // headlights, a boat's stern light
  glowRed: 0xff3a2e, // tail lights, port light, red signal
  glowYellow: 0xffcf3a,
  glowGreen: 0x3aff7a, // starboard light, green signal
  glowAmber: 0xff8a2e,
  floodlight: 0xe8f4ff,
  beaconBlue: 0x6fa8ff, // police car roof lamps
  beaconRed: 0xff5a4a,
} as const;

/** Wall colours of the building tints (see WALL_TINTS in tiles.ts): plaster and brick colours of Swedish town houses. */
export const WALL_TINT_COLOURS: Record<WallTintName, { base: number; dark: number }> = {
  cream: { base: PALETTE.wall, dark: PALETTE.wallDark },
  yellow: { base: 0xf0d98a, dark: 0xcfb768 },
  ochre: { base: 0xd9a04c, dark: 0xb67f32 },
  white: { base: 0xf7f4ee, dark: 0xd6d1c6 },
  salmon: { base: 0xe2a496, dark: 0xc08577 },
  falu: { base: 0xa4413a, dark: 0x7f322c },
  brick: { base: 0xb86a50, dark: 0x93503b },
  grey: { base: 0xbfbfba, dark: 0x9b9b96 },
  sage: { base: 0xb3c8a0, dark: 0x91a781 },
};

/** Roof colours of the building tints (see ROOF_TINTS in tiles.ts); `default` is each style's own roof. */
export const ROOF_TINT_COLOURS: Record<Exclude<RoofTintName, 'default'>, { base: number; dark: number; light: number }> = {
  black: { base: PALETTE.blackRoof, dark: PALETTE.blackRoofDark, light: PALETTE.blackRoofLight },
  grey: { base: 0x8b8e96, dark: 0x6c6f78, light: 0xa9acb3 },
  brown: { base: 0x7d5b47, dark: 0x5f4333, light: 0x9a755c },
  copper: { base: PALETTE.copper, dark: PALETTE.copperDark, light: PALETTE.copperLight },
  tile: { base: PALETTE.roof, dark: PALETTE.roofDark, light: PALETTE.roofLight },
};

export type PaletteKey = keyof typeof PALETTE;

/** Paint jobs of the parked cars: body and darker cabin/roof colour. The hatchback's own red is the first. */
export const CAR_PAINTS: readonly { body: number; dark: number }[] = [
  { body: PALETTE.carBody, dark: PALETTE.carDark },
  { body: 0x4f7fc4, dark: 0x395f9b },
  { body: 0xe8e4da, dark: 0xbdb8aa },
  { body: 0x4a4a58, dark: 0x34343f },
  { body: 0x9ea2ac, dark: 0x7b7f8a },
  { body: 0x3f8a64, dark: 0x2d6a4b },
  { body: 0xe2b64a, dark: 0xb88f33 },
  { body: 0x2f3a5c, dark: 0x1f2740 },
  { body: 0xb9b3a0, dark: 0x948e7c },
];

/** The budfirma's van paint: the yellow of the CAR_PAINTS list. */
export const FIRM_PAINT = CAR_PAINTS[6];

export const hex = (c: number) => '#' + c.toString(16).padStart(6, '0');
