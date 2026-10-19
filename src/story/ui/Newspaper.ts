import Phaser from 'phaser';
import { FONT, fontSafe } from '../../game/font';
import { PALETTE } from '../../game/palette';
import { wrapText } from '../wrap';
import type { PaperIssue } from '../text';
import type { Modal } from './modal';

const DEPTH = 123; // above the letterbox bars (119) and cards (120)
export const PAPER_NAME = 'NORRKÖPINGSPOSTEN';

/** The day's paper as a full-screen overlay: masthead, date, headlines with a short text each. */
export class Newspaper {
  open(scene: Phaser.Scene, issue: PaperIssue, done: () => void): Modal {
    const { width, height } = scene.scale;
    const objs: Phaser.GameObjects.GameObject[] = [];
    const add = <T extends Phaser.GameObjects.GameObject>(o: T) => (objs.push(o), o);
    const dim = add(scene.add.image(0, 0, 'px').setOrigin(0).setDisplaySize(width, height).setTint(PALETTE.ink).setAlpha(0.7).setScrollFactor(0).setDepth(DEPTH));
    const px = 14;
    const pw = width - px * 2;
    const ph = height - 24;
    add(scene.add.image(px, 12, 'px').setOrigin(0).setDisplaySize(pw, ph).setTint(PALETTE.uiText).setScrollFactor(0).setDepth(DEPTH + 1));
    const text = (x: number, y: number, s: string, scale: number, colour: number) =>
      add(scene.add.bitmapText(x, y, FONT.key, s).setScale(scale).setTint(colour).setScrollFactor(0).setDepth(DEPTH + 2));

    const name = fontSafe(PAPER_NAME);
    text(Math.round((width - name.length * FONT.cellWidth * 2) / 2), 16, name, 2, PALETTE.ink);
    add(scene.add.image(px + 6, 34, 'px').setOrigin(0).setDisplaySize(pw - 12, 1).setTint(PALETTE.ink).setScrollFactor(0).setDepth(DEPTH + 2));
    text(px + 6, 37, fontSafe(issue.date), 1, PALETTE.ink);

    let y = 50;
    const colsBig = Math.floor((pw - 12) / (FONT.cellWidth * 2));
    const colsSmall = Math.floor((pw - 12) / FONT.cellWidth);
    for (const h of issue.headlines) {
      const title = wrapText(fontSafe(h.title), colsBig).join('\n');
      const t = text(px + 6, y, title, 2, PALETTE.ink);
      y += t.height * 2 + 4;
      const body = wrapText(fontSafe(h.body), colsSmall).join('\n');
      const b = text(px + 6, y, body, 1, PALETTE.woodDark);
      y += b.height + 10;
    }
    const hint = text(width - px - 6 - 5 * FONT.cellWidth, height - 22, 'ENTER', 1, PALETTE.woodDark);
    scene.tweens.add({ targets: hint, alpha: 0.3, duration: 500, yoyo: true, repeat: -1 });

    for (const o of objs) (o as Phaser.GameObjects.Image).setAlpha((o as Phaser.GameObjects.Image).alpha * 0);
    scene.tweens.add({ targets: dim, alpha: 0.7, duration: 250 });
    for (const o of objs) if (o !== dim) scene.tweens.add({ targets: o, alpha: 1, duration: 250 });

    let leaving = false;
    return {
      move: () => {},
      dispose: () => {
        scene.tweens.killTweensOf(objs);
        for (const o of objs) o.destroy();
      },
      confirm: () => {
        if (leaving) return;
        leaving = true;
        scene.tweens.add({ targets: objs, alpha: 0, duration: 200, onComplete: () => { for (const o of objs) o.destroy(); done(); } });
      },
    };
  }
}
