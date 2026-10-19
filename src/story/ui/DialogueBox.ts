import Phaser from 'phaser';
import { FONT, fontSafe } from '../../game/font';
import { PALETTE } from '../../game/palette';
import type { Choice, DialogueLine, Speaker } from '../text';
import { paginate, wrapText } from '../wrap';
import type { Modal } from './modal';

const DEPTH = 122; // above the letterbox bars (119)
const MARGIN = 4;
const BOX_H = 56;
const PAD = 6;
const LINES = 4;
const CHARS_PER_TICK = 1;
const TICK_MS = 28;

/** Bottom-of-screen dialogue panel: a name tag, typewriter text, pages, and a two-or-three option choice. */
export class DialogueBox implements Modal {
  private box: Phaser.GameObjects.Container;
  private name: Phaser.GameObjects.BitmapText;
  private nameBg: Phaser.GameObjects.Image;
  private body: Phaser.GameObjects.BitmapText;
  private more: Phaser.GameObjects.BitmapText;
  private cols: number;
  private pages: { who?: Speaker; phone?: boolean; setFlag?: string; narration?: boolean; lines: string[] }[] = [];
  private border!: Phaser.GameObjects.Image;
  private rules: Phaser.GameObjects.Image[] = [];
  private innerW = 0;
  /** Set by the director: the name tag text for a speaker, and where a line's `setFlag` goes. */
  nameOf: (who: Speaker) => string = (who) => who;
  onFlag: (flag: string) => void = () => {};
  private page = 0;
  private shown = 0;
  private full = '';
  private timer?: Phaser.Time.TimerEvent;
  private onDone?: () => void;
  private options: string[] = [];
  private picked = 0;
  private onPick?: (i: number) => void;
  active = false;
  /** Where the box is on screen (top edge, px), tweened as it slides in and out; `sync` turns it into a container position. */
  private pos = { y: 0 };

  constructor(private scene: Phaser.Scene) {
    const { width, height } = scene.scale;
    const w = width - MARGIN * 2;
    this.cols = Math.floor((w - PAD * 2) / FONT.cellWidth);
    this.innerW = w - PAD * 2;
    const border = (this.border = scene.add.image(0, 0, 'px').setOrigin(0).setDisplaySize(w, BOX_H).setTint(PALETTE.uiText));
    const fill = scene.add.image(1, 1, 'px').setOrigin(0).setDisplaySize(w - 2, BOX_H - 2).setTint(PALETTE.uiBg);
    // Two short rules, top and bottom: they make the box read as a caption when it is narration.
    this.rules = [4, BOX_H - 5].map((y) => scene.add.image(Math.round(w / 2 - 14), y, 'px').setOrigin(0).setDisplaySize(28, 1).setTint(PALETTE.slateDark).setVisible(false));
    this.nameBg = scene.add.image(PAD - 2, -8, 'px').setOrigin(0).setTint(PALETTE.uiAccent);
    // The 3x5 glyphs sit on the bottom five rows of their 7-row cell: a text y of -8 puts them on rows -6..-2 of a tag covering -8..0, two px of tag above and below.
    this.name = scene.add.bitmapText(PAD, -8, FONT.key, '').setTint(PALETTE.ink);
    this.body = scene.add.bitmapText(PAD, PAD + 2, FONT.key, '').setTint(PALETTE.uiText).setLineSpacing(1);
    this.more = scene.add.bitmapText(w - 12, BOX_H - 10, FONT.key, '>').setTint(PALETTE.uiAccent);
    this.pos.y = height + 2;
    this.box = scene.add.container(MARGIN, height + 2, [border, fill, ...this.rules, this.nameBg, this.name, this.body, this.more]).setScrollFactor(0).setDepth(DEPTH).setVisible(false);
    scene.time.addEvent({ delay: 450, loop: true, callback: () => this.more.setAlpha(this.more.alpha > 0.5 ? 0.2 : 1) });
  }

  say(lines: DialogueLine[], done: () => void) {
    this.pages = [];
    for (const l of lines) {
      paginate(wrapText(fontSafe(l.text), this.cols), LINES).forEach((lines, i) => this.pages.push({ who: l.who, phone: l.phone, setFlag: i === 0 ? l.setFlag : undefined, narration: !l.who, lines }));
    }
    this.options = [];
    this.onPick = undefined;
    this.onDone = done;
    this.page = -1;
    this.open();
    this.nextPage();
  }

