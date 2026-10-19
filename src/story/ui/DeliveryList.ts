import Phaser from 'phaser';
import { FONT, fontSafe } from '../../game/font';
import { PALETTE } from '../../game/palette';
import type { OrderList } from '../text';
import type { Modal } from './modal';

const DEPTH = 123; // above the letterbox bars (119) and cards (120)

/** A clipboard with the day's delivery order: the title, a highlighted driver line, and the stops with check boxes. */
export class DeliveryList {
  open(scene: Phaser.Scene, list: OrderList, done: () => void): Modal {
    const { width, height } = scene.scale;
    const objs: Phaser.GameObjects.GameObject[] = [];
    const add = <T extends Phaser.GameObjects.GameObject>(o: T) => (objs.push(o), o);
    const dim = add(scene.add.image(0, 0, 'px').setOrigin(0).setDisplaySize(width, height).setTint(PALETTE.ink).setAlpha(0.7).setScrollFactor(0).setDepth(DEPTH));
    const box = (x: number, y: number, w: number, h: number, colour: number) =>
      add(scene.add.image(x, y, 'px').setOrigin(0).setDisplaySize(w, h).setTint(colour).setScrollFactor(0).setDepth(DEPTH + 1));
    const text = (x: number, y: number, s: string, scale: number, colour: number) =>
      add(scene.add.bitmapText(x, y, FONT.key, fontSafe(s)).setScale(scale).setTint(colour).setScrollFactor(0).setDepth(DEPTH + 3));

    // The board, the paper on it, and the metal clip at the top.
    const w = 230;
    const h = 40 + list.rows.length * 16 + 38;
    const x = Math.round((width - w) / 2);
    const y = Math.round((height - h) / 2);
    box(x - 4, y - 4, w + 8, h + 8, PALETTE.woodDark);
    box(x, y, w, h, PALETTE.uiText);
    box(x + w / 2 - 14, y - 9, 28, 10, PALETTE.stoneDark);
    box(x + w / 2 - 10, y - 6, 20, 4, PALETTE.stone);

    text(x + 10, y + 10, list.title, 2, PALETTE.ink);
    // The driver line: the name on a gold marker, the thing to notice.
    const label = fontSafe(`${list.driverLabel}: `);
    text(x + 10, y + 30, label, 1, PALETTE.woodDark);
    const nameX = x + 10 + label.length * FONT.cellWidth;
    const nameW = list.driver.length * FONT.cellWidth + 3;
    const marker = box(nameX - 2, y + 28, nameW, 9, PALETTE.uiAccent);
    const name = text(nameX, y + 28, list.driver, 1, PALETTE.ink);
    box(x + 10, y + 42, w - 20, 1, PALETTE.ink);

    list.rows.forEach((row, i) => {
      const ry = y + 50 + i * 16;
      box(x + 12, ry, 9, 9, PALETTE.ink);
      box(x + 13, ry + 1, 7, 7, PALETTE.uiText);
      text(x + 28, ry, `${i + 1}. ${row}`, 1, PALETTE.woodDark);
    });
    const hint = text(x + w - 10 - 5 * FONT.cellWidth, y + h - 12, 'ENTER', 1, PALETTE.woodDark);
    scene.tweens.add({ targets: hint, alpha: 0.3, duration: 500, yoyo: true, repeat: -1 });

    // Everything fades in; the driver's name then blinks once so it catches the eye.
    for (const o of objs) (o as Phaser.GameObjects.Image).setAlpha((o as Phaser.GameObjects.Image).alpha * 0);
    scene.tweens.add({ targets: dim, alpha: 0.7, duration: 250 });
    for (const o of objs) if (o !== dim) scene.tweens.add({ targets: o, alpha: 1, duration: 250 });
    scene.tweens.add({ targets: [marker, name], alpha: 0.2, delay: 700, duration: 160, yoyo: true, repeat: 2 });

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
