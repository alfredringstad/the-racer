import Phaser from 'phaser';
import { PALETTE, hex } from './palette';
import { SegmentGrid } from './Barriers';
import { prop, type TiledMap } from './TrackMap';
import { standDepth } from '../world/depth';

interface Piece {
  kind: string;
  x: number;
  y: number;
  horizontal: boolean;
  length: number;
  backrest: boolean;
  name?: string;
  artist?: string;
  /** Drawn as a map tile already: only the label counts. */
  labelOnly: boolean;
}

/** What a HUD sign says when you pass a bus stop or a work of art. */
export interface Label {
  text: string;
  kind: 'bus' | 'art';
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
  statue: { half: 0, r: 3 },
  sculpture: { half: 0, r: 3 },
  stele: { half: 0, r: 2.5 },
  monument: { half: 0, r: 3 },
  picnic: { half: 2, r: 3 },
  playground: { half: 0, r: 4 },
};
/** Swedish names of the kinds of art, for the sign when a work has no title. */
const ART_NAMES: Record<string, string> = { statue: 'STATY', sculpture: 'SKULPTUR', stele: 'MINNESSTEN', monument: 'MONUMENT' };
/** How close (px) you must be for the sign. */
const LABEL_REACH = 40;
const DEPTH = 0.45;
/** Kinds with a part that stands up (a flagpole's pole, ball and flag): that part is its own sprite in the y-sorted band (src/world/depth.ts). */
const TALL = new Set(['flagpole']);
/** Box of a standing part, relative to the piece's foot: wide enough for the flag flying east, tall enough for the ball on top. */
const TOP = { left: 4, right: 20, up: 34, down: 2 };
const PAD = 32;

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
        name: prop<string>(o.properties, 'name'),
        artist: prop<string>(o.properties, 'artist'),
        labelOnly: prop<boolean>(o.properties, 'labelOnly') ?? false,
      };
      this.pieces.push(piece);
      const s = SOLID[kind];
      if (!s || piece.labelOnly) continue;
      const along = piece.horizontal ? [s.half, 0] : [0, s.half];
      this.solid.add({ ax: o.x - along[0], ay: o.y - along[1], bx: o.x + along[0], by: o.y + along[1], r: s.r });
    }
  }

  solidAt(x: number, y: number): boolean {
    return this.solid.hit(x, y);
  }

  /** The sign text for the nearest named bus stop or work of art within reach of a point, if any. */
  labelNear(x: number, y: number): Label | undefined {
    let best: { label: Label; d: number } | undefined;
    for (const p of this.pieces) {
      const bus = p.kind === 'busstop';
      const art = ART_NAMES[p.kind] !== undefined;
      if (!bus && !art) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d > LABEL_REACH || (best && d >= best.d)) continue;
      const title = p.name ?? (p.artist && art ? ART_NAMES[p.kind] : undefined);
      if (!title) continue;
      best = { d, label: { kind: bus ? 'bus' : 'art', text: p.artist && art ? `${title} - ${p.artist}` : title } };
    }
    return best?.label;
  }

  drawChunk(scene: Phaser.Scene, key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    return this.paint(scene, key, x0, y0, w, h, false);
  }

  /** The parts that stand up (flags), one sprite each, sorted by the piece's foot, for the pieces whose foot is in the chunk. */
  drawTops(scene: Phaser.Scene, key: string, x0: number, y0: number, w: number, h: number): { objects: Phaser.GameObjects.Image[]; textures: string[] } | undefined {
    const objects: Phaser.GameObjects.Image[] = [];
    const textures: string[] = [];
    for (const p of this.pieces) {
      if (!TALL.has(p.kind) || p.labelOnly || p.x < x0 || p.x >= x0 + w || p.y < y0 || p.y >= y0 + h) continue;
      const [fx, fy] = [Math.round(p.x), Math.round(p.y)];
      const k = `${key}-${textures.length}`;
      const img = this.paint(scene, k, fx - TOP.left, fy - TOP.up, TOP.left + TOP.right, TOP.up + TOP.down, true, [p]);
      if (!img) continue;
      objects.push(img.setDepth(standDepth(fy)));
      textures.push(k);
    }
    return objects.length ? { objects, textures } : undefined;
  }

  private paint(scene: Phaser.Scene, key: string, x0: number, y0: number, w: number, h: number, tops: boolean, only?: Piece[]): Phaser.GameObjects.Image | undefined {
    const here = only ?? this.pieces.filter((p) => p.x > x0 - PAD && p.x < x0 + w + PAD && p.y > y0 - PAD && p.y < y0 + h + PAD);
    if (!here.length) return undefined;
    const tex = scene.textures.createCanvas(key, w, h)!;
    const ctx = tex.context;
    const px: Px = (x, y, colour, wd = 1, ht = 1, alpha = 1) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = hex(colour);
      ctx.fillRect(Math.round(x - x0), Math.round(y - y0), wd, ht);
    };
    for (const p of here) if (!p.labelOnly) draw(p, px, tops);
    ctx.globalAlpha = 1;
    tex.refresh();
    return scene.add.image(x0, y0, key).setOrigin(0).setDepth(DEPTH);
  }
}

