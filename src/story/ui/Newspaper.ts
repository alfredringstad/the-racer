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
const MAIN = { x: 92, w: 198 };
const RIGHT = { x: 300, w: 72 };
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

    const BOTTOM = SHEET.y + SHEET.h - 10;
    const LINE = FONT.cellHeight + 1;
    /** Height of a wrapped paragraph at scale 1, without drawing it. */
    const heightOf = (w: number, s: string) => wrapText(fontSafe(s), Math.floor(w / FONT.cellWidth)).length * LINE - 1;
    /** A title in cream on dark strips, one per line (each strip 2 px taller than the letters, 1 px of strip either side of them). */
    const label = (x: number, y: number, w: number, s: string) => {
      let top = y;
      for (const line of wrapText(fontSafe(s), Math.floor((w - 2) / FONT.cellWidth))) {
        box(x, top, line.length * FONT.cellWidth + 1, 9, PALETTE.ink);
        text(x + 1, top, line, 1, PALETTE.uiText);
        top += 10;
      }
      return top - 1;
    };
    /** A notice: a little picture and a bold title on one line, the text under it. Returns the y below it. */
    const notice = (x: number, y: number, w: number, n: Notice) => {
      const boxed = !!n.boxed;
      const inset = boxed ? 3 : 0;
      let top = y + inset;
      const inline = n.icon !== undefined && n.title.length * FONT.cellWidth + 1 <= w - inset * 2 - 19;
      if (n.icon !== undefined) {
        add(scene.add.image(x + inset, top, 'story-icons', n.icon).setOrigin(0).setScrollFactor(0).setDepth(DEPTH + 2));
        if (inline) {
          label(x + inset + 19, top + 4, w - inset * 2 - 19, n.title);
          top += 18;
        } else {
          // A long title does not fit beside the picture: the picture alone on its line, the title in strips under it.
          top = label(x + inset, top + 18, w - inset * 2, n.title) + 3;
        }
      } else top = label(x + inset, top, w - inset * 2, n.title) + 3;
      const end = paragraph(x + inset, top, w - inset * 2, n.body, 1, PALETTE.woodDark);
      if (boxed) {
        const h = end + inset - y;
        for (const [bx, by, bw, bh] of [[x, y, w, 1], [x, y + h - 1, w, 1], [x, y, 1, h], [x + w - 1, y, 1, h]]) box(bx, by, bw, bh, PALETTE.ink);
        return y + h;
      }
      return end;
    };
    /** Whether a notice's height is known before drawing it, to pin it to the foot of its column. */
    const noticeHeight = (w: number, n: Notice) => (n.boxed ? 3 : 0) + (n.icon !== undefined ? (n.title.length * FONT.cellWidth + 1 <= w - (n.boxed ? 6 : 0) - 19 ? 18 : 18 + wrapText(fontSafe(n.title), Math.floor((w - (n.boxed ? 6 : 0) - 2) / FONT.cellWidth)).length * 10 + 2) : 12) + heightOf(w - (n.boxed ? 6 : 0), n.body) + (n.boxed ? 3 : 0);

    // The side columns: notices one under the other with a thin rule between, the last one in a frame or pinned to the foot.
    const column = (col: { x: number; w: number }, list: Notice[] | undefined, pinLast: boolean) => {
      const items = list ?? [];
      let y = BODY_TOP;
      items.forEach((n, i) => {
        if (pinLast && i === items.length - 1) {
          notice(col.x, BOTTOM - noticeHeight(col.w, n), col.w, n);
          return;
        }
        y = notice(col.x, y, col.w, n) + 4;
        box(col.x, y, col.w, 1, PALETTE.stone);
        y += 5;
      });
      return y;
    };
    const leftEnd = column(LEFT, issue.left, false);
    column(RIGHT, issue.right, true);
    box(LEFT.x + LEFT.w + 3, BODY_TOP, 1, BOTTOM - BODY_TOP, PALETTE.stone);
    box(RIGHT.x - 5, BODY_TOP, 1, BOTTOM - BODY_TOP, PALETTE.stone);

    // A small crossword pinned to the foot of the left column, if there is room for it.
    if (issue.crossword) {
      const cell = 9;
      const size = cell * 5 + 1;
      const top = BOTTOM - size;
      if (top > leftEnd + 10) {
        label(LEFT.x, top - 12, LEFT.w, 'Kryssa!');
        const blocked = new Set([1, 8, 12, 16, 23]);
        box(LEFT.x, top, size, size, PALETTE.ink);
        for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) if (!blocked.has(r * 5 + c)) box(LEFT.x + 1 + c * cell, top + 1 + r * cell, cell - 1, cell - 1, PALETTE.uiText);
        for (const [n, r, c] of [[1, 0, 0], [2, 0, 2], [3, 1, 1], [4, 2, 0], [5, 3, 2]]) text(LEFT.x + 2 + c * cell, top + 2 + r * cell, String(n), 1, PALETTE.woodDark);
      }
    }

    // The middle: the first headline big, with its picture on the left and the text beside it; the next headline, in bold, under that
    // text; then two notices along the foot.
    let y = BODY_TOP;
    const [first, ...others] = issue.headlines;
    let blockEnd = y;
    if (first) {
      y = paragraph(MAIN.x, y, MAIN.w, first.title, 2, PALETTE.ink) + 4;
      let pictureBottom = y;
      let textX = MAIN.x;
      let textW = MAIN.w;
      if (first.picture && scene.textures.exists(first.picture)) {
        const pic = add(scene.add.image(MAIN.x, y, first.picture).setOrigin(0).setScale(PICTURE_SCALE).setScrollFactor(0).setDepth(DEPTH + 2));
        pictureBottom = y + pic.displayHeight + 2;
        if (first.caption) pictureBottom = paragraph(MAIN.x, pictureBottom, pic.displayWidth, first.caption, 1, PALETTE.woodDark);
        textX = MAIN.x + pic.displayWidth + 8;
        textW = MAIN.w - pic.displayWidth - 8;
      }
      let ty = paragraph(textX, y, textW, first.body, 1, PALETTE.woodDark) + 6;
      for (const h of others) {
        ty = label(textX, ty, textW, h.title) + 3;
        ty = paragraph(textX, ty, textW, h.body, 1, PALETTE.woodDark) + 6;
      }
      blockEnd = Math.max(ty, pictureBottom);
    }
    const bottom = issue.bottom ?? [];
    if (bottom.length) {
      const gap = 8;
      const w = Math.floor((MAIN.w - gap * (bottom.length - 1)) / bottom.length);
      const top = Math.max(blockEnd, BODY_TOP) + 2;
      box(MAIN.x, top, MAIN.w, 1, PALETTE.ink);
      bottom.forEach((n, i) => {
        notice(MAIN.x + i * (w + gap), top + 5, w, n);
        if (i < bottom.length - 1) box(MAIN.x + (i + 1) * (w + gap) - gap / 2, top + 5, 1, BOTTOM - top - 5, PALETTE.stone);
      });
    }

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
