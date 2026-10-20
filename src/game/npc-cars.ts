/**
 * The cars that drive and park around town. Each model is one sprite facing east, drawn in the placeholder paint colours
 * (`PALETTE.carBody`/`carDark`), which `ensureCarTextures` swaps for each of the model's paints at load. `length`/`width`
 * are the body in sprite px (outline included); the hitbox is that body at `scale`. Sizes are in proportion to the hatchback,
 * which is about 4 m long.
 */
import type Phaser from 'phaser';
import { CAR_PAINTS, PALETTE } from './palette';

export interface CarModel {
  id: string;
  /** Texture key and PNG name (public/assets/sprites/<sprite>.png). */
  sprite: string;
  name: string;
  length: number;
  width: number;
  /** Sprite scale in the world. */
  scale: number;
  /** Half the body's length and width in world px: the solid box. */
  halfLen: number;
  halfWid: number;
  /** Weight against the hatchback (1): how much a hit moves it. */
  mass: number;
  /** Cruise speed against the other cars. */
  speed: number;
  /** Weight in the traffic mix, and whether it parks in the 14 × 21 px stalls (vans and trucks are too long). */
  share: number;
  parked: boolean;
  /** Indices into CAR_PAINTS, repeated to make a colour more common (Sweden: lots of black, white, grey and silver). */
  paints: number[];
}

const model = (m: Omit<CarModel, 'halfLen' | 'halfWid'>): CarModel => ({ ...m, halfLen: (m.length * m.scale) / 2, halfWid: (m.width * m.scale) / 2 });

// CAR_PAINTS: 0 red, 1 blue, 2 white, 3 charcoal, 4 silver, 5 green, 6 yellow, 7 navy, 8 beige.
export const CAR_MODELS: readonly CarModel[] = [
  model({ id: 'hatch', sprite: 'car', name: 'Hatchback (Golf, Yaris, ...)', length: 12, width: 8, scale: 1.2, mass: 1, speed: 1, share: 24, parked: true, paints: [0, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8] }),
  model({ id: 'v70', sprite: 'npc-v70', name: 'Volvo V70', length: 17, width: 10, scale: 1, mass: 1.25, speed: 1, share: 14, parked: true, paints: [3, 3, 4, 4, 2, 7, 1, 5, 8] }),
  model({ id: 'xc60', sprite: 'npc-xc60', name: 'Volvo XC60', length: 17, width: 10, scale: 1, mass: 1.4, speed: 1, share: 11, parked: true, paints: [3, 3, 2, 4, 4, 7, 1] }),
  model({ id: 'niro', sprite: 'npc-niro', name: 'Kia Niro', length: 16, width: 10, scale: 1, mass: 1.1, speed: 0.95, share: 8, parked: true, paints: [2, 3, 4, 1, 0, 5] }),
  model({ id: 'modelx', sprite: 'npc-modelx', name: 'Tesla Model X', length: 18, width: 11, scale: 1, mass: 1.7, speed: 1.05, share: 5, parked: true, paints: [2, 2, 3, 3, 4, 7, 0] }),
  model({ id: 'sedan', sprite: 'npc-sedan', name: 'Sedan (Octavia, Corolla, ...)', length: 17, width: 10, scale: 1, mass: 1.1, speed: 1, share: 10, parked: true, paints: [3, 4, 2, 1, 7, 5] }),
  model({ id: 'van', sprite: 'npc-van', name: 'Van (Transporter)', length: 18, width: 11, scale: 1, mass: 1.7, speed: 0.9, share: 9, parked: true, paints: [2, 2, 2, 2, 4, 1, 6] }),
  model({ id: 'bigvan', sprite: 'npc-bigvan', name: 'Large van (Sprinter)', length: 21, width: 11, scale: 1, mass: 2.2, speed: 0.85, share: 4, parked: false, paints: [2, 2, 2, 4, 1, 6] }),
  model({ id: 'truck', sprite: 'npc-truck', name: 'Box truck', length: 24, width: 12, scale: 1, mass: 3, speed: 0.8, share: 4, parked: false, paints: [2, 2, 4, 1, 0, 6] }),
];

/** Texture key of a model in one of its paints. */
export const paintKey = (m: CarModel, paint: number) => `${m.id}-paint-${paint}`;

/** Picks an entry of a list with the given weights from a 0–1 random number. */
export function pickWeighted<T extends { share: number }>(items: readonly T[], r: number): T {
  let t = r * items.reduce((s, i) => s + i.share, 0);
  for (const i of items) if ((t -= i.share) < 0) return i;
  return items[items.length - 1];
}

/** One recoloured copy of a model's sprite as a texture (does nothing if the key exists). */
export function ensurePaint(scene: Phaser.Scene, m: CarModel, key: string, paint: { body: number; dark: number }) {
  if (scene.textures.exists(key)) return;
  const from: number[] = [PALETTE.carBody, PALETTE.carDark];
  const src = scene.textures.get(m.sprite).getSourceImage() as HTMLImageElement;
  const tex = scene.textures.createCanvas(key, src.width, src.height)!;
  tex.context.drawImage(src, 0, 0);
  const img = tex.context.getImageData(0, 0, src.width, src.height);
  const px = img.data;
  for (let j = 0; j < px.length; j += 4) {
    const k = from.indexOf((px[j] << 16) | (px[j + 1] << 8) | px[j + 2]);
    if (px[j + 3] === 0 || k < 0) continue;
    const to = k === 0 ? paint.body : paint.dark;
    px[j] = to >> 16;
    px[j + 1] = (to >> 8) & 255;
    px[j + 2] = to & 255;
  }
  tex.context.putImageData(img, 0, 0);
  tex.refresh();
}

/** Recolours every model's sprite into a texture per paint (once; the textures outlive scene restarts). */
export function ensureCarTextures(scene: Phaser.Scene) {
  for (const m of CAR_MODELS) for (const i of new Set(m.paints)) ensurePaint(scene, m, paintKey(m, i), CAR_PAINTS[i]);
}
