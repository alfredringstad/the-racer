import Phaser from 'phaser';
import { CAR_MODELS, ensurePaint } from '../game/npc-cars';
import { PALETTE } from '../game/palette';
import { sheetFrame, STORY_PEOPLE } from '../game/people-sheet';
import { latLonToPx } from '../game/spawns';
import type { TiledMap, TrackMap } from '../game/TrackMap';
import { lookIndex } from './characters';
import { SHADOW_DEPTH, standDepth } from '../world/depth';

/** Outline of the Rådhuset (OSM way 285809156) as lat/lon: the cordon is a rectangle round its bounding box. */
const RADHUSET_OUTLINE: [number, number][] = [
  [58.5920379, 16.1868059], [58.5917277, 16.1867093], [58.5921766, 16.1864848], [58.5922431, 16.1869509],
  [58.5923345, 16.1876082], [58.5918889, 16.187823], [58.5918641, 16.1876301], [58.5919498, 16.1870738],
];

const TAPE_MARGIN = 14; // px from the walls to the tape
const OFFICER_INSET = 8; // officers walk between the tape and the wall
const OFFICER_SPEED = 13; // px per second
const STEP_PX = 4;
/** The tape is one Graphics round the whole cordon, so it can't sort with each officer: it lies under the standing band. */
const TAPE_DEPTH = 9.2;
/** The flashing light bars: one Graphics for all the police cars, over the standing band. */
const LIGHTS_DEPTH = 11;
const SHAPE = CAR_MODELS.find((m) => m.id === 'v70')!;

interface Car {
  x: number;
  y: number;
  /** Radians, 0 = nose east. */
  heading: number;
  sprite: Phaser.GameObjects.Image;
}

/**
 * Things that dress a place for a stretch of the story and are switched on and off by mission steps (`dress`): today the police
 * cordon round the Rådhuset (blue and white tape on posts, ten police cars with flashing lights that block the way, officers
 * patrolling the perimeter looking for evidence).
 */
export class Dressings {
  private on = new Map<string, { bounds: Phaser.Geom.Rectangle; objects: Phaser.GameObjects.GameObject[]; cars: Car[]; update?: (time: number) => void; stop?: () => void }>();

  constructor(
    private scene: Phaser.Scene,
    private map: TiledMap,
    track: TrackMap,
  ) {
    track.extraSolid = (x, y) => this.solidAt(x, y);
  }

  set(id: string, show: boolean) {
    if (!show) return this.hide(id);
    if (this.on.has(id)) return;
    if (id === 'radhuset-police') this.radhusetPolice();
  }

  /** True when part of the set is on screen (its outer bounds overlap the view, less a small margin so it is properly in sight). */
  inView(id: string, view: Phaser.Geom.Rectangle) {
    const d = this.on.get(id);
    return !!d && Phaser.Geom.Intersects.RectangleToRectangle(d.bounds, Phaser.Geom.Rectangle.Inflate(Phaser.Geom.Rectangle.Clone(view), -64, -64));
  }

  private hide(id: string) {
    const d = this.on.get(id);
    if (!d) return;
    d.stop?.();
    for (const o of d.objects) o.destroy();
    this.on.delete(id);
  }

  clear() {
    for (const id of [...this.on.keys()]) this.hide(id);
  }

  update(time: number) {
    for (const d of this.on.values()) d.update?.(time);
  }

  private solidAt(x: number, y: number) {
    for (const d of this.on.values())
      for (const c of d.cars) {
        // Oriented box of the car: rotate the point into the car's frame.
        const dx = x - c.x;
        const dy = y - c.y;
        const cos = Math.cos(c.heading);
        const sin = Math.sin(c.heading);
        if (Math.abs(dx * cos + dy * sin) <= SHAPE.halfLen && Math.abs(-dx * sin + dy * cos) <= SHAPE.halfWid) return true;
      }
    return false;
  }

