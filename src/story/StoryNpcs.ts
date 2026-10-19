import Phaser from 'phaser';
import { sheetFrame, STORY_PEOPLE } from '../game/people-sheet';
import { LOOK_OF, lookIndex } from './characters';
import type { Character } from './text';

export type NpcPose = 'stand' | 'prone';

interface Npc {
  sprite: Phaser.GameObjects.Image;
  look: number;
  pose: NpcPose;
}

const DEPTH = 9.8; // above the pavement and people, below the vehicles

/** The named characters standing about in the world during a scene: static sprites that can lie down, get up and vanish. */
export class StoryNpcs {
  private npcs = new Map<Character, Npc>();

  constructor(private scene: Phaser.Scene) {}

  position(id: Character) {
    const n = this.npcs.get(id);
    return n && { x: n.sprite.x, y: n.sprite.y };
  }

  spawn(id: Character, at: { x: number; y: number }, pose: NpcPose) {
    this.remove(id, () => {}, true);
    const look = lookIndex(LOOK_OF[id]);
    const sprite = this.scene.add.image(Math.round(at.x), Math.round(at.y), STORY_PEOPLE.key).setOrigin(0.5, 1).setDepth(DEPTH);
    const npc: Npc = { sprite, look, pose };
    this.npcs.set(id, npc);
    this.apply(npc);
  }

  /** Lying face down shows the back view turned on its side, feet at the spot; standing faces the camera. */
  private apply(n: Npc) {
    n.sprite.setFrame(sheetFrame(n.look, n.pose === 'prone' ? 'up' : 'down', 0));
    n.sprite.setRotation(n.pose === 'prone' ? Math.PI / 2 : 0);
  }

  setPose(id: Character, pose: NpcPose, done: () => void) {
    const n = this.npcs.get(id);
    if (!n) return done();
    if (n.pose === 'prone' && pose === 'stand') return this.getUp(n, done);
    n.pose = pose;
    this.apply(n);
    done();
  }

  /** Stirs, props himself up, and stands: the body pivots up from the feet in two stages with a pause between. */
  private getUp(n: Npc, done: () => void) {
    const s = n.sprite;
    this.scene.tweens.chain({
      targets: s,
      tweens: [
        { rotation: 1.2, duration: 700, ease: 'Sine.InOut' },
        { rotation: 1.2, duration: 500 },
        { rotation: 0.2, duration: 600, ease: 'Sine.InOut' },
        { rotation: 0, duration: 250, ease: 'Sine.Out' },
      ],
      onComplete: () => {
        n.pose = 'stand';
        this.apply(n);
        done();
      },
    });
  }

  remove(id: Character, done: () => void, instant = false) {
    const n = this.npcs.get(id);
    if (!n) return done();
    this.npcs.delete(id);
    if (instant) {
      n.sprite.destroy();
      return done();
    }
    this.scene.tweens.add({ targets: n.sprite, alpha: 0, duration: 500, onComplete: () => { n.sprite.destroy(); done(); } });
  }

  clear() {
    for (const id of [...this.npcs.keys()]) this.remove(id, () => {}, true);
  }
}
