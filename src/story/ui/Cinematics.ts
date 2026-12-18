import Phaser from 'phaser';
import { FONT, fontSafe } from '../../game/font';
import type { Car } from '../../game/Car';
import { PALETTE } from '../../game/palette';
import { wrapText } from '../wrap';
import type { Modal } from './modal';

const DEPTH = 120;
const BAR_H = 26;

/** Letterbox bars, fades, full-screen text cards and scripted camera looks. None of them touch the game world. */
export class Cinematics {
  private top: Phaser.GameObjects.Image;
  private bottom: Phaser.GameObjects.Image;
  /** Full-screen black that fades in and out. A camera fade would also cover the cards and dialogue, which sit above this. */
  private veil: Phaser.GameObjects.Image;

  constructor(
    private scene: Phaser.Scene,
    /** Follow target and its settings, restored after a look. */
    private follow: { target: Car; lerp: number },
  ) {
    const { width, height } = scene.scale;
    this.top = scene.add.image(0, -BAR_H, 'px').setOrigin(0).setDisplaySize(width, BAR_H).setTint(PALETTE.ink).setScrollFactor(0).setDepth(DEPTH - 1);
    this.veil = scene.add.image(0, 0, 'px').setOrigin(0).setDisplaySize(width, height).setTint(PALETTE.ink).setScrollFactor(0).setDepth(DEPTH - 2).setAlpha(0);
    this.bottom = scene.add.image(0, height, 'px').setOrigin(0).setDisplaySize(width, BAR_H).setTint(PALETTE.ink).setScrollFactor(0).setDepth(DEPTH - 1);
  }

  bars(on: boolean, done: () => void) {
    const { height } = this.scene.scale;
    this.scene.tweens.add({ targets: this.top, y: on ? 0 : -BAR_H, duration: 300, ease: 'Sine.InOut' });
    this.scene.tweens.add({ targets: this.bottom, y: on ? height - BAR_H : height, duration: 300, ease: 'Sine.InOut', onComplete: () => done() });
  }

  fade(dir: 'out' | 'in', ms: number, done: () => void) {
    const alpha = dir === 'out' ? 1 : 0;
    this.scene.tweens.killTweensOf(this.veil);
    if (ms <= 1) {
      this.veil.setAlpha(alpha);
      return done();
    }
    this.scene.tweens.add({ targets: this.veil, alpha, duration: ms, onComplete: () => done() });
  }

  /** Pans the camera to a spot, holds, and comes back to the player. */
  look(at: { x: number; y: number }, holdSeconds: number, done: () => void) {
    this.focus(at, 900, () => this.scene.time.delayedCall(holdSeconds * 1000, () => this.refollow(done)));
  }

  /** Detaches the camera from the player and moves it to a spot (at once when `ms` is 0). */
  focus(at: { x: number; y: number }, ms: number, done: () => void) {
    const cam = this.scene.cameras.main;
    cam.stopFollow();
    if (ms <= 0) {
      cam.centerOn(at.x, at.y);
      return done();
    }
    cam.once(Phaser.Cameras.Scene2D.Events.PAN_COMPLETE, () => done());
    // Phaser 4's pan wants an easing function, not a name string.
    cam.pan(at.x, at.y, ms, Phaser.Math.Easing.Sine.InOut, true);
  }

  /** Makes the camera follow a sprite (smoothly, `lerp` per frame) instead of the player's vehicle. */
  track(sprite: Phaser.GameObjects.Image, lerp: number) {
    this.scene.cameras.main.startFollow(sprite, true, lerp, lerp);
  }

  /** Zooms the camera about its middle (at once when `ms` is 0). Screen-fixed objects are scaled with it, so the HUD is hidden meanwhile. */
  zoom(to: number, ms: number, done: () => void) {
    const cam = this.scene.cameras.main;
    if (ms <= 0) {
      cam.setZoom(to);
      return done();
    }
    cam.once(Phaser.Cameras.Scene2D.Events.ZOOM_COMPLETE, () => done());
    cam.zoomTo(to, ms, Phaser.Math.Easing.Sine.InOut, true);
  }

  /** Pans back to the player's vehicle and hands the camera back to it. */
  refollow(done: () => void) {
    const cam = this.scene.cameras.main;
    const me = this.follow.target;
    cam.once(Phaser.Cameras.Scene2D.Events.PAN_COMPLETE, () => {
      cam.startFollow(me, true, this.follow.lerp, this.follow.lerp);
      done();
    });
    cam.pan(me.x, me.y, 700, Phaser.Math.Easing.Sine.InOut, true);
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
      dispose: () => {
        this.scene.tweens.killTweensOf([back, label]);
        back.destroy();
        label.destroy();
      },
      confirm: () => {
        if (!ready || leaving) return;
        leaving = true;
        this.scene.tweens.add({ targets: [back, label], alpha: 0, duration: 350, onComplete: () => { back.destroy(); label.destroy(); done(); } });
      },
    };
  }
}