  private radhusetPolice() {
    const scene = this.scene;
    const pts = RADHUSET_OUTLINE.map(([lat, lon]) => latLonToPx(this.map, lat, lon));
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x));
    const minY = Math.min(...pts.map((p) => p.y));
    const maxY = Math.max(...pts.map((p) => p.y));
    const W = maxX - minX;
    const H = maxY - minY;
    const objects: Phaser.GameObjects.GameObject[] = [];
    const cars: Car[] = [];

    // Tape: blue and white dashes on a rectangle, posts at the corners and along the sides.
    const x0 = Math.round(minX - TAPE_MARGIN);
    const x1 = Math.round(maxX + TAPE_MARGIN);
    const y0 = Math.round(minY - TAPE_MARGIN);
    const y1 = Math.round(maxY + TAPE_MARGIN);
    const g = scene.add.graphics().setDepth(TAPE_DEPTH);
    const line = (ax: number, ay: number, bx: number, by: number) => {
      const len = Math.hypot(bx - ax, by - ay);
      for (let d = 0; d < len; d += 3) {
        g.fillStyle(Math.floor(d / 3) % 2 ? PALETTE.policeWhite : PALETTE.policeBlue, 1);
        const t = d / len;
        g.fillRect(Math.round(ax + (bx - ax) * t), Math.round(ay + (by - ay) * t), 2, 2);
      }
    };
    line(x0, y0, x1, y0);
    line(x1, y0, x1, y1);
    line(x1, y1, x0, y1);
    line(x0, y1, x0, y0);
    g.fillStyle(PALETTE.ink, 1);
    const post = (x: number, y: number) => {
      g.fillRect(x - 1, y - 1, 3, 3);
      g.fillStyle(PALETTE.policeWhite, 1);
      g.fillRect(x, y - 1, 1, 1);
      g.fillStyle(PALETTE.ink, 1);
    };
    for (let x = x0; x <= x1; x += Math.round((x1 - x0) / Math.max(2, Math.round((x1 - x0) / 60)))) { post(x, y0); post(x, y1); }
    for (let y = y0; y <= y1; y += Math.round((y1 - y0) / Math.max(2, Math.round((y1 - y0) / 60)))) { post(x0, y); post(x1, y); }
    post(x1, y1);
    objects.push(g);

    // Police cars (a Volvo V70 in white and blue) just outside the tape, parked askew.
    const paintKey = 'police-paint';
    ensurePaint(scene, SHAPE, paintKey, { body: PALETTE.policeWhite, dark: PALETTE.policeBlue });
    const place = (x: number, y: number, deg: number) => {
      const heading = Phaser.Math.DegToRad(deg);
      const shadow = scene.add.image(x + 1, y + 2, paintKey).setRotation(heading).setTintMode(Phaser.TintModes.FILL).setTint(PALETTE.ink).setAlpha(0.35).setDepth(SHADOW_DEPTH);
      const sprite = scene.add.image(x, y, paintKey).setRotation(heading).setDepth(standDepth(y));
      objects.push(shadow, sprite);
      cars.push({ x, y, heading, sprite });
    };
    place(minX + W * 0.14, y0 - 20, 4);
    place(minX + W * 0.52, y0 - 22, -3);
    place(minX + W * 0.86, y0 - 20, 6);
    place(x1 + 22, minY + H * 0.22, 94);
    place(x1 + 24, minY + H * 0.52, 88);
    place(x1 + 22, minY + H * 0.82, 96);
    place(x0 - 20, minY + H * 0.32, -86);
    place(x0 - 22, minY + H * 0.6, -92);
    place(x0 - 20, minY + H * 0.88, -84);
    place(minX + W * 0.5, y1 + 18, 176);

    // Light bars: two small lamps on each roof, flashing blue and red against each other.
    const lights = scene.add.graphics().setDepth(LIGHTS_DEPTH);
    objects.push(lights);

    // Officers walking back and forth along the sides, stopping now and then to look at the ground.
    const loops: [number, number][][] = [
      [[minX + W * 0.08, y0 + OFFICER_INSET + 6], [minX + W * 0.42, y0 + OFFICER_INSET + 6]],
      [[minX + W * 0.92, y0 + OFFICER_INSET + 6], [minX + W * 0.58, y0 + OFFICER_INSET + 6]],
      [[x1 - OFFICER_INSET - 6, minY + H * 0.1], [x1 - OFFICER_INSET - 6, minY + H * 0.42]],
      [[x1 - OFFICER_INSET - 6, minY + H * 0.92], [x1 - OFFICER_INSET - 6, minY + H * 0.58]],
      [[minX + W * 0.9, y1 - OFFICER_INSET - 4], [minX + W * 0.6, y1 - OFFICER_INSET - 4]],
      [[minX + W * 0.1, y1 - OFFICER_INSET - 4], [minX + W * 0.4, y1 - OFFICER_INSET - 4]],
      [[x0 + OFFICER_INSET + 6, minY + H * 0.9], [x0 + OFFICER_INSET + 6, minY + H * 0.58]],
      [[x0 + OFFICER_INSET + 6, minY + H * 0.1], [x0 + OFFICER_INSET + 6, minY + H * 0.42]],
    ];
    const look = lookIndex('polis');
    const tweens: Phaser.Tweens.Tween[] = [];
    const timers: Phaser.Time.TimerEvent[] = [];
    let stopped = false;
    for (const loop of loops) {
      const sprite = scene.add.image(Math.round(loop[0][0]), Math.round(loop[0][1]), STORY_PEOPLE.key, sheetFrame(look, 'down', 0)).setOrigin(0.5, 1).setDepth(standDepth(Math.round(loop[0][1])));
      objects.push(sprite);
      let i = 0;
      const next = () => {
        if (stopped) return;
        const a = loop[i % 2];
        const b = loop[(i + 1) % 2];
        i++;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const dist = Math.hypot(dx, dy);
        const facing = Math.abs(dx) > Math.abs(dy) ? 'side' : dy < 0 ? 'up' : 'down';
        const st = { t: 0 };
        tweens.push(
          scene.tweens.add({
            targets: st,
            t: 1,
            duration: (dist / OFFICER_SPEED) * 1000,
            onUpdate: () => {
              sprite.setPosition(Math.round(a[0] + dx * st.t), Math.round(a[1] + dy * st.t)).setDepth(standDepth(Math.round(a[1] + dy * st.t)));
              sprite.setFrame(sheetFrame(look, facing, 1 + (Math.floor((dist * st.t) / STEP_PX) % 2)));
              sprite.setFlipX(facing === 'side' && dx < 0);
            },
            onComplete: () => {
              sprite.setFrame(sheetFrame(look, facing === 'side' ? 'down' : facing, 0));
              timers.push(scene.time.delayedCall(1200 + Math.random() * 1600, next));
            },
          }),
        );
      };
      timers.push(scene.time.delayedCall(Math.random() * 1500, next));
    }

    this.on.set('radhuset-police', {
      bounds: new Phaser.Geom.Rectangle(x0 - 26, y0 - 26, x1 - x0 + 52, y1 - y0 + 52), // tape and the cars outside it
      objects,
      cars,
      stop: () => {
        stopped = true;
        for (const t of tweens) t.stop();
        for (const t of timers) t.remove();
      },
      update: (time) => {
        lights.clear();
        const phase = Math.floor(time / 220) % 2;
        for (const c of cars) {
          const cos = Math.cos(c.heading);
          const sin = Math.sin(c.heading);
          for (const side of [-1, 1]) {
            const blue = (side === 1) === (phase === 0);
            const px = c.x + -side * 2 * -sin + cos * 1;
            const py = c.y + -side * 2 * cos + sin * 1;
            lights.fillStyle(blue ? PALETTE.beaconBlue : PALETTE.beaconRed, 1);
            lights.fillRect(Math.round(px) - 1, Math.round(py) - 1, 2, 2);
            lights.fillStyle(blue ? PALETTE.beaconBlue : PALETTE.beaconRed, 0.25);
            lights.fillCircle(Math.round(px), Math.round(py), 6);
          }
        }
      },
    });
  }
}
