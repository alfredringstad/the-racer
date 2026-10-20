import Phaser from 'phaser';
import { FONT, fontSafe } from '../../game/font';
import { PALETTE } from '../../game/palette';
import type { Guidance } from '../Router';

const DEPTH = 98;
const EDGE = 12;
const RING_R = 14;

export interface ObjectiveView {
  /** Text under the arrow / in the bar. */
  text: string;
  /** Target in world pixels. */
  x: number;
  y: number;
  /** Place name, shown beside the distance. */
  place: string;
}

/** Objective bar at the bottom, a pulsing ring at the target, and an arrow on the screen edge while the target is off screen. */
export class ObjectiveHud {
  private bar: Phaser.GameObjects.Image;
  private goal: Phaser.GameObjects.BitmapText;
  private dist: Phaser.GameObjects.BitmapText;
  private arrow: Phaser.GameObjects.Graphics;
  private ring: Phaser.GameObjects.Graphics;
  private view?: ObjectiveView;
  /** The GPS line above the goal bar: an arrow for the next manoeuvre, the instruction and the distance to it. */
  private guideBar: Phaser.GameObjects.Image;
  private guideText: Phaser.GameObjects.BitmapText;
  private guideIcon: Phaser.GameObjects.Graphics;
  private frame: Phaser.GameObjects.Graphics;
  private guidance?: Guidance;

  constructor(
    private scene: Phaser.Scene,
    /** Metres per map pixel. */
    private metresPerPx: number,
  ) {
    const { height } = scene.scale;
    this.bar = scene.add.image(0, height - 18, 'px').setOrigin(0).setTint(PALETTE.uiBg).setAlpha(0.8).setScrollFactor(0).setDepth(DEPTH).setVisible(false);
    this.goal = scene.add.bitmapText(0, height - 18, FONT.key, '').setTint(PALETTE.uiAccent).setScrollFactor(0).setDepth(DEPTH + 1);
    this.dist = scene.add.bitmapText(0, height - 18, FONT.key, '').setTint(PALETTE.uiText).setScrollFactor(0).setDepth(DEPTH + 1);
    this.guideBar = scene.add.image(0, height - 28, 'px').setOrigin(0).setTint(PALETTE.signBlue).setAlpha(0.92).setScrollFactor(0).setDepth(DEPTH).setVisible(false);
    this.guideText = scene.add.bitmapText(0, height - 18, FONT.key, '').setTint(PALETTE.uiText).setScrollFactor(0).setDepth(DEPTH + 1).setVisible(false);
    this.frame = scene.add.graphics().setScrollFactor(0).setDepth(DEPTH + 2);
    this.guideIcon = scene.add.graphics().setScrollFactor(0).setDepth(DEPTH + 1);
    this.arrow = scene.add.graphics().setScrollFactor(0).setDepth(DEPTH + 1);
    this.ring = scene.add.graphics().setDepth(15);
  }

  /** The latest GPS instruction (undefined = none, e.g. no goal). */
  setGuidance(g: Guidance | undefined) {
    this.guidance = g;
  }

  set(view: ObjectiveView | undefined) {
    this.view = view;
    const on = !!view;
    this.bar.setVisible(on);
    this.goal.setVisible(on);
    this.dist.setVisible(on);
    if (!on) {
      this.arrow.clear();
      this.ring.clear();
      return;
    }
    this.goal.setText(fontSafe(view!.text));
  }

  /** Hides the bar and arrow while a modal is up, without forgetting the objective. */
  update(time: number, player: { x: number; y: number }, hidden: boolean) {
    const v = this.view;
    this.arrow.clear();
    this.ring.clear();
    this.guideIcon.clear();
    this.frame.clear();
    if (!v) {
      this.guideBar.setVisible(false);
      this.guideText.setVisible(false);
      return;
    }
    this.bar.setVisible(!hidden);
    this.goal.setVisible(!hidden);
    this.dist.setVisible(!hidden);
    const { width, height } = this.scene.scale;
    const cam = this.scene.cameras.main;
    const metres = Math.round(Math.hypot(v.x - player.x, v.y - player.y) * this.metresPerPx);
    this.dist.setText(fontSafe(`${metres} M`));
    this.layoutPanel(hidden);

    const pulse = 0.5 + 0.5 * Math.sin(time / 260);
    const sx = v.x - cam.worldView.x;
    const sy = v.y - cam.worldView.y;
    const onScreen = sx > EDGE && sx < width - EDGE && sy > EDGE && sy < height - EDGE;
    if (onScreen) {
      this.ring.lineStyle(2, PALETTE.uiAccent, 0.9);
      this.ring.strokeCircle(Math.round(v.x), Math.round(v.y), RING_R + pulse * 3);
      this.ring.fillStyle(PALETTE.uiAccent, 0.25 + pulse * 0.2);
      this.ring.fillCircle(Math.round(v.x), Math.round(v.y), RING_R - 4);
    } else if (!hidden) {
      // Arrow on the screen edge, pointing from the middle of the screen towards the target.
      const cx = width / 2;
      const cy = height / 2;
      const dx = sx - cx;
      const dy = sy - cy;
      const k = Math.min((cx - EDGE) / Math.abs(dx || 1e-6), (cy - EDGE - 12) / Math.abs(dy || 1e-6));
      const ax = Math.round(cx + dx * k);
      const ay = Math.round(cy + dy * k);
      const a = Math.atan2(dy, dx);
      const tip = 7 + pulse * 2;
      const pt = (r: number, off: number) => ({ x: ax + Math.cos(a + off) * r, y: ay + Math.sin(a + off) * r });
      const p0 = pt(tip, 0);
      const p1 = pt(6, 2.5);
      const p2 = pt(6, -2.5);
      this.arrow.fillStyle(PALETTE.ink, 1);
      this.arrow.fillTriangle(p0.x + 1, p0.y + 1, p1.x + 1, p1.y + 1, p2.x + 1, p2.y + 1);
      this.arrow.fillStyle(PALETTE.uiAccent, 1);
      this.arrow.fillTriangle(p0.x, p0.y, p1.x, p1.y, p2.x, p2.y);
    }
  }

