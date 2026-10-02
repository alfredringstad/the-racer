// Road sign contract shared by the map generator (scripts/) and the game: sign kinds and their
// frame in public/assets/sprites/signs.png (one row of SIGN_W × SIGN_H frames, front-facing,
// post at the bottom). Swedish designs.

export const SIGN_W = 14;
export const SIGN_H = 24;
/** Row of the post's foot within a frame; the sign's map point sits here. */
export const SIGN_FOOT_ROW = 21;

/** Speed limits that have their own sign frame (km/h). */
export const SPEED_LIMITS = [5, 10, 20, 30, 40, 50, 60, 70, 80] as const;

export const SIGN_KINDS = ['give_way', 'stop', 'oneway', 'no_entry', 'crossing'] as const;
export type SignKind = (typeof SIGN_KINDS)[number] | 'speed' | 'signal' | 'ped_signal';

/** Frame index for a sign; speed signs use their limit. Undefined if there's no frame for it. */
export function signFrame(kind: SignKind, value?: number): number | undefined {
  if (kind === 'signal') return SIGNAL_FRAME0 + (value ?? 0);
  if (kind === 'ped_signal') return PED_SIGNAL_FRAME0 + (value ?? 0);
  if (kind === 'speed') {
    const i = SPEED_LIMITS.indexOf(value as (typeof SPEED_LIMITS)[number]);
    return i < 0 ? undefined : i;
  }
  return SPEED_LIMITS.length + SIGN_KINDS.indexOf(kind);
}

/** Traffic signals take four frames after the other signs: red, yellow, green, red + yellow. */
export const SIGNAL_FRAME0 = SPEED_LIMITS.length + SIGN_KINDS.length;
/** Pedestrian signals (smaller heads) follow: red man, green man. */
export const PED_SIGNAL_FRAME0 = SIGNAL_FRAME0 + 4;
export const SIGN_FRAME_COUNT = PED_SIGNAL_FRAME0 + 2;

export type SignalState = 0 | 1 | 2 | 3;
export const SIGNAL_RED = 0;
export const SIGNAL_YELLOW = 1;
export const SIGNAL_GREEN = 2;
export const SIGNAL_RED_YELLOW = 3;

// One slot per signal group (approaches that go together, e.g. the two ends of a street), in turn:
// green → yellow → red, and the red + yellow warning (Swedish) in the last second before the next green.
// The rest of a slot is all-red, so the group before has cleared the junction.
const GREEN_S = 12;
const YELLOW_S = 3;
const CLEAR_S = 3;
export const SIGNAL_SLOT_S = GREEN_S + YELLOW_S + CLEAR_S;
const RED_YELLOW_S = 1;

/**
 * State of signal group `group` (0-based) of `groups` at a junction, `timeS` seconds in. `offsetS` shifts the
 * whole junction's cycle so neighbouring junctions don't switch in step.
 */
export function signalState(group: number, groups: number, offsetS: number, timeS: number): SignalState {
  const cycle = Math.max(2, groups) * SIGNAL_SLOT_S;
  const t = (((timeS + offsetS - group * SIGNAL_SLOT_S) % cycle) + cycle) % cycle; // seconds since this group's slot began
  if (t < GREEN_S) return SIGNAL_GREEN;
  if (t < GREEN_S + YELLOW_S) return SIGNAL_YELLOW;
  return t >= cycle - RED_YELLOW_S ? SIGNAL_RED_YELLOW : SIGNAL_RED;
}

/**
 * Pedestrian signal for the crossing that runs with signal group `group`: 1 = walk, 0 = don't walk. Walkers may
 * start during the first part of the group's green, and the rest of its green, yellow and all-red leave time to finish
 * crossing (a slow walker needs about 8 s for a wide road) before the cross traffic is released.
 */
export function pedestrianState(group: number, groups: number, offsetS: number, timeS: number): 0 | 1 {
  const cycle = Math.max(2, groups) * SIGNAL_SLOT_S;
  const t = (((timeS + offsetS - group * SIGNAL_SLOT_S) % cycle) + cycle) % cycle;
  return t < GREEN_S - 5 ? 1 : 0;
}
