import type Phaser from 'phaser';
import { BED } from './kaktusbed';
import { latLonToPx } from './spawns';
import { TILE_SIZE } from './tiles';
import type { TiledMap } from './TrackMap';

/**
 * One-off places drawn as a single sprite over the map: today the Kaktusplanteringen. The sprite is laid on the ground (under people and
 * vehicles), the decor tiles under it (a tree the generator planted in the bed) are cleared, and every opaque pixel of it is solid, for
 * vehicles and people alike: nobody drives over the flowerbed.
 */
export class Landmarks {
  private readonly originX: number;
  private readonly originY: number;
  /** 1 where the bed has a plant (opaque pixel), row by row. */
  private readonly mask: Uint8Array;

  constructor(
    private readonly scene: Phaser.Scene,
    map: TiledMap,
  ) {
    const at = latLonToPx(map, BED.lat, BED.lon);
    this.originX = Math.round(at.x) - BED.anchorX;
    this.originY = Math.round(at.y) - BED.anchorY;
    const src = scene.textures.get(BED.key).getSourceImage() as HTMLImageElement;
    const canvas = document.createElement('canvas');
    canvas.width = BED.width;
    canvas.height = BED.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(src, 0, 0);
    const px = ctx.getImageData(0, 0, BED.width, BED.height).data;
    this.mask = new Uint8Array(BED.width * BED.height);
    for (let i = 0; i < this.mask.length; i++) this.mask[i] = px[i * 4 + 3] > 0 ? 1 : 0;
  }

  /** Puts the bed in the world. */
  create() {
    this.scene.add.image(this.originX, this.originY, BED.key).setOrigin(0).setDepth(0.5);
  }

  /** True where the bed has a plant. */
  solidAt(x: number, y: number) {
    const mx = Math.floor(x - this.originX);
    const my = Math.floor(y - this.originY);
    return mx >= 0 && my >= 0 && mx < BED.width && my < BED.height && this.mask[my * BED.width + mx] === 1;
  }

  /** Removes the decor tiles (the map's own tree in the bed) whose middle lies on the bed. */
  clearDecor(decor: number[], width: number) {
    const c0 = Math.floor(this.originX / TILE_SIZE);
    const c1 = Math.floor((this.originX + BED.width) / TILE_SIZE);
    const r0 = Math.floor(this.originY / TILE_SIZE);
    const r1 = Math.floor((this.originY + BED.height) / TILE_SIZE);
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) if (this.solidAt(c * TILE_SIZE + TILE_SIZE / 2, r * TILE_SIZE + TILE_SIZE / 2)) decor[r * width + c] = 0;
  }
}
