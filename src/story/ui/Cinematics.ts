import Phaser from 'phaser';
import { FONT, fontSafe } from '../../game/font';
import type { Car } from '../../game/Car';
import { PALETTE } from '../../game/palette';
import { wrapText } from '../wrap';
import type { Modal } from './modal';

const DEPTH = 120;
const BAR_H = 26;
const FADE_COLOUR: [number, number, number] = [0x2b, 0x2a, 0x3a];

/** Letterbox bars, fades, full-screen text cards and scripted camera looks. None of them touch the game world. */
export class Cinematics {
  private top: Phaser.GameObjects.Image;
  private bottom: Phaser.GameObjects.Image;

  constructor(
    private scene: Phaser.Scene,
    /** Follow target and its settings, restored after a look. */
    private follow: { target: Car; lerp: number },
  ) {
    const { width, height } = scene.scale;
    this.top = scene.add.image(0, -BAR_H, 'px').setOrigin(0).setDisplaySize(width, BAR_H).setTint(PALETTE.ink).setScrollFactor(0).setDepth(DEPTH - 1);
    this.bottom = scene.add.image(0, height, 'px').setOrigin(0).setDisplaySize(width, BAR_H).setTint(PALETTE.ink).setScrollFactor(0).setDepth(DEPTH - 1);
  }

  bars(on: boolean, done: () => void) {
    const { height } = this.scene.scale;
    this.scene.tweens.add({ targets: this.top, y: on ? 0 : -BAR_H, duration: 300, ease: 'Sine.InOut' });
    this.scene.tweens.add({ targets: this.bottom, y: on ? height - BAR_H : height, duration: 300, ease: 'Sine.InOut', onComplete: () => done() });
  }

  fade(dir: 'out' | 'in', ms: number, done: () => void) {
    const cam = this.scene.cameras.main;
    cam.once(dir === 'out' ? Phaser.Cameras.Scene2D.Events.FADE_OUT_COMPLETE : Phaser.Cameras.Scene2D.Events.FADE_IN_COMPLETE, () => done());
    if (dir === 'out') cam.fadeOut(ms, ...FADE_COLOUR);
    else cam.fadeIn(ms, ...FADE_COLOUR);
  }

  /** Pans the camera to a spot, holds, and comes back to the player. */
  look(at: { x: number; y: number }, holdSeconds: number, done: () => void) {
    const cam = this.scene.cameras.main;
    const PAN_DONE = Phaser.Cameras.Scene2D.Events.PAN_COMPLETE;
    cam.stopFollow();
    cam.once(PAN_DONE, () => {
      this.scene.time.delayedCall(holdSeconds * 1000, () => {
        const me = this.follow.target;
        cam.once(PAN_DONE, () => {
          cam.startFollow(me, true, this.follow.lerp, this.follow.lerp);
          done();
        });
        cam.pan(me.x, me.y, 700, Phaser.Math.Easing.Sine.InOut, true);
      });
    });
    cam.pan(at.x, at.y, 900, Phaser.Math.Easing.Sine.InOut, true);
  }

  /** Black screen with centred text; any confirm key leaves it. The returned modal takes that key. */
  card(text: string, done: () => void): Modal {
    const { width, height } = this.scene.scale;
    const back = this.scene.add.image(0, 0, 'px').setOrigin(0).setDisplaySize(width, height).setTint(PALETTE.ink).setScrollFactor(0).setDepth(DEPTH).setAlpha(0);
    const lines = wrapText(fontSafe(text), Math.floor((width - 40) / FONT.cellWidth / 2));
    const label = this.scene.add.bitmapText(0, 0, FONT.key, lines.join('\n')).setScale(2).setTint(PALETTE.uiText).setCenterAlign().setScrollFactor(0).setDepth(DEPTH + 1).setAlpha(0);
    label.setPosition(Math.round((width - label.width) / 2), Math.round((height - label.height) / 2));
    this.scene.tweens.add({ targets: [back, label], alpha: 1, duration: 400 });
    let ready = false;
    let leaving = false;
    this.scene.time.delayedCall(700, () => (ready = true));
    return {
      move: () => {},
      confirm: () => {
        if (!ready || leaving) return;
        leaving = true;
        this.scene.tweens.add({ targets: [back, label], alpha: 0, duration: 350, onComplete: () => { back.destroy(); label.destroy(); done(); } });
      },
    };
  }
}