  choose(choice: Choice, done: (picked: number) => void) {
    const prompt = paginate(wrapText(fontSafe(choice.prompt), this.cols), 2)[0];
    this.pages = [{ lines: prompt }];
    this.options = choice.options.map((o) => fontSafe(o.text));
    this.picked = 0;
    this.onPick = done;
    this.onDone = undefined;
    this.page = -1;
    this.open();
    this.nextPage();
  }

  private open() {
    this.active = true;
    this.box.setVisible(true);
    this.scene.tweens.killTweensOf(this.pos);
    this.scene.tweens.add({ targets: this.pos, y: this.scene.scale.height - BOX_H - MARGIN, duration: 140, ease: 'Quad.Out', onUpdate: () => this.sync() });
  }

  private close(then: () => void) {
    this.timer?.remove();
    this.active = false;
    this.scene.tweens.killTweensOf(this.pos);
    this.scene.tweens.add({ targets: this.pos, y: this.scene.scale.height + 2, duration: 120, ease: 'Quad.In', onUpdate: () => this.sync(), onComplete: () => { this.box.setVisible(false); then(); } });
  }

  private nextPage() {
    this.page++;
    const p = this.pages[this.page];
    if (p.setFlag) this.onFlag(p.setFlag);
    if (p.who) {
      const label = fontSafe(this.nameOf(p.who) + (p.phone ? ' (TEL)' : ''));
      this.name.setText(label);
      const w = label.length * FONT.cellWidth + 3; // the text is 1 px narrower than its cells; 2 px of tag each side
      this.nameBg.setDisplaySize(w, 9).setVisible(true);
      this.name.setVisible(true);
    } else {
      this.nameBg.setVisible(false);
      this.name.setVisible(false);
    }
    // Spoken lines: bright box, name tag, left-aligned white text. Narration (what he feels and sees): a quiet blue-grey caption, centred, no name.
    const narration = !!p.narration;
    this.border.setTint(narration ? PALETTE.slateDark : PALETTE.uiText);
    this.body.setTint(narration ? PALETTE.slateLight : PALETTE.uiText);
    for (const r of this.rules) r.setVisible(narration);
    const widest = Math.max(...p.lines.map((l) => l.length));
    if (narration) {
      this.body.setX(PAD + Math.floor((this.innerW - widest * FONT.cellWidth) / 2));
      this.full = p.lines.map((l) => ' '.repeat(Math.floor((widest - l.length) / 2)) + l).join('\n');
    } else {
      this.body.setX(PAD);
      this.full = p.lines.join('\n');
    }
    this.shown = 0;
    this.more.setVisible(false);
    this.timer?.remove();
    this.timer = this.scene.time.addEvent({ delay: TICK_MS, loop: true, callback: () => this.tick() });
    this.tick();
  }

  private tick() {
    this.shown = Math.min(this.full.length, this.shown + CHARS_PER_TICK);
    this.render();
    if (this.shown >= this.full.length) this.timer?.remove();
  }

  private get finishedTyping() {
    return this.shown >= this.full.length;
  }

  private render() {
    let text = this.full.slice(0, this.shown);
    if (this.finishedTyping && this.options.length) {
      text += '\n' + this.options.map((o, i) => `${i === this.picked ? '>' : ' '} ${o}`).join('\n');
    }
    this.body.setText(text);
    this.more.setVisible(this.finishedTyping && !this.options.length);
  }

  confirm() {
    if (!this.active) return;
    if (!this.finishedTyping) {
      this.shown = this.full.length;
      this.timer?.remove();
      this.render();
      return;
    }
    if (this.page < this.pages.length - 1) return this.nextPage();
    if (this.options.length) {
      const pick = this.onPick;
      const i = this.picked;
      this.options = [];
      this.close(() => pick?.(i));
    } else {
      const done = this.onDone;
      this.close(() => done?.());
    }
  }

  move(dir: -1 | 1) {
    if (!this.active || !this.options.length || !this.finishedTyping || this.page < this.pages.length - 1) return;
    this.picked = (this.picked + dir + this.options.length) % this.options.length;
    this.render();
  }

  /**
   * Places the box on screen whatever the camera zoom is: screen-fixed objects are scaled about the middle of the view by the zoom,
   * so the box is scaled the other way and moved to where that puts it at the right spot. Called every frame.
   */
  sync() {
    const z = this.scene.cameras.main.zoom;
    const { width, height } = this.scene.scale;
    this.box.setScale(1 / z);
    this.box.setPosition((MARGIN - width / 2) / z + width / 2, (this.pos.y - height / 2) / z + height / 2);
  }

  hide() {
    this.timer?.remove();
    this.active = false;
    this.box.setVisible(false);
  }
}
