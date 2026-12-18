import Phaser from 'phaser';
import { ADULTS, DOGS, sheetFrame, STORY_PEOPLE, type Facing } from '../game/people-sheet';
import { FONT } from '../game/font';
import { PALETTE } from '../game/palette';
import { fontSafe } from '../game/font';
import { LOOK_OF, lookIndex } from './characters';
import { wrapText } from './wrap';
import { BUBBLE_DEPTH, standDepth } from '../world/depth';

export type NpcPose = 'stand' | 'prone' | 'stumble';
export type ExtraKind = 'adult' | 'dog';

interface Entity {
  sprite: Phaser.GameObjects.Image;
  sheet: string;
  variant: number;
  pose: NpcPose;
  facing: Facing;
  flip: boolean;
  /** A dog on a lead: the id of whoever holds it. */
  leash?: string;
}

/** Dog leads: one Graphics for all, just under the standing band (like the crowd's). Characters are in the band (src/world/depth.ts). */
const LEASH_DEPTH = 9.9;
const PROP_DEPTH = 0.55; // flat on the ground, over the bed (0.5)
/** Pixels walked per step frame (walking / running). */
const STEP_PX = 4;

/**
 * The people and things a scene stands on the map: the named characters (Micke, Stefan...) and anonymous extras (a dog and its owner),
 * as static sprites that can lie down, get up, stumble, walk to a spot and bark, plus flat props on the ground (a newspaper).
 * Ids are free text; the named characters use their name.
 */
export class StoryNpcs {
  private entities = new Map<string, Entity>();
  private props = new Map<string, Phaser.GameObjects.Image>();
  private leashes: Phaser.GameObjects.Graphics;

  constructor(private scene: Phaser.Scene) {
    this.leashes = scene.add.graphics().setDepth(LEASH_DEPTH);
  }

  /** The sprite of someone, for the camera to follow. */
  sprite(id: string) {
    return this.entities.get(id)?.sprite;
  }

  position(id: string) {
    const e = this.entities.get(id);
    return e && { x: e.sprite.x, y: e.sprite.y };
  }

  /** A named character at a spot. */
  spawn(id: string, at: { x: number; y: number }, pose: NpcPose) {
    this.add(id, STORY_PEOPLE.key, lookIndex(LOOK_OF[id as keyof typeof LOOK_OF] ?? 'micke'), at, pose);
  }

  /** Someone anonymous: an adult from the crowd's sheet or a dog. */
  spawnExtra(id: string, kind: ExtraKind, variant: number, at: { x: number; y: number }, face?: 'left' | 'right', leash?: string) {
    this.add(id, kind === 'dog' ? DOGS.key : ADULTS.key, variant, at, 'stand');
    const e = this.entities.get(id)!;
    if (face) {
      e.facing = 'side';
      e.flip = face === 'left';
      this.apply(e);
    }
    e.leash = leash;
  }

  private add(id: string, sheet: string, variant: number, at: { x: number; y: number }, pose: NpcPose) {
    this.remove(id, () => {}, true);
    const sprite = this.scene.add.image(Math.round(at.x), Math.round(at.y), sheet).setOrigin(0.5, 1).setDepth(standDepth(Math.round(at.y)));
    const e: Entity = { sprite, sheet, variant, pose, facing: 'down', flip: false };
    this.entities.set(id, e);
    this.apply(e);
  }

  /** Lying face down shows the back view turned on its side, feet at the spot; standing shows the current facing. */
  private apply(e: Entity, frame = 0) {
    const lying = e.pose === 'prone';
    e.sprite.setFrame(sheetFrame(e.variant, lying ? 'up' : e.facing, frame));
    e.sprite.setFlipX(!lying && e.flip);
    e.sprite.setRotation(lying ? Math.PI / 2 : 0);
  }

  setPose(id: string, pose: NpcPose, done: () => void) {
    const e = this.entities.get(id);
    if (!e) return done();
    if (e.pose === 'prone' && pose === 'stand') return this.getUp(e, done);
    if (pose === 'stumble') return this.stumble(e, done);
    e.pose = pose;
    this.apply(e);
    done();
  }

  /** Stirs, props himself up, and stands: the body pivots up from the feet in stages with a pause between. */
  private getUp(e: Entity, done: () => void) {
    this.scene.tweens.chain({
      targets: e.sprite,
      tweens: [
        { rotation: 1.2, duration: 700, ease: 'Sine.InOut' },
        { rotation: 1.2, duration: 500 },
        { rotation: 0.2, duration: 600, ease: 'Sine.InOut' },
        { rotation: 0, duration: 250, ease: 'Sine.Out' },
      ],
      onComplete: () => {
        e.pose = 'stand';
        this.apply(e);
        done();
      },
    });
  }

