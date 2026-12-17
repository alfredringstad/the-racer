import Phaser from 'phaser';
import { FONT, fontSafe } from '../../game/font';
import { PALETTE } from '../../game/palette';
import type { OrderList } from '../text';
import type { Modal } from './modal';

const DEPTH = 123; // above the letterbox bars (119) and cards (120)

export interface ListOptions {
  /** How many stops are done: their boxes are ticked. */
  checked?: number;
  /** Tick the last of the done stops with a pop (just delivered) and point at the next one; the list then stays up long enough to read it. */
  tick?: boolean;
  /** Called when the tick lands, for a sound. */
  onTick?: () => void;
}

/** Seconds a delivery list holds before it can be closed, so the next stop gets read. */
const READ_MS = 1700;

/** A clipboard with the day's delivery order: the title, a highlighted driver line, and the stops with check boxes. */
export class DeliveryList {
  open(scene: Phaser.Scene, list: OrderList, done: () => void, opts: ListOptions = {}): Modal {
    const checked = opts.checked ?? 0;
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

    const popped: Phaser.GameObjects.Graphics[] = [];
    const marked: Phaser.GameObjects.GameObject[] = [];
    list.rows.forEach((row, i) => {
      const ry = y + 50 + i * 16;
      const done = i < checked;
      const next = i === checked && (opts.tick || checked > 0);
      const label = `${i + 1}. ${row}`;
      box(x + 12, ry, 9, 9, PALETTE.ink);
      box(x + 13, ry + 1, 7, 7, PALETTE.uiText);
      if (next) marked.push(box(x + 26, ry - 1, label.length * FONT.cellWidth + 4, 9, PALETTE.uiAccent));
      text(x + 28, ry, label, 1, done ? PALETTE.stone : next ? PALETTE.ink : PALETTE.woodDark);
      if (done) {
        box(x + 27, ry + 3, label.length * FONT.cellWidth + 2, 1, PALETTE.stone); // struck through
        // A green tick, drawn round its own middle so it can pop.
        const g = scene.add.graphics().setScrollFactor(0).setDepth(DEPTH + 4);
        g.fillStyle(PALETTE.awningGreen, 1);
        for (const [tx, ty] of [[-3, 0], [-2, 1], [-1, 2], [0, 1], [1, 0], [2, -1], [3, -2]]) g.fillRect(tx, ty - 1, 1, 3);
        g.setPosition(x + 16.5, ry + 4);
        objs.push(g);
        if (opts.tick && i === checked - 1) popped.push(g);
      }
    });
    if (opts.tick && checked >= list.rows.length) {
      const all = text(x + 28, y + h - 24, 'ALLA LEVERERADE', 1, PALETTE.awningGreen);
      marked.push(all);
    }
    const hint = text(x + w - 10 - 5 * FONT.cellWidth, y + h - 12, 'ENTER', 1, PALETTE.woodDark);
    if (!opts.tick) scene.tweens.add({ targets: hint, alpha: 0.3, duration: 500, yoyo: true, repeat: -1 });

    // Everything fades in. A fresh list blinks the driver's name once so it catches the eye; after a delivery the new tick pops
    // in, then the next stop blinks, and ENTER only shows once there has been time to read it.
    for (const o of objs) (o as Phaser.GameObjects.Image).setAlpha((o as Phaser.GameObjects.Image).alpha * 0);
    scene.tweens.add({ targets: dim, alpha: 0.7, duration: 250 });
    for (const o of objs) if (o !== dim && !(o === hint && opts.tick)) scene.tweens.add({ targets: o, alpha: 1, duration: 250 });
    let ready = true;
    if (opts.tick) {
      ready = false;
      for (const g of popped) {
        g.setAlpha(0).setScale(0);
        scene.tweens.add({ targets: g, alpha: 1, scale: 1, delay: 500, duration: 280, ease: 'Back.Out', onStart: () => opts.onTick?.() });
      }
      scene.tweens.add({ targets: marked, alpha: 0.25, delay: 1000, duration: 170, yoyo: true, repeat: 2 });
      hint.setAlpha(0);
      scene.time.delayedCall(READ_MS, () => {
        ready = true;
        scene.tweens.add({ targets: hint, alpha: 1, duration: 150, onComplete: () => scene.tweens.add({ targets: hint, alpha: 0.3, duration: 500, yoyo: true, repeat: -1 }) });
      });
    } else scene.tweens.add({ targets: [marker, name], alpha: 0.2, delay: 700, duration: 160, yoyo: true, repeat: 2 });

    let leaving = false;
    return {
      move: () => {},
      dispose: () => {
        scene.tweens.killTweensOf(objs);
        for (const o of objs) o.destroy();
      },
      confirm: () => {
        if (leaving || !ready) return;
        leaving = true;
        scene.tweens.add({ targets: objs, alpha: 0, duration: 200, onComplete: () => { for (const o of objs) o.destroy(); done(); } });
      },
    };
  }
}
