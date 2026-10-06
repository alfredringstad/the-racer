import Phaser from 'phaser';
import { PALETTE, hex } from './palette';
import { prop, type Glow, type TiledMap } from './TrackMap';

type Facing = 'N' | 'E' | 'S' | 'W';

interface Entrance {
  /** The point on the wall's edge. */
  x: number;
  y: number;
  facing: Facing;
  main: boolean;
}

/** Unit step outwards (away from the building) for each facing. */
const OUT: Record<Facing, [number, number]> = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
const DEPTH = 0.36;
const PAD = 10;

/**
 * Entrances from the map's `entrances` layer (OSM `entrance=*` on a wall). The 3/4 view only shows south walls, so every door
 * is marked from outside as well: a stoop on the ground in front of it and, where the wall is hidden, a small canopy on the
 * roof edge. At night each door has a warm light.
 */
export class Entrances {
  private readonly entrances: Entrance[] = [];

  constructor(map: TiledMap) {
    for (const o of map.layers.find((l) => l.name === 'entrances')?.objects ?? []) {
      const facing = prop<Facing>(o.properties, 'facing');
      if (facing) this.entrances.push({ x: o.x, y: o.y, facing, main: prop<string>(o.properties, 'kind') === 'main' });
    }
  }

  /** Door lights for the night lighting (small warm glows just outside each door). */
  glows(): Glow[] {
    return this.entrances.map((e) => ({ x: e.x + OUT[e.facing][0] * 3, y: e.y + OUT[e.facing][1] * 3 - (e.facing === 'S' ? 6 : 0), kind: 'window' as const, seed: 0.04 }));
  }

  drawChunk(scene: Phaser.Scene, key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    const here = this.entrances.filter((e) => e.x > x0 - PAD && e.x < x0 + w + PAD && e.y > y0 - PAD && e.y < y0 + h + PAD);
    if (!here.length) return undefined;
    const tex = scene.textures.createCanvas(key, w, h)!;
    const ctx = tex.context;
    const px = (x: number, y: number, bw: number, bh: number, colour: number, alpha = 1) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = hex(colour);
      ctx.fillRect(Math.round(x - x0), Math.round(y - y0), bw, bh);
    };
    const P = PALETTE;
    for (const e of here) {
      const half = e.main ? 6 : 4;
      const x = Math.round(e.x);
      const y = Math.round(e.y);
      // Rectangles are given for the east/west/south/north cases: `along` is the width of the door along the wall, `depth` how far out it reaches.
      const rect = (out: number, depth: number, colour: number, alpha = 1) => {
        // `out` is the offset from the wall edge outwards (negative = into the building), `depth` the thickness.
        switch (e.facing) {
          case 'S': px(x - half, y + out, half * 2, depth, colour, alpha); break;
          case 'N': px(x - half, y - out - depth, half * 2, depth, colour, alpha); break;
          case 'E': px(x + out, y - half, depth, half * 2, colour, alpha); break;
          case 'W': px(x - out - depth, y - half, depth, half * 2, colour, alpha); break;
        }
      };
      rect(2, 1, P.shadow, 0.3); // shadow on the ground beyond the stoop
      rect(0, 2, P.stone); // the stoop
      rect(1, 1, P.stoneDark);
      if (e.facing !== 'S') {
        // A canopy over the door on the roof edge, with a lamp in its middle.
        rect(-3, 2, P.stoneDark);
        rect(-3, 1, P.paving);
        const [ox, oy] = OUT[e.facing];
        px(x - ox * 2, y - oy * 2, 1, 1, P.lamp);
      }
    }
    ctx.globalAlpha = 1;
    tex.refresh();
    return scene.add.image(x0, y0, key).setOrigin(0).setDepth(DEPTH);
  }
}
