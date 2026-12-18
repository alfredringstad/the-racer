/**
 * Draw order of the world (docs/rendering-redesign.md, step 3). The ground lies flat below 5 (baked or live). Everything that stands
 * up (the player, NPC cars, trams, cyclists, people, parked cars, trees, lamps, signs, flagpoles, story characters) is in one band
 * and sorted by where it touches the ground: the further south its foot, the later it is drawn. There are no other per-object
 * depths for things with height, so nothing is sorted against the player only: use `standDepth` for anything new that stands up.
 */
export const SKID_DEPTH = 5;
/** Every drop shadow: under everything that stands, over the ground. */
export const SHADOW_DEPTH = 6;
/** Speech bubbles and honks, over the band. */
export const BUBBLE_DEPTH = 12;

/** The depth of something standing with its foot at `footY` px. The map is ~10 400 px tall, so the band stays within 10–10.2. */
export const standDepth = (footY: number) => 10 + footY * 1e-5;
