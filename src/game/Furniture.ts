import Phaser from 'phaser';
import { PALETTE, hex } from './palette';
import { SegmentGrid } from './Barriers';
import { prop, type TiledMap } from './TrackMap';

interface Piece {
  kind: string;
  x: number;
  y: number;
  horizontal: boolean;
  length: number;
  backrest: boolean;
}

/** Half-length (px) of the solid capsule along the long side, and its radius, by kind. Missing kinds are walk-through (bike racks). */
const SOLID: Record<string, { half: number; r: number }> = {
  bench: { half: 2, r: 2 },
  bin: { half: 0, r: 2.5 },
  shelter: { half: 4, r: 3 },
  postbox: { half: 0, r: 3 },
  recycling: { half: 1.5, r: 3.5 },
  fountain: { half: 0, r: 4.5 },
  vending: { half: 0, r: 3 },
  charger: { half: 0, r: 3 },
  flagpole: { half: 0, r: 1.5 },
  busstop: { half: 0, r: 1.5 },
  picnic: { half: 2, r: 3 },
};
const DEPTH = 0.45;
const PAD = 12;

/**
 * Street furniture from the map's `furniture` layer (OSM benches, bins, shelters, bike racks, post boxes, recycling, fountains, vending
 * machines, chargers, flagpoles, picnic tables), drawn per chunk like the barriers and solid for everything sturdy.
 */
export class Furniture {
  private readonly pieces: Piece[] = [];
  private readonly solid = new SegmentGrid();

  constructor(map: TiledMap) {
    for (const o of map.layers.find((l) => l.name === 'furniture')?.objects ?? []) {
      const kind = prop<string>(o.properties, 'kind');
      if (!kind) continue;
      const piece: Piece = {
        kind,
        x: o.x,
        y: o.y,
        horizontal: prop<boolean>(o.properties, 'horizontal') ?? true,
        length: prop<number>(o.properties, 'length') ?? 0,
        backrest: prop<boolean>(o.properties, 'backrest') ?? true,
      };
      this.pieces.push(piece);
      const s = SOLID[kind];
      if (!s) continue;
      const along = piece.horizontal ? [s.half, 0] : [0, s.half];
      this.solid.add({ ax: o.x - along[0], ay: o.y - along[1], bx: o.x + along[0], by: o.y + along[1], r: s.r });
    }
  }

  solidAt(x: number, y: number): boolean {
    return this.solid.hit(x, y);
  }

  drawChunk(scene: Phaser.Scene, key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    const here = this.pieces.filter((p) => p.x > x0 - PAD && p.x < x0 + w + PAD && p.y > y0 - PAD && p.y < y0 + h + PAD);
    if (!here.length) return undefined;
    const tex = scene.textures.createCanvas(key, w, h)!;
    const ctx = tex.context;
    const px: Px = (x, y, colour, wd = 1, ht = 1, alpha = 1) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = hex(colour);
      ctx.fillRect(Math.round(x - x0), Math.round(y - y0), wd, ht);
    };
    for (const p of here) draw(p, px);
    ctx.globalAlpha = 1;
    tex.refresh();
    return scene.add.image(x0, y0, key).setOrigin(0).setDepth(DEPTH);
  }
}

type Px = (x: number, y: number, colour: number, w?: number, h?: number, alpha?: number) => void;

/** A drop shadow under a thing `w`×`h` px centred on (x, y), a pixel to the south-east. */
const shadow = (px: Px, x: number, y: number, w: number, h: number) => px(x - w / 2 + 1, y - h / 2 + 1, PALETTE.ink, w, h, 0.28);

