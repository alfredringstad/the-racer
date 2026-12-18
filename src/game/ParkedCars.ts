import Phaser from 'phaser';
import { CAR_MODELS, ensureCarTextures, paintKey, pickWeighted, type CarModel } from './npc-cars';
import { PALETTE } from './palette';
import { prop, type TiledMap } from './TrackMap';
import { SHADOW_DEPTH, standDepth } from '../world/depth';

const PARKED_MODELS = CAR_MODELS.filter((m) => m.parked);
const CELL = 32;
/** Furthest (px) any corner of a box lies from its centre. */
const REACH = Math.max(...CAR_MODELS.map((m) => Math.hypot(m.halfLen, m.halfWid)));
/** Share of the stalls of a lot that are taken: each lot gets a number in this range from its position. */
const FILL_MIN = 0.25;
const FILL_MAX = 0.9;
/** Share of cars that reversed in and park with their nose to the street. */
const NOSE_OUT = 0.4;

interface Parked {
  x: number;
  y: number;
  /** Direction the nose points, in radians. */
  angle: number;
  cos: number;
  sin: number;
  paint: number;
  model: CarModel;
}

/** Cheap deterministic hash of two numbers, 0–1. */
function noise(x: number, y: number, salt = 0) {
  let h = (Math.round(x * 4) * 374761393 + Math.round(y * 4) * 668265263 + salt * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/**
 * Cars standing in the stalls the generator laid out (the `slots` markings): each lot is filled to its own level, every car
 * picks one of a few paint jobs and is parked nose-in or nose-out. Drawn per chunk as sprites with a shadow; solid for every
 * mover through `solidAt` (TrackMap.isSolidAt), as oriented boxes.
 */
export class ParkedCars {
  private readonly cars: Parked[] = [];
  private readonly grid = new Map<number, Parked[]>();

  constructor(map: TiledMap) {
    for (const o of map.layers.find((l) => l.name === 'markings')?.objects ?? []) {
      if (o.type !== 'slots' || !o.polyline || o.polyline.length < 2) continue;
      const a = { x: o.x + o.polyline[0].x, y: o.y + o.polyline[0].y };
      const b = { x: o.x + o.polyline[1].x, y: o.y + o.polyline[1].y };
      const depth = prop<number>(o.properties, 'depth') ?? 21;
      const pitch = prop<number>(o.properties, 'pitch') ?? 14;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < pitch * 0.5) continue;
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      // Stalls extend along (-uy, ux) × the sign of `depth`.
      const sign = depth < 0 ? -1 : 1;
      const nx = -uy * sign;
      const ny = ux * sign;
      const half = Math.abs(depth) / 2;
      // Rows of one lot sit close together, so the lot's fill level comes from a coarse cell of the map.
      const fill = FILL_MIN + (FILL_MAX - FILL_MIN) * noise(Math.floor(a.x / 160), Math.floor(a.y / 160), 1);
      const stalls = Math.round(len / pitch);
      for (let i = 0; i < stalls; i++) {
        const s = pitch * (i + 0.5);
        const cx = a.x + ux * s + nx * half;
        const cy = a.y + uy * s + ny * half;
        if (noise(cx, cy, 2) > fill) continue;
        const out = noise(cx, cy, 3) < NOSE_OUT;
        // A little slack in the stall: along the row, and in or out.
        const sideways = (noise(cx, cy, 4) - 0.5) * 2;
        const forward = (noise(cx, cy, 5) - 0.5) * 3;
        const x = cx + ux * sideways + nx * forward;
        const y = cy + uy * sideways + ny * forward;
        const angle = Math.atan2(ny, nx) + (out ? 0 : Math.PI);
        const model = pickWeighted(PARKED_MODELS, noise(cx, cy, 7));
        this.add({ x, y, angle, cos: Math.cos(angle), sin: Math.sin(angle), model, paint: model.paints[Math.floor(noise(cx, cy, 6) * model.paints.length)] });
      }
    }
  }

  get count() {
    return this.cars.length;
  }

  private add(car: Parked) {
    this.cars.push(car);
    for (let cy = Math.floor((car.y - REACH) / CELL); cy <= Math.floor((car.y + REACH) / CELL); cy++)
      for (let cx = Math.floor((car.x - REACH) / CELL); cx <= Math.floor((car.x + REACH) / CELL); cx++) {
        const k = cy * 100000 + cx;
        (this.grid.get(k) ?? this.grid.set(k, []).get(k)!).push(car);
      }
  }

  solidAt(x: number, y: number): boolean {
    const here = this.grid.get(Math.floor(y / CELL) * 100000 + Math.floor(x / CELL));
    if (!here) return false;
    for (const c of here) {
      const dx = x - c.x;
      const dy = y - c.y;
      if (Math.abs(dx * c.cos + dy * c.sin) <= c.model.halfLen && Math.abs(-dx * c.sin + dy * c.cos) <= c.model.halfWid) return true;
    }
    return false;
  }

  drawChunk(scene: Phaser.Scene, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.GameObject[] | undefined {
    const here: Parked[] = [];
    for (let cy = Math.floor(y0 / CELL); cy < Math.ceil((y0 + h) / CELL); cy++)
      for (let cx = Math.floor(x0 / CELL); cx < Math.ceil((x0 + w) / CELL); cx++)
        for (const c of this.grid.get(cy * 100000 + cx) ?? []) if (c.x >= x0 && c.x < x0 + w && c.y >= y0 && c.y < y0 + h && !here.includes(c)) here.push(c);
    if (!here.length) return undefined;
    ensureCarTextures(scene);
    const objects: Phaser.GameObjects.GameObject[] = [];
    for (const c of here) {
      objects.push(
        scene.add.image(c.x + 1, c.y + 2, paintKey(c.model, c.paint)).setScale(c.model.scale).setRotation(c.angle).setTintMode(Phaser.TintModes.FILL).setTint(PALETTE.ink).setAlpha(0.35).setDepth(SHADOW_DEPTH),
        scene.add.image(c.x, c.y, paintKey(c.model, c.paint)).setScale(c.model.scale).setRotation(c.angle).setDepth(standDepth(c.y)),
      );
    }
    return objects;
  }
}
