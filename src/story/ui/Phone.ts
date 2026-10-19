import Phaser from 'phaser';
import { FONT, fontSafe } from '../../game/font';
import { PALETTE } from '../../game/palette';
import type { Modal } from './modal';

const DEPTH = 125;

/** A ringing phone at the top right with the caller's name; the confirm key answers it. */
export class Phone {
  private objs: Phaser.GameObjects.GameObject[] = [];

  /** `text` is shown under the phone ("STEFAN RINGER", "OKÄNT NUMMER"). */
  show(scene: Phaser.Scene, text: string, onAnswer: () => void): Modal {
    const { width } = scene.scale;
    const x = width - 34;
    const y = 18;
    const g = scene.add.graphics().setScrollFactor(0).setDepth(DEPTH);
    g.fillStyle(PALETTE.ink, 1).fillRoundedRect(-7, -12, 14, 24, 3);
    g.fillStyle(PALETTE.uiText, 1).fillRoundedRect(-6, -11, 12, 22, 2);
    g.fillStyle(PALETTE.signBlue, 1).fillRect(-4, -8, 8, 12);
    g.fillStyle(PALETTE.uiAccent, 1).fillRect(-2, -5, 4, 2).fillRect(-2, -1, 4, 2);
    g.fillStyle(PALETTE.ink, 1).fillRect(-2, 7, 4, 2);
    g.setPosition(x, y);
    const label = scene.add.bitmapText(0, 0, FONT.key, fontSafe(text)).setTint(PALETTE.uiText).setScrollFactor(0).setDepth(DEPTH);
    label.setPosition(Math.round(x - label.width / 2), y + 16);
    const bg = scene.add.image(label.x - 3, label.y - 2, 'px').setOrigin(0).setDisplaySize(label.width + 6, 11).setTint(PALETTE.uiBg).setAlpha(0.85).setScrollFactor(0).setDepth(DEPTH - 1);
    const hint = scene.add.bitmapText(0, 0, FONT.key, 'ENTER').setTint(PALETTE.uiAccent).setScrollFactor(0).setDepth(DEPTH);
    hint.setPosition(Math.round(x - hint.width / 2), y + 28);
    this.objs = [g, label, bg, hint];
    // The phone buzzes on its spot, and the hint blinks.
    scene.tweens.add({ targets: g, x: x + 1.5, duration: 55, yoyo: true, repeat: -1 });
    scene.tweens.add({ targets: hint, alpha: 0.2, duration: 450, yoyo: true, repeat: -1 });
    let answered = false;
    return {
      move: () => {},
      dispose: () => {
        scene.tweens.killTweensOf(this.objs);
        for (const o of this.objs) o.destroy();
        this.objs = [];
      },
      confirm: () => {
        if (answered) return;
        answered = true;
        scene.tweens.killTweensOf(this.objs);
        for (const o of this.objs) o.destroy();
        this.objs = [];
        onAnswer();
      },
    };
  }
}
