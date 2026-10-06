import Phaser from 'phaser';
import { GLYPHS } from './font';
import { PALETTE, hex } from './palette';
import { TILE_SIZE } from './tiles';
import { prop, type TiledMap } from './TrackMap';

interface Plate {
  x: number;
  y: number;
  /** Centre of the plate across its tile, px. */
  ax: number;
  text: string;
  street: string;
}

/** Glyph cell: 3 px wide, 1 px between letters; the plate adds a 1 px border. */
const GLYPH_W = 3;
const GLYPH_H = 5;
/** Plates sit just above the building-edge canvases (0.3) and under everything that moves. */
const DEPTH = 0.35;

/**
 * House-number plates from the map's `plates` layer: a small blue enamel sign with white digits on the street-level facade tile,
 * drawn per chunk into a canvas with the pixel font's glyphs (so it works for any number without tileset art).
 */
export class AddressPlates {
  private readonly plates: Plate[] = [];

  constructor(map: TiledMap) {
    for (const o of map.layers.find((l) => l.name === 'plates')?.objects ?? []) {
      const text = prop<string>(o.properties, 'text');
      if (text) this.plates.push({ x: o.x, y: o.y, ax: prop<number>(o.properties, 'ax') ?? TILE_SIZE / 2, text, street: prop<string>(o.properties, 'street') ?? '' });
    }
  }

  drawChunk(scene: Phaser.Scene, key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    const here = this.plates.filter((p) => p.x >= x0 && p.x < x0 + w && p.y >= y0 && p.y < y0 + h);
    if (!here.length) return undefined;
    const tex = scene.textures.createCanvas(key, w, h)!;
    const ctx = tex.context;
    for (const p of here) {
      const plateW = p.text.length * (GLYPH_W + 1) + 1; // glyphs, gaps between them, and the border
      const left = p.x - x0 + Math.max(0, Math.min(TILE_SIZE - plateW, Math.round(p.ax - plateW / 2)));
      const top = p.y - y0 + 1;
      ctx.fillStyle = hex(PALETTE.ink);
      ctx.fillRect(left, top, plateW, GLYPH_H + 2);
      ctx.fillStyle = hex(PALETTE.awningBlue);
      ctx.fillRect(left + 1, top + 1, plateW - 2, GLYPH_H);
      ctx.fillStyle = hex(PALETTE.uiText);
      [...p.text].forEach((ch, i) => {
        (GLYPHS[ch] ?? GLYPHS['?']).slice(0, GLYPH_H).forEach((row, gy) =>
          [...row].forEach((cell, gx) => cell === '#' && ctx.fillRect(left + 1 + i * (GLYPH_W + 1) + gx, top + 1 + gy, 1, 1)),
        );
      });
    }
    tex.refresh();
    return scene.add.image(x0, y0, key).setOrigin(0).setDepth(DEPTH);
  }
}
