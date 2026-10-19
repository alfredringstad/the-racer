import type { Mission } from '../missions';
import { CH1 } from './ch1';

/** Every mission in the game, in story order. Chapters add their missions here as they are built. */
export const MISSIONS: readonly Mission[] = [...CH1];

/** The mission a new story game starts with. */
export const FIRST_MISSION = 'ch1.wake';