  /**
   * The goal and the GPS instruction are one panel: the goal on top (a person takes shortcuts, so the target matters more than the
   * legal route), the instruction right under it, both the width of the wider of the two and in a common frame.
   */
  private layoutPanel(hidden: boolean) {
    const { width, height } = this.scene.scale;
    const g = hidden ? undefined : this.guidance;
    const goalW = this.goal.width + 6 + this.dist.width;
    let guideW = 0;
    if (g) {
      const dist = g.turn === 'arrive' ? '' : g.metres >= 1000 ? `  ${(g.metres / 1000).toFixed(1)} KM` : `  ${Math.max(10, Math.round(g.metres / 10) * 10)} M`;
      this.guideText.setText(fontSafe(g.text + dist));
      guideW = 11 + this.guideText.width; // icon cell, gap, text
    }
    const w = Math.max(goalW, guideW) + 4;
    const x0 = Math.round((width - w) / 2);
    const goalY = g ? height - 27 : height - 18;
    this.bar.setPosition(x0, goalY).setDisplaySize(w, 9);
    const gx = x0 + Math.round((w - goalW) / 2);
    this.goal.setPosition(gx, goalY);
    this.dist.setPosition(gx + this.goal.width + 6, goalY);
    this.guideBar.setVisible(!!g);
    this.guideText.setVisible(!!g);
    if (!g) return;
    const gy = height - 18;
    this.guideBar.setPosition(x0, gy).setDisplaySize(w, 9);
    const ix = x0 + Math.round((w - guideW) / 2);
    this.guideText.setPosition(ix + 11, gy);
    drawTurnIcon(this.guideIcon, ix + 3, gy + 4, g.turn);
    this.frame.lineStyle(1, PALETTE.uiAccent, 0.9);
    this.frame.strokeRect(x0 - 0.5, goalY - 0.5, w + 1, 19);
  }

  destroy() {
    for (const o of [this.bar, this.goal, this.dist, this.arrow, this.ring, this.guideBar, this.guideText, this.guideIcon, this.frame]) o.destroy();
  }
}

/** A 7 px pictogram of a manoeuvre, centred on (cx, cy): a stem with an arrow head bent left or right, straight up, a U, a ring or a flag. */
function drawTurnIcon(g: Phaser.GameObjects.Graphics, cx: number, cy: number, turn: Guidance['turn']) {
  g.fillStyle(PALETTE.uiText, 1);
  const px = (x: number, y: number, w = 1, h = 1) => g.fillRect(cx + x, cy + y, w, h);
  switch (turn) {
    case 'straight':
      px(0, -3); px(-1, -2, 3); px(-2, -1, 5); px(0, 0, 1, 4);
      break;
    case 'left':
    case 'right': {
      const d = turn === 'left' ? -1 : 1;
      px(0, 0, 1, 4); // stem up from below
      px(d === -1 ? -3 : 0, -1, 4, 1); // bend
      px(d * 3, -2, 1, 3); // head
      px(d * 4, -1);
      break;
    }
    case 'uturn':
      px(2, 3, 1, -5); px(-2, -3, 5, 1); px(-2, -2, 1, 3); px(-3, 0, 3, 1); px(-2, 1);
      break;
    case 'roundabout':
      px(-2, -3, 5, 1); px(-3, -2, 1, 5); px(3, -2, 1, 5); px(-2, 3, 5, 1); px(0, 4, 1, 2);
      break;
    case 'arrive':
      px(-2, -3, 1, 7); px(-1, -3, 4, 3); px(-1, -2, 3, 1, );
      break;
  }
}
