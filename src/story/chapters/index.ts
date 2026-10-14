import type { Mission } from '../missions';
import { DEMO } from './demo';

/** Every mission in the game, in story order. Chapters add their missions here as they are built. */
export const MISSIONS: readonly Mission[] = [...DEMO];

/** The mission a new story game starts with. */
export const FIRST_MISSION = 'demo';
