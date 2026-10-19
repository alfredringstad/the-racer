import { STORY_LOOKS, type StoryLook } from '../game/people-sheet';
import type { Character } from './text';

/** The sprite look of each named character: a row of the `story-people` sheet. */
export const LOOK_OF: Record<Character, StoryLook> = {
  MICKE: 'micke',
  STEFAN: 'stefan',
  VIKTOR: 'viktor',
  ANNA: 'anna',
  ERIC: 'eric',
};

export const lookIndex = (look: StoryLook) => STORY_LOOKS.indexOf(look);
