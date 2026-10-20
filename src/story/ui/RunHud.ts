import Phaser from 'phaser';
import { FONT } from '../../game/font';
import { PALETTE } from '../../game/palette';

const DEPTH = 99;
const W = 64;
const SEGMENTS = 10;
const SEG_W = 4;

/**
 * The HUD of a timed delivery run, top centre: a countdown (blinking red at the end) over a health bar of the van. It takes the place of the
 * story clock while a run is on, in a darker, warmer panel so the screen reads as "action".
 */
export class RunHud {
  private panel: Phaser.GameObjects.Image;
  private rim: Phaser.GameObjects.Image;
  private time: Phaser.GameObjects.BitmapText;
  private label: Phaser.GameObjects.BitmapText;
  private bar: Phaser.GameObjects.Graphics;
  private all: Phaser.GameObjects.GameObject[];
  private shownHealth = 100;
  private flash = 0;

  constructor(scene: Phaser.Scene) {
    const x = Math.round((scene.scale.width - W) / 2);
    this.rim = scene.add.image(x - 1, 1, 'px').setOrigin(0).setDisplaySize(W + 2, 25).setTint(PALETTE.uiAccent);
    this.panel = scene.add.image(x, 2, 'px').setOrigin(0).setDisplaySize(W, 23).setTint(PALETTE.ink);
    this.time = scene.add.bitmapText(0, 3, FONT.key, '0:00').setScale(2).setTint(PALETTE.uiText);
    this.label = scene.add.bitmapText(x + 3, 18, FONT.key, 'BIL').setTint(PALETTE.uiText);
    this.bar = scene.add.graphics();
    this.all = [this.rim, this.panel, this.time, this.label, this.bar];
    for (const o of this.all) (o as Phaser.GameObjects.Image).setScrollFactor(0).setDepth(DEPTH).setVisible(false);
    this.time.setDepth(DEPTH + 1);
    this.label.setDepth(DEPTH + 1);
    this.bar.setDepth(DEPTH + 1);
    this.x = x;
  }
  private x: number;

  get visible() {
    return this.panel.visible;
  }

  show(on: boolean) {
    for (const o of this.all) (o as Phaser.GameObjects.Image).setVisible(on);
    if (on) this.shownHealth = 100;
  }

  /** `left` seconds on the clock, `health` 0..100. */
  update(dtMs: number, left: number, health: number) {
    if (!this.visible) return;
    const secs = Math.max(0, Math.ceil(left));
    this.time.setText(`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
    this.time.setX(Math.round(this.x + (W - this.time.width) / 2));
    this.flash += dtMs;
    const late = left <= 10;
    this.time.setTint(late && Math.floor(this.flash / 250) % 2 ? PALETTE.awningRed : late ? PALETTE.uiAccent : PALETTE.uiText);

    // The bar eases down so a hit is easy to see.
    this.shownHealth += (health - this.shownHealth) * Math.min(1, dtMs / 120);
    const lit = Math.ceil((this.shownHealth / 100) * SEGMENTS);
    const color = health > 60 ? PALETTE.treeLight : health > 30 ? PALETTE.uiAccent : PALETTE.awningRed;
    const blink = health <= 30 && Math.floor(this.flash / 200) % 2;
    this.bar.clear();
    for (let i = 0; i < SEGMENTS; i++) {
      this.bar.fillStyle(i < lit && !blink ? color : PALETTE.uiText, i < lit && !blink ? 1 : 0.2);
      this.bar.fillRect(this.x + 19 + i * SEG_W, 19, SEG_W - 1, 5);
    }
  }

  destroy() {
    for (const o of this.all) o.destroy();
  }
}