  /** Trips over something: tips forward, hops, and catches himself. */
  private stumble(e: Entity, done: () => void) {
    const y = e.sprite.y;
    this.scene.tweens.chain({
      targets: e.sprite,
      tweens: [
        { rotation: 0.5, y: y - 2, duration: 140, ease: 'Quad.Out' },
        { rotation: -0.25, y, duration: 160, ease: 'Quad.In' },
        { rotation: 0.12, duration: 120 },
        { rotation: 0, duration: 120 },
      ],
      onComplete: () => {
        e.sprite.setPosition(e.sprite.x, y);
        done();
      },
    });
  }

  /** Walks (or runs, which is only quicker legs) in a straight line, turning to face the way, and calls `done` on arrival. */
  walk(id: string, to: { x: number; y: number }, ms: number, run: boolean, done: () => void) {
    const e = this.entities.get(id);
    if (!e) return done();
    const from = { x: e.sprite.x, y: e.sprite.y };
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dist = Math.hypot(dx, dy);
    e.pose = 'stand';
    e.facing = Math.abs(dx) > Math.abs(dy) ? 'side' : dy < 0 ? 'up' : 'down';
    e.flip = dx < 0;
    const step = run ? STEP_PX * 0.7 : STEP_PX;
    const state = { t: 0 };
    this.scene.tweens.add({
      targets: state,
      t: 1,
      duration: Math.max(1, ms),
      onUpdate: () => {
        e.sprite.setPosition(Math.round(from.x + dx * state.t), Math.round(from.y + dy * state.t));
        this.apply(e, 1 + (Math.floor((dist * state.t) / step) % 2));
      },
      onComplete: () => {
        this.apply(e, 0);
        done();
      },
    });
  }

  /** Sorts everyone into the standing band and draws the leads, a pixel line from the owner's hand to the dog's collar. Call every frame. */
  update() {
    for (const e of this.entities.values()) e.sprite.setDepth(standDepth(e.sprite.y));
    const g = this.leashes.clear().fillStyle(PALETTE.ink, 0.9);
    for (const dog of this.entities.values()) {
      const owner = dog.leash ? this.entities.get(dog.leash) : undefined;
      if (!owner) continue;
      const hx = Math.round(owner.sprite.x + (owner.facing === 'side' ? (owner.flip ? -3 : 3) : 3));
      const hy = Math.round(owner.sprite.y - 4);
      const cx = Math.round(dog.sprite.x + (dog.facing === 'side' ? (dog.flip ? -3 : 3) : 0));
      const cy = Math.round(dog.sprite.y - 3);
      // Bresenham, one pixel at a time for a crisp line.
      let x = hx;
      let y = hy;
      const dx = Math.abs(cx - hx);
      const dy = -Math.abs(cy - hy);
      const sx = hx < cx ? 1 : -1;
      const sy = hy < cy ? 1 : -1;
      let err = dx + dy;
      for (let i = 0; i < 400; i++) {
        g.fillRect(x, y, 1, 1);
        if (x === cx && y === cy) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x += sx; }
        if (e2 <= dx) { err += dx; y += sy; }
      }
    }
  }

  /**
   * A text bubble above the entity ("VOFF!"): wrapped to a few lines, kept inside the camera's view, held long enough to read, then
   * floating up and fading.
   */
  say(id: string, text: string) {
    const e = this.entities.get(id);
    if (!e) return;
    const label = wrapText(fontSafe(text), 20).join('\n');
    const t = this.scene.add.bitmapText(0, 0, FONT.key, label).setOrigin(0.5, 1).setCenterAlign().setTint(PALETTE.ink).setDepth(BUBBLE_DEPTH);
    const view = this.scene.cameras.main.worldView;
    const half = t.width / 2 + 2;
    t.setPosition(Math.round(Phaser.Math.Clamp(e.sprite.x, view.x + half, view.right - half)), Math.round(e.sprite.y) - e.sprite.height - 3);
    this.scene.tweens.add({ targets: t, y: t.y - 6, alpha: 0, delay: 500 + text.length * 55, duration: 650, onComplete: () => t.destroy() });
  }

  remove(id: string, done: () => void, instant = false) {
    const e = this.entities.get(id);
    if (!e) return done();
    this.entities.delete(id);
    this.scene.tweens.killTweensOf(e.sprite);
    if (instant) {
      e.sprite.destroy();
      return done();
    }
    this.scene.tweens.add({ targets: e.sprite, alpha: 0, duration: 400, onComplete: () => { e.sprite.destroy(); done(); } });
  }

  // --- props lying on the ground

  addProp(id: string, key: string, at: { x: number; y: number }) {
    this.removeProp(id);
    this.props.set(id, this.scene.add.image(Math.round(at.x), Math.round(at.y), key).setDepth(PROP_DEPTH));
  }

  removeProp(id: string) {
    this.props.get(id)?.destroy();
    this.props.delete(id);
  }

  clear() {
    for (const id of [...this.entities.keys()]) this.remove(id, () => {}, true);
    for (const id of [...this.props.keys()]) this.removeProp(id);
    this.leashes.clear();
  }
}
