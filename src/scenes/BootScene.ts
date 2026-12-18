import Phaser from 'phaser';
import { FONT } from '../game/font';
import { TILE_SHEET, TILE_SIZE } from '../game/tiles';
import { SIGN_H, SIGN_W } from '../game/signs';
import { VEHICLES } from '../game/vehicles';
import { CAR_MODELS } from '../game/npc-cars';
import { SHEETS } from '../game/people-sheet';
import { BED } from '../game/kaktusbed';
import { fetchBaked } from '../world/BakedGround';

export class BootScene extends Phaser.Scene {
  constructor() {
    super('Boot');
  }

  /** The baked ground (src/world/BakedGround.ts), fetched alongside the assets. */
  private baked!: ReturnType<typeof fetchBaked>;

  preload() {
    this.baked = fetchBaked();
    this.load.image('tiles', 'assets/tiles/tiles.png');
    // The same tileset as frames (frame = tile id), for decor tiles drawn as standing sprites. Not on 'tiles' itself: a tilemap reads
    // that texture's first frame as the whole tileset image.
    this.load.spritesheet(TILE_SHEET, 'assets/tiles/tiles.png', { frameWidth: TILE_SIZE, frameHeight: TILE_SIZE });
    for (const v of VEHICLES)
      for (const key of [v.sprite, v.brokenLampSprite]) if (key) this.load.image(key, `assets/sprites/${key}.png`);
    for (const m of CAR_MODELS) if (m.sprite !== 'car') this.load.image(m.sprite, `assets/sprites/${m.sprite}.png`);
    this.load.image(FONT.key, FONT.path);
    this.load.image('story-paper', 'assets/sprites/story-paper.png');
    this.load.image('story-gullolle', 'assets/sprites/story-gullolle.png');
    this.load.spritesheet('story-icons', 'assets/sprites/story-icons.png', { frameWidth: 16, frameHeight: 16 });
    this.load.image('story-gullolle', 'assets/sprites/story-gullolle.png');
    this.load.image(BED.key, `assets/sprites/${BED.key}.png`);
    this.load.image('street-lamp', 'assets/sprites/street-lamp.png');
    this.load.spritesheet('signs', 'assets/sprites/signs.png', { frameWidth: SIGN_W, frameHeight: SIGN_H });
    for (const k of ['tram-cab', 'tram-mid']) this.load.image(k, `assets/sprites/${k}.png`);
    for (const s of SHEETS) this.load.spritesheet(s.key, `assets/sprites/${s.key}.png`, { frameWidth: s.w, frameHeight: s.h });
    for (const l of ['round', 'small', 'cone']) this.load.image(`light-${l}`, `assets/lights/${l}.png`);
    // Parsed by TrackMap itself (chunked rendering), so it's loaded as plain JSON.
    this.load.json('norrkoping', 'assets/maps/norrkoping.json');
    this.load.json('norrkoping-height', 'assets/maps/norrkoping-height.json');
  }

  create() {
    const config = {
      image: FONT.key,
      width: FONT.cellWidth,
      height: FONT.cellHeight,
      chars: FONT.chars,
      charsPerRow: FONT.charsPerRow,
      spacing: { x: 0, y: 0 },
      offset: { x: 0, y: 0 },
      lineSpacing: 1,
    } as unknown as Phaser.Types.GameObjects.BitmapText.RetroFontConfig;
    // Despite its typings, Parse returns the whole cache entry ({ data, texture, frame }), not just the data.
    this.cache.bitmapFont.add(FONT.key, Phaser.GameObjects.RetroFont.Parse(this, config));

    // 1×1 white pixel for skid marks and UI boxes.
    const px = this.textures.createCanvas('px', 1, 1)!;
    px.context.fillStyle = '#fff';
    px.context.fillRect(0, 0, 1, 1);
    px.refresh();

    this.baked.then((baked) => {
      this.registry.set('baked', baked);
      // The race scene runs in attract mode behind the title screen until the player starts.
      this.scene.start('Race', { attract: true });
      this.scene.launch('Title');
    });
  }
}