type Px = (x: number, y: number, colour: number, w?: number, h?: number, alpha?: number) => void;

/** Cheap deterministic hash of a position, 0–1. */
const noise = (x: number, y: number) => {
  let h = (Math.round(x) * 374761393 + Math.round(y) * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};

/** A drop shadow under a thing `w`×`h` px centred on (x, y), a pixel to the south-east. */
const shadow = (px: Px, x: number, y: number, w: number, h: number) => px(x - w / 2 + 1, y - h / 2 + 1, PALETTE.ink, w, h, 0.28);

function draw(p: Piece, px: Px, tops: boolean) {
  const P = PALETTE;
  if (tops && p.kind !== 'flagpole') return;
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
    case 'statue':
      shadow(px, x, y, 8, 4);
      px(x - 3, y - 3, P.stone, 7, 4); // plinth
      px(x - 3, y - 3, P.paving, 7, 1);
      px(x - 1, y - 9, P.copperDark, 3, 6); // the bronze, gone green
      px(x - 1, y - 11, P.copper, 3, 2);
      px(x + 1, y - 9, P.copperLight, 1, 5);
      break;
    case 'sculpture': {
      shadow(px, x, y, 7, 4);
      px(x - 2, y - 2, P.stoneDark, 5, 3); // a low base
      const form = Math.floor(noise(x, y) * 3);
      if (form === 0) {
        px(x - 3, y - 8, P.stone, 6, 6); // a block with a hole through it
        px(x - 3, y - 8, P.paving, 6, 1);
        px(x - 1, y - 6, P.ink, 2, 2);
      } else if (form === 1) {
        px(x - 3, y - 8, P.stoneDark, 6, 1); // a ring
        px(x - 3, y - 8, P.stoneDark, 1, 6);
        px(x + 2, y - 8, P.stoneDark, 1, 6);
        px(x - 3, y - 3, P.stoneDark, 6, 1);
        px(x - 3, y - 8, P.paving, 6, 1);
      } else {
        px(x - 1, y - 11, P.stone, 3, 9); // a tall slab with a leaning fin
        px(x + 2, y - 9, P.stoneDark, 2, 6);
        px(x - 1, y - 11, P.paving, 3, 1);
      }
      break;
    }
    case 'stele':
      shadow(px, x, y, 6, 3);
      px(x - 2, y - 8, P.stone, 5, 9);
      px(x - 2, y - 8, P.paving, 5, 1);
      px(x - 1, y - 5, P.shadow, 3, 3); // plaque
      px(x - 1, y - 5, P.gold, 3, 1);
      break;
    case 'monument':
      shadow(px, x, y, 8, 4);
      px(x - 3, y - 2, P.stoneDark, 7, 3);
      px(x - 2, y - 17, P.brick, 5, 15); // a brick tower
      px(x + 1, y - 17, P.brickDark, 2, 15);
      px(x - 2, y - 17, P.ink, 5, 1);
      break;
    case 'flagpole':
      // A tall pole with a gilt ball on top and a Swedish flag (yellow cross on blue, 8:5) flying to the east. The foot is on the ground; the pole above it, the ball and the
      // flag are drawn over vehicles.
      if (!tops) {
        shadow(px, x, y, 3, 2);
        px(x, y - 3, P.stoneDark, 1, 4);
        px(x, y, P.ink, 1, 1);
        break;
      }
      px(x, y - 28, P.stoneDark, 1, 25); // the pole
      px(x - 1, y - 30, P.gold, 3, 2); // the ball
      px(x + 1, y - 28, P.awningBlue, 16, 10); // the flag
      px(x + 1, y - 24, P.gold, 16, 2); // the cross: horizontal arm
      px(x + 5, y - 28, P.gold, 2, 10); // and the vertical one, nearer the pole
      px(x + 1, y - 18, P.ink, 16, 1, 0.25); // the flag's lower edge in shade
      break;
    case 'playground': {
      // A sandpit with a wooden rim and a swing set behind it (a frame, two seats on chains); mirrored on half of them by position.
      const flip = noise(x, y) < 0.5 ? 1 : -1;
      shadow(px, x, y, 12, 9);
      px(x - 5, y - 1, P.wood, 11, 6); // the rim
      px(x - 4, y, P.gravelLight, 9, 4); // sand
      px(x - 2 * flip, y + 1, P.woodDark, 2, 1); // a bucket and a spade, more or less
      px(x + 2 * flip, y + 2, P.awningRed, 1, 1);
      px(x - 5, y - 8, P.awningBlue, 11, 1); // the swing frame's top bar
      px(x - 5, y - 8, P.ink, 1, 8);
      px(x + 5, y - 8, P.ink, 1, 8);
      for (const sx of [-2, 2]) {
        px(x + sx, y - 7, P.stoneDark, 1, 4); // chain
        px(x + sx - 1, y - 3, P.awningRed, 3, 1); // seat
      }
      break;
    }
    case 'picnic':
      shadow(px, x, y, 9, 7);
      px(x - 4, y - 3, P.wood, 8, 1); // bench behind
      px(x - 4, y - 2, P.woodDark, 8, 3); // table top
      px(x - 4, y + 1, P.wood, 8, 1); // bench in front
      break;
  }
}
