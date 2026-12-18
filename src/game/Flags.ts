import Phaser from 'phaser';
import { PALETTE } from './palette';
import { FONT } from './font';

export type FlagKind = 'bug' | 'change';

/** What RaceScene knows about the moment a flag is dropped. */
export interface FlagContext {
  x: number;
  y: number;
  lat: number;
  lon: number;
  street?: string;
  surface: string;
  vehicle: string;
  headingDeg: number;
  speedKmh: number;
  night: boolean;
  zoom: number;
}

export interface SavedFlag extends FlagContext {
  n: number;
  id: string;
  at: string;
  kind: FlagKind;
  note?: string;
  status: 'open' | 'done';
  /** Short sha of the commit that fixed it, set together with status 'done'. */
  commit?: string;
}

/**
 * Dev-only "flag this spot" tool: F drops a flag at the car (position, context and a screenshot) and
 * Shift+F also asks for a note. Flags are saved by the Vite middleware to data/flags/, for us to go
 * through together later. Open flags are shown as pins in the world.
 */
export class Flags {
  private readonly pins: Phaser.GameObjects.Image[] = [];
  private dialog?: HTMLDivElement;

  constructor(private readonly scene: Phaser.Scene) {
    scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.destroy());
    void this.loadPins();
  }

  /** Saves a flag straight away, with no note. */
  quick(ctx: FlagContext) {
    this.capture((png) => void this.save(ctx, 'bug', '', png));
  }

  /** Takes the screenshot now, then pauses the game and asks for a note and kind. */
  withNote(ctx: FlagContext) {
    if (this.dialog) return;
    this.capture((png) => this.openDialog(ctx, png));
  }

  /** The canvas is only readable right after the frame is drawn. */
  private capture(done: (png: string) => void) {
    this.scene.game.events.once(Phaser.Core.Events.POST_RENDER, () => done(this.scene.game.canvas.toDataURL('image/png')));
  }

  private openDialog(ctx: FlagContext, png: string) {
    const scene = this.scene;
    scene.scene.pause();
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:50%;bottom:8%;transform:translateX(-50%);z-index:10;display:flex;gap:6px;padding:8px;background:#2b2a3a;border:2px solid #f2d16b;font:14px monospace;color:#fff';
    const kind = document.createElement('select');
    for (const k of ['bug', 'change'] as const) kind.add(new Option(k === 'bug' ? 'Bug' : 'Change here', k));
    const note = document.createElement('input');
    note.placeholder = 'Note (Enter saves, Esc cancels)';
    note.style.cssText = 'width:360px;font:inherit';
    box.append(kind, note);
    // Keep typing away from the game's key handlers (R, N, V ... and Phaser's preventDefault on SPACE).
    box.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') close(true);
      else if (e.key === 'Escape') close(false);
    });
    const close = (save: boolean) => {
      box.remove();
      this.dialog = undefined;
      scene.scene.resume();
      if (save) void this.save(ctx, kind.value as FlagKind, note.value.trim(), png);
    };
    document.body.append(box);
    this.dialog = box;
    note.focus();
  }

  private async save(ctx: FlagContext, kind: FlagKind, note: string, png: string) {
    const flag = { id: `flag-${Date.now().toString(36)}`, at: new Date().toISOString(), kind, ...(note ? { note } : {}), status: 'open', ...ctx };
    try {
      const res = await fetch('/__editor/flag', { method: 'POST', body: JSON.stringify({ flag, png }) });
      if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error ?? res.statusText);
      const { n } = (await res.json()) as { n: number };
      this.toast(`FLAG #${n} SAVED`);
      this.addPin(ctx.x, ctx.y);
    } catch (e) {
      this.toast('FLAG FAILED');
      console.error('flag not saved', e);
    }
  }

  private toast(text: string) {
    const { width, height } = this.scene.scale;
    const t = this.scene.add.bitmapText(width / 2, height - 28, FONT.key, text).setOrigin(0.5).setTint(PALETTE.uiAccent).setScrollFactor(0).setDepth(110);
    this.scene.tweens.add({ targets: t, alpha: 0, delay: 1200, duration: 500, onComplete: () => t.destroy() });
  }

  private async loadPins() {
    try {
      const text = await (await fetch('/__editor/flags')).text();
      for (const line of text.split('\n').filter(Boolean)) {
        const f = JSON.parse(line) as SavedFlag;
        if (f.status === 'open') this.addPin(f.x, f.y);
      }
    } catch {
      /* no flags yet */
    }
  }

  private addPin(x: number, y: number) {
    this.pins.push(this.scene.add.image(Math.round(x), Math.round(y) - 4, 'px').setDisplaySize(3, 8).setTint(PALETTE.uiAccent).setDepth(21));
  }

  private destroy() {
    this.dialog?.remove();
    this.pins.length = 0;
  }
}
