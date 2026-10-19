import Phaser from 'phaser';
import { FONT, fontSafe } from '../../game/font';
import { PALETTE } from '../../game/palette';
import { wrapText } from '../wrap';
import type { Notice, PaperIssue } from '../text';
import type { Modal } from './modal';

const DEPTH = 123; // above the letterbox bars (119) and cards (120)
export const PAPER_NAME = 'NORRKÖPINGSPOSTEN';

// The front page, in screen px: a sheet with the masthead on top, a wide middle column for the headlines and a narrow column of
// small notices on each side.
const SHEET = { x: 6, y: 6, w: 372, h: 276 };
const LEFT = { x: 14, w: 70 };
const MAIN = { x: 92, w: 204 };
const RIGHT = { x: 304, w: 66 };
const BODY_TOP = 50;
const PICTURE_SCALE = 2;

/** The day's paper as a full-screen overlay laid out like a front page: masthead, headlines with a picture, notices at the sides. */
export class Newspaper {
  open(scene: Phaser.Scene, issue: PaperIssue, done: () => void): Modal {
    const { width, height } = scene.scale;
    const objs: Phaser.GameObjects.GameObject[] = [];
    const add = <T extends Phaser.GameObjects.GameObject>(o: T) => (objs.push(o), o);
    const dim = add(scene.add.image(0, 0, 'px').setOrigin(0).setDisplaySize(width, height).setTint(PALETTE.ink).setAlpha(0.7).setScrollFactor(0).setDepth(DEPTH));

    const box = (x: number, y: number, w: number, h: number, colour: number, alpha = 1) =>
      add(scene.add.image(x, y, 'px').setOrigin(0).setDisplaySize(w, h).setTint(colour).setAlpha(alpha).setScrollFactor(0).setDepth(DEPTH + 1));
    const text = (x: number, y: number, s: string, scale: number, colour: number) =>
      add(scene.add.bitmapText(x, y, FONT.key, s).setScale(scale).setTint(colour).setScrollFactor(0).setDepth(DEPTH + 2));
    /** Wraps to a column `w` px wide at `scale`, draws it, and returns the y below it. */
    const paragraph = (x: number, y: number, w: number, s: string, scale: number, colour: number) => {
      const lines = wrapText(fontSafe(s), Math.floor(w / (FONT.cellWidth * scale)));
      const t = text(x, y, lines.join('\n'), scale, colour);
      return y + t.height;
    };

    // The sheet, with a dark edge.
    box(SHEET.x - 1, SHEET.y - 1, SHEET.w + 2, SHEET.h + 2, PALETTE.ink);
    box(SHEET.x, SHEET.y, SHEET.w, SHEET.h, PALETTE.uiText);

    // Masthead: the name big between two small lines, a double rule, then the date and the weather.
    const name = fontSafe(PAPER_NAME);
    const nameW = name.length * FONT.cellWidth * 2 - 2;
    text(Math.round((width - nameW) / 2), 11, name, 2, PALETTE.ink);
    text(LEFT.x, 15, 'NR 241', 1, PALETTE.woodDark);
    const price = '20 KR';
    text(SHEET.x + SHEET.w - 8 - price.length * FONT.cellWidth, 15, price, 1, PALETTE.woodDark);
    box(LEFT.x, 29, SHEET.w - 16, 1, PALETTE.ink);
    box(LEFT.x, 31, SHEET.w - 16, 1, PALETTE.ink);
    text(LEFT.x, 35, fontSafe(issue.date), 1, PALETTE.ink);
    if (issue.weather) {
      const w = fontSafe(issue.weather);
      text(SHEET.x + SHEET.w - 8 - w.length * FONT.cellWidth, 35, w, 1, PALETTE.woodDark);
    }
    box(LEFT.x, 45, SHEET.w - 16, 1, PALETTE.ink);

    // The notices in the side columns, each a title over a short text, with a thin rule between.
    const notices = (col: { x: number; w: number }, list: Notice[] | undefined) => {
      let y = BODY_TOP;
      for (const n of list ?? []) {
        y = paragraph(col.x, y, col.w, n.title, 1, PALETTE.ink) + 1;
        y = paragraph(col.x, y, col.w, n.body, 1, PALETTE.woodDark) + 3;
        box(col.x, y, col.w, 1, PALETTE.stone);
        y += 5;
      }
    };
    notices(LEFT, issue.left);
    notices(RIGHT, issue.right);
    box(LEFT.x + LEFT.w + 3, BODY_TOP, 1, SHEET.y + SHEET.h - 12 - BODY_TOP, PALETTE.stone);
    box(RIGHT.x - 5, BODY_TOP, 1, SHEET.y + SHEET.h - 12 - BODY_TOP, PALETTE.stone);

    // The headlines in the middle: the first with its picture to the left of the text, the others below.
    let y = BODY_TOP;
    issue.headlines.forEach((h, i) => {
      y = paragraph(MAIN.x, y, MAIN.w, h.title, 2, PALETTE.ink) + 4;
      if (h.picture && scene.textures.exists(h.picture)) {
        const pic = add(scene.add.image(MAIN.x, y, h.picture).setOrigin(0).setScale(PICTURE_SCALE).setScrollFactor(0).setDepth(DEPTH + 2));
        const picW = pic.displayWidth;
        const textBottom = paragraph(MAIN.x + picW + 8, y, MAIN.w - picW - 8, h.body, 1, PALETTE.woodDark);
        let below = y + pic.displayHeight + 2;
        if (h.caption) below = paragraph(MAIN.x, below, picW, h.caption, 1, PALETTE.woodDark);
        y = Math.max(textBottom, below) + 9;
      } else {
        y = paragraph(MAIN.x, y, MAIN.w, h.body, 1, PALETTE.woodDark) + 9;
      }
      if (i < issue.headlines.length - 1) {
        box(MAIN.x, y - 5, MAIN.w, 1, PALETTE.stone);
        y += 2;
      }
    });

    const hint = text(SHEET.x + SHEET.w - 8 - 5 * FONT.cellWidth, SHEET.y + SHEET.h - 10, 'ENTER', 1, PALETTE.woodDark);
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