function draw(p: Piece, px: Px) {
  const P = PALETTE;
  const x = Math.round(p.x);
  const y = Math.round(p.y);
  switch (p.kind) {
    case 'bench':
      if (p.horizontal) {
        shadow(px, x, y, 8, 4);
        px(x - 3, y - 3, p.backrest ? P.woodDark : P.wood, 7, p.backrest ? 2 : 1); // backrest on the north side
        px(x - 3, y - 1, P.wood, 7, 2); // seat
        px(x - 3, y + 1, P.ink, 1, 1);
        px(x + 3, y + 1, P.ink, 1, 1);
      } else {
        shadow(px, x, y, 4, 8);
        px(x - 3, y - 3, p.backrest ? P.woodDark : P.wood, p.backrest ? 2 : 1, 7);
        px(x - 1, y - 3, P.wood, 2, 7);
        px(x - 1, y + 3, P.ink, 1, 1);
      }
      break;
    case 'bin':
      shadow(px, x, y, 4, 3);
      px(x - 1, y - 3, P.stoneDark, 3, 1); // lid
      px(x - 1, y - 2, P.shadow, 3, 3);
      px(x - 1, y - 2, P.ink, 1, 3);
      break;
    case 'shelter': {
      const [w, h] = p.horizontal ? [13, 6] : [6, 13];
      shadow(px, x, y, w, h);
      px(x - w / 2, y - h / 2, P.stoneDark, w, h); // roof rim
      px(x - w / 2 + 1, y - h / 2 + 1, P.paving, w - 2, h - 2);
      if (p.horizontal) px(x - w / 2, y + h / 2 - 1, P.carGlass, w, 1); // glass front, south side
      else px(x + w / 2 - 1, y - h / 2, P.carGlass, 1, h);
      px(x - w / 2, y - h / 2, P.ink, 1, 1);
      px(x + w / 2 - 1, y - h / 2, P.ink, 1, 1);
      px(x - w / 2, y + h / 2 - 1, P.ink, 1, 1);
      px(x + w / 2 - 1, y + h / 2 - 1, P.ink, 1, 1);
      break;
    }
    case 'bikerack': {
      const n = Math.max(2, Math.min(7, Math.round((p.length || 9) / 3)));
      for (let i = 0; i < n; i++) {
        const [rx, ry] = p.horizontal ? [x - Math.floor((n * 3) / 2) + i * 3, y] : [x, y - Math.floor((n * 3) / 2) + i * 3];
        px(rx, ry - 2, P.shadow, 1, 3); // a loop: two legs and the top
        px(rx + 1, ry - 3, P.shadow, 1, 1);
        px(rx + 2, ry - 2, P.shadow, 1, 3);
      }
      break;
    }
    case 'postbox':
      shadow(px, x, y, 5, 3);
      px(x - 2, y - 4, P.awningBlue, 4, 5);
      px(x - 2, y - 4, P.carGlass, 4, 1);
      px(x - 1, y - 2, P.gold, 2, 1); // the slot
      break;
    case 'recycling':
      shadow(px, x, y, 8, 4);
      px(x - 4, y - 3, P.awningGreen, 4, 4);
      px(x, y - 3, P.stoneDark, 4, 4);
      px(x - 4, y - 3, P.uiText, 8, 1);
      break;
    case 'fountain':
      shadow(px, x, y, 10, 8);
      px(x - 4, y - 3, P.stone, 9, 7); // basin rim
      px(x - 3, y - 2, P.waterLight, 7, 5);
      px(x - 1, y - 1, P.water, 3, 3);
      px(x, y - 4, P.uiText, 1, 3); // the jet
      break;
    case 'vending':
      shadow(px, x, y, 5, 3);
      px(x - 2, y - 5, P.awningBlue, 5, 6);
      px(x - 1, y - 4, P.lamp, 3, 2);
      px(x - 1, y - 1, P.ink, 3, 1);
      break;
    case 'charger':
      shadow(px, x, y, 5, 3);
      px(x - 2, y - 5, P.awningGreen, 4, 6);
      px(x - 1, y - 4, P.uiText, 2, 2);
      px(x, y - 3, P.gold, 1, 1); // a spark
      break;
    case 'busstop':
      px(x, y - 8, P.stoneDark, 1, 9); // the pole
      px(x - 3, y - 14, P.uiText, 7, 7); // a white-edged blue sign with a bus on it
      px(x - 2, y - 13, P.awningBlue, 5, 5);
      px(x - 2, y - 12, P.uiText, 5, 2); // the bus: a white body with two windows and two wheels
      px(x - 1, y - 12, P.awningBlue, 1, 1);
      px(x + 1, y - 12, P.awningBlue, 1, 1);
      px(x - 1, y - 10, P.uiText, 1, 1);
      px(x + 1, y - 10, P.uiText, 1, 1);
      px(x, y, P.ink, 1, 1);
      break;
    case 'flagpole':
      px(x, y - 11, P.stoneDark, 1, 12);
      px(x + 1, y - 11, P.awningBlue, 5, 3); // the flag: yellow cross on blue
      px(x + 1, y - 10, P.gold, 5, 1);
      px(x + 2, y - 11, P.gold, 1, 3);
      px(x, y, P.ink, 1, 1);
      break;
    case 'picnic':
      shadow(px, x, y, 9, 7);
      px(x - 4, y - 3, P.wood, 8, 1); // bench behind
      px(x - 4, y - 2, P.woodDark, 8, 3); // table top
      px(x - 4, y + 1, P.wood, 8, 1); // bench in front
      break;
  }
}
