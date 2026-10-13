import Phaser from 'phaser';
import { GLYPHS, fontSafe } from './font';
import { PALETTE, hex, type PaletteKey } from './palette';
import { TILE_SIZE } from './tiles';
import { prop, type TiledMap } from './TrackMap';

interface Sign {
  x: number;
  y: number;
  /** Width of the storefront run the sign hangs over, px. */
  width: number;
  text: string;
  facade: string;
}

/** Board and letter colours by kind of storefront. */
const LOOK: Record<string, { board: PaletteKey; text: PaletteKey }> = {
  restaurant: { board: 'awningRed', text: 'uiText' },
  cafe: { board: 'woodDark', text: 'gold' },
  bar: { board: 'ink', text: 'gold' },
  shop: { board: 'awningBlue', text: 'uiText' },
};
const GLYPH_W = 3;
/** Letters are 5 rows tall; Å, Ä and Ö have their dots in two more rows above, so a board with one of them is taller. */
const GLYPH_H = 5;
const ACCENTED_H = 7;
/** Signs sit with the address plates, just above the building-edge canvases (0.3) and under everything that moves. */
const DEPTH = 0.35;

/**
 * Signs over storefronts from the map's `shopsigns` layer: a small board across the awning with what the place is in Swedish
 * (CAFÉ, FRISÖR...), drawn per chunk into a canvas with the pixel font's glyphs. The text is a kind label, not the shop's name.
 */
export class ShopSigns {
  private readonly signs: Sign[] = [];

  constructor(map: TiledMap) {
    for (const o of map.layers.find((l) => l.name === 'shopsigns')?.objects ?? []) {
      const text = prop<string>(o.properties, 'text');
      if (text) this.signs.push({ x: o.x, y: o.y, width: o.width || TILE_SIZE, text: fontSafe(text), facade: prop<string>(o.properties, 'facade') ?? 'shop' });
    }
  }

  drawChunk(scene: Phaser.Scene, key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    const here = this.signs.filter((s) => s.x >= x0 && s.x < x0 + w && s.y >= y0 && s.y < y0 + h);
    if (!here.length) return undefined;
    const tex = scene.textures.createCanvas(key, w, h)!;
    const ctx = tex.context;
    for (const s of here) {
      const look = LOOK[s.facade] ?? LOOK.shop;
      const tall = [...s.text].some((ch) => (GLYPHS[ch] ?? []).length > GLYPH_H);
      const rows = tall ? ACCENTED_H : GLYPH_H;
      let boardW = s.text.length * (GLYPH_W + 1) + 1;
      if (boardW > s.width) boardW = s.width; // too long for the run (cannot happen with the label table): clipped, not spilled over the next building
      const left = s.x - x0 + Math.round((s.width - boardW) / 2);
      const top = s.y - y0;
      ctx.fillStyle = hex(PALETTE.ink);
      ctx.fillRect(left, top, boardW, rows + 2);
      ctx.fillStyle = hex(PALETTE[look.board]);
      ctx.fillRect(left + 1, top + 1, boardW - 2, rows);
      ctx.fillStyle = hex(PALETTE[look.text]);
      [...s.text].forEach((ch, i) => {
        const glyph = GLYPHS[ch] ?? GLYPHS['?'];
        const gx0 = left + 1 + i * (GLYPH_W + 1);
        if (gx0 + GLYPH_W > left + boardW - 1) return;
        // A plain letter sits on the bottom five rows, so accented ones line up with it.
        const offset = rows - glyph.length;
        glyph.forEach((row, gy) => [...row].forEach((cell, gx) => cell === '#' && ctx.fillRect(gx0 + gx, top + 1 + offset + gy, 1, 1)));
      });
    }
    tex.refresh();
    return scene.add.image(x0, y0, key).setOrigin(0).setDepth(DEPTH);
  }
}
