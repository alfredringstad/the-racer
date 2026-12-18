import Phaser from 'phaser';
import type { DriveInput } from './input';
import { PALETTE } from './palette';
import type { SurfaceParams } from './surfaces';
import { LAMP_RADIUS } from './TrackMap';
import type { World } from '../world/World';
import { TILE_SIZE, type Surface } from './tiles';
import type { Terrain } from './Terrain';
import type { Waterway } from './water';
import { surfacesFor, type VehicleSpec, type VehicleSurfaces } from './vehicles';
import { SHADOW_DEPTH, standDepth } from '../world/depth';

/** Most px between collision probes, over the whole box: anything solid this wide or wider (a tree trunk is 2 px) is always caught, even if one step would carry it inside the box. */
const PROBE_STEP = 2;

/** Default speed loss per axle when mounting a curb (see VehicleSpec.curbLoss). */
const CURB_LOSS = 0.05;
/** How long the sprite stays lifted after hitting a curb, seconds. */
const BUMP_TIME = 0.09;
/** Surfaces that sit a curb's height above the road. */
const isRaised = (s: Surface) => s === 'paving' || s === 'grass';

/** Slopes are exaggerated this much: real city grades (3–5%) would barely be felt otherwise. */
const SLOPE_GAIN = 4;
/**
 * Grades used by the physics are capped here (about the steepest a real street gets). The drawn roads are
 * wider than real ones, so their edges sometimes cover retaining walls that the ground model sees as cliffs.
 */
const MAX_GRADE = 0.15;

const SPRITE_ANGLE_STEPS = 32; // sprite rotation snaps to this many directions for a crisp retro look

export class Car {
  x: number;
  y: number;
  heading: number; // radians, 0 = east
  vx = 0;
  vy = 0;
  surface: SurfaceParams;
  private swayPhase = 0;
  private balancePhase = 0;
  private swayAmp = 0;
  private swayOffset = 0;
  /** Lateral speed this frame (px/s), for skid marks/HUD. */
  slip = 0;
  /** Impact speed of a collision this frame, 0 if none. */
  impact = 0;
  /** 1 = as new; below that the vehicle is damaged and loses top speed and acceleration (set by the story's delivery runs). */
  condition = 1;
  /** Ground heights, for slope physics (set by the scene). */
  terrain?: Terrain;
  /** Grade along the direction of travel (rise per metre; +0.05 = 5% uphill), for the HUD. */
  grade = 0;
  /** Speed at which an axle went over a curb this frame (0 if none), for camera feedback. */
  bump = 0;
  private bumpTimer = 0;
  /** Whether the front/rear axle is currently up on raised ground; undefined until first update. */
  private readonly axleRaised: [boolean | undefined, boolean | undefined] = [undefined, undefined];
  /** Seconds left lying on the ground after a fall (bike). */
  down = 0;
  /** Set by the scene for boats: where the water is and which way it flows. */
  water?: Waterway;
  /** Set by the scene: moving obstacles such as trams. */
  obstacleAt?: (x: number, y: number) => boolean;
  /** Already overlapping an obstacle (e.g. a tram swung into us on a curve): let us drive out. */
  private inObstacle = false;
  /** Boat passing under a bridge: drawn faintly, since the deck is on top. */
  get underBridge() {
    return !!this.spec.onWater && this.map.surfaceAt(this.x, this.y) !== 'water';
  }
  /** River current (px/s) at the boat, refreshed a few times a second. */
  private flow = { x: 0, y: 0 };
  private flowTimer = 0;
  /** Small-wheel wobble meter, 0..1; falls at 1 (see VehicleSpec.roughFall). */
  wobble = 0;
  /** Why we fell, for the HUD. */
  downReason = '';
  /** Set by the scene: returns the rail direction if a move crosses a tram rail. */
  railCrossed?: (x0: number, y0: number, x1: number, y1: number) => { x: number; y: number } | undefined;

  readonly sprite: Phaser.GameObjects.Image;
  readonly shadow: Phaser.GameObjects.Image;
  /** The left rear lamp is smashed: its sprite shows it, and it stays dark at night (NightLighting). */
  private broken = false;
  private readonly surfaces: VehicleSurfaces;
  /** Collision probe points in vehicle space (x forward, y right): a grid over the whole box (see PROBE_STEP), edges first. */
  private readonly probes: ReadonlyArray<[number, number]>;

  constructor(
    scene: Phaser.Scene,
    private readonly map: World,
    readonly spec: VehicleSpec,
    x: number,
    y: number,
    headingDeg: number,
  ) {
    this.x = x;
    this.y = y;
    this.heading = Phaser.Math.DegToRad(headingDeg);
    this.surfaces = surfacesFor(spec);
    this.surface = this.surfaces.plain.asphalt;
    const l = spec.halfLength;
    const w = spec.halfWidth;
    const nx = Math.ceil((2 * l) / PROBE_STEP);
    const ny = Math.ceil((2 * w) / PROBE_STEP);
    const grid: [number, number][] = [];
    for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) grid.push([-l + (2 * l * i) / nx, -w + (2 * w * j) / ny]);
    // Edges first (they are what touches a wall), so a blocked move usually stops at the first few probes.
    const edge = ([x, y]: [number, number]) => (Math.abs(Math.abs(x) - l) < 1e-6 || Math.abs(Math.abs(y) - w) < 1e-6 ? 0 : 1);
    this.probes = grid.sort((a, b) => edge(a) - edge(b));
    const scale = spec.spriteScale ?? 1;
    this.shadow = scene.add.image(x, y, spec.sprite).setScale(scale).setTintMode(Phaser.TintModes.FILL).setTint(PALETTE.ink).setAlpha(0.35).setDepth(SHADOW_DEPTH);
    this.sprite = scene.add.image(x, y, spec.sprite).setScale(scale).setDepth(standDepth(y));
    this.syncSprite(0);
  }

  get brokenLamp() {
    return this.broken;
  }

  /** Smashes or mends the rear lamp, for vehicles that have a broken-lamp sprite. */
  setBrokenLamp(on: boolean) {
    const key = on && this.spec.brokenLampSprite ? this.spec.brokenLampSprite : this.spec.sprite;
    this.broken = on && !!this.spec.brokenLampSprite;
    if (this.sprite.texture.key === key) return;
    this.sprite.setTexture(key);
    this.shadow.setTexture(key);
  }

  get speed() {
    return Math.hypot(this.vx, this.vy);
  }

  /** Signed speed along the car's heading. */
  get forwardSpeed() {
    return this.vx * Math.cos(this.heading) + this.vy * Math.sin(this.heading);
  }

  update(input: DriveInput, dtMs: number, time: number) {
    const dt = Math.min(dtMs / 1000, 1 / 30);
    if (this.down > 0) {
      this.down -= dt;
      input = { throttle: false, brake: false, steer: 0, handbrake: false };
    }
    const v = this.spec;
    this.surface = v.onWater
      ? this.surfaces.plain.water
      : (this.map.onRailsAt(this.x, this.y) ? this.surfaces.railed : this.surfaces.plain)[this.map.surfaceAt(this.x, this.y)];
    const s = this.surface;

    // Boats: do the physics relative to the moving water, so easing off drifts you downstream.
    let wx = 0;
    let wy = 0;
    if (v.onWater && this.water) {
      this.flowTimer -= dt;
      if (this.flowTimer <= 0) {
        this.flowTimer = 0.25;
        const f = this.water.flowAt(this.x, this.y);
        this.flow = { x: f.x * (v.current ?? 0), y: f.y * (v.current ?? 0) };
      }
      wx = this.flow.x;
      wy = this.flow.y;
      this.vx -= wx;
      this.vy -= wy;
    }

    const fx = Math.cos(this.heading);
    const fy = Math.sin(this.heading);
    // right-hand vector (y is down on screen, so this is clockwise of forward)
    const rx = -fy;
    const ry = fx;
    let vF = this.vx * fx + this.vy * fy;
    let vL = this.vx * rx + this.vy * ry;

    // Slopes: gravity along the ground pulls you downhill (boats are on flat water).
    this.grade = 0;
    if (this.terrain && !v.onWater) {
      const g = this.terrain.gradientAt(this.x, this.y);
      this.grade = Phaser.Math.Clamp(g.x * fx + g.y * fy, -MAX_GRADE, MAX_GRADE);
      const gravityPx = (9.81 * TILE_SIZE) / this.map.metresPerTile; // 1 g in px/s²
      vF -= gravityPx * SLOPE_GAIN * this.grade * dt;
    }

    // Longitudinal
    const maxSpeed = s.maxSpeed * this.condition;
    const engine = v.engine * s.accel * (0.5 + 0.5 * this.condition) * (1 - v.engineFade * Phaser.Math.Clamp(vF / maxSpeed, 0, 1));
    if (input.throttle) vF += (vF < -1 ? v.brake : engine) * dt;
    if (input.brake) vF -= (vF > 1 ? v.brake : v.reverseAccel * s.accel) * dt;
    if (input.handbrake) vF -= Math.sign(vF) * Math.min(Math.abs(vF), v.brake * 0.35 * dt);
    if (!input.throttle && !input.brake) vF -= Math.sign(vF) * Math.min(Math.abs(vF), v.rolling * dt);
    vF -= vF * s.drag * dt;
    // Soft speed caps so driving onto grass bleeds speed instead of stopping dead.
    if (vF > maxSpeed) vF += (maxSpeed - vF) * Math.min(1, 2.5 * dt);
    if (vF < -v.reverseMax) vF += (-v.reverseMax - vF) * Math.min(1, 4 * dt);
    if (v.governorKmh) vF = Math.min(vF, ((v.governorKmh / 3.6) * TILE_SIZE) / this.map.metresPerTile);

    // Lateral: grip bleeds off sideways velocity; low grip → drift.
    const grip = s.grip * v.grip * (input.handbrake ? v.handbrakeGrip : 1);
    if (this.down > 0) vF *= Math.exp(-5 * dt); // sliding along on your side
    vL *= Math.exp(-grip * dt);
    this.slip = vL;

    // Steering: needs some speed, slightly less authority at top speed, reversed when backing up.
    const authority = Math.min(1, Math.abs(vF) / v.turnFullSpeed) * (1 - 0.3 * Math.min(1, Math.abs(vF) / 190));
    const turn = input.steer * v.turnRate * authority * Math.sign(vF) * (input.handbrake ? 1.35 : 1) * dt;
    if (turn !== 0 && !this.collides(this.x, this.y, this.heading + turn)) this.heading += turn;

    this.vx = fx * vF + rx * vL + wx;
    this.vy = fy * vF + ry * vL + wy;

    const obstacle = this.obstacleAt;
    this.inObstacle = false;
    if (obstacle) this.inObstacle = this.probes.some(([px, py]) => obstacle(this.x + px * fx - py * fy, this.y + px * fy + py * fx));

    // Move per axis so we can slide along walls.
    this.impact = 0;
    const x0 = this.x;
    const y0 = this.y;
    const nx = this.x + this.vx * dt;
    if (this.collides(nx, this.y, this.heading)) {
      this.impact = Math.max(this.impact, Math.abs(this.vx));
      this.vx *= -v.bounce;
      this.vy *= 0.85;
    } else this.x = nx;
    const ny = this.y + this.vy * dt;
    if (this.collides(this.x, ny, this.heading)) {
      this.impact = Math.max(this.impact, Math.abs(this.vy));
      this.vy *= -v.bounce;
      this.vx *= 0.85;
    } else this.y = ny;

    if (v.crashImpact && this.impact > v.crashImpact) {
      this.fall('CRASH!');
    }
    if (v.railTrap && this.down <= 0 && this.speed > v.railTrap.minSpeed) {
      const rail = this.railCrossed?.(x0, y0, this.x, this.y);
      if (rail) {
        // Angle between travel direction and the rail, 0..90°.
        const cos = Math.abs(this.vx * rail.x + this.vy * rail.y) / this.speed;
        const deg = Phaser.Math.RadToDeg(Math.acos(Math.min(1, cos)));
        if (deg >= v.railTrap.minDeg && deg <= v.railTrap.maxDeg) this.fall('TRAM RAIL!');
      }
    }

    if (!v.onWater) this.updateCurbs(dt);
    if (v.roughFall) this.updateWobble(v.roughFall, dt);
    if (v.sway) this.updateSway(v.sway, input.throttle, dt);
    this.syncSprite(time);
  }

  /** Curbs: when an axle crosses between road and raised ground (sidewalk, verge), bump and lose a little speed. */
  private updateCurbs(dt: number) {
    this.bump = 0;
    this.bumpTimer = Math.max(0, this.bumpTimer - dt);
    const c = Math.cos(this.heading);
    const s = Math.sin(this.heading);
    const axle = this.spec.halfLength * 0.7;
    [axle, -axle].forEach((offset, i) => {
      const raised = isRaised(this.map.surfaceAt(this.x + c * offset, this.y + s * offset));
      const was = this.axleRaised[i];
      this.axleRaised[i] = raised;
      if (was === undefined || was === raised || this.speed < 5) return;
      const loss = (this.spec.curbLoss ?? CURB_LOSS) * (raised ? 1 : 0.4);
      this.vx *= 1 - loss;
      this.vy *= 1 - loss;
      this.bump = Math.max(this.bump, this.speed * (raised ? 1 : 0.6));
      this.bumpTimer = BUMP_TIME;
    });
  }

  private updateWobble(r: NonNullable<VehicleSpec['roughFall']>, dt: number) {
    if (this.down > 0) {
      this.wobble = 0;
      return;
    }
    if (this.bump > r.curbSpeed) return this.fall('CURB!');
    const rough = this.surface.rumble >= r.minRumble && Math.abs(this.forwardSpeed) > r.speed;
    this.wobble = rough ? this.wobble + dt / r.seconds : Math.max(0, this.wobble - dt * 2);
    if (this.wobble >= 1) this.fall('TOO BUMPY!');
  }

  /** Bike sway: rhythmic while pedalling (tied to distance, so cadence follows speed), a slow balance wobble when crawling. */
  private updateSway(sway: { amplitude: number; cycleM: number }, pedalling: boolean, dt: number) {
    const speed = Math.abs(this.forwardSpeed);
    const metres = (speed * dt * this.map.metresPerTile) / TILE_SIZE;
    this.swayPhase += (metres / sway.cycleM) * Math.PI * 2;
    this.balancePhase += dt * Math.PI * 2 * 0.8;
    const target = pedalling && this.down <= 0 ? 1 : 0.15;
    this.swayAmp += (target - this.swayAmp) * Math.min(1, dt * 4);
    const crawl = speed > 3 ? Math.max(0, 1 - speed / 45) : 0; // foot down when stopped
    this.swayOffset = sway.amplitude * (this.swayAmp * Math.sin(this.swayPhase) + crawl * 0.9 * Math.sin(this.balancePhase));
  }

  private fall(reason: string) {
    if (this.down > 0) return;
    this.down = this.spec.downTime ?? 1;
    this.downReason = reason;
  }

  private collides(x: number, y: number, heading: number) {
    const c = Math.cos(heading);
    const s = Math.sin(heading);
    if (this.spec.onWater) {
      const water = this.water;
      return !water || this.probes.some(([px, py]) => !water.isWater(x + px * c - py * s, y + px * s + py * c));
    }
    for (const [px, py] of this.probes) if (this.map.isSolidAt(x + px * c - py * s, y + px * s + py * c)) return true;
    // Lamp posts: thin round obstacles, tested against the vehicle's rotated box.
    for (const o of this.map.obstaclesNear(x, y)) {
      const dx = o.x - x;
      const dy = o.y - y;
      if (Math.abs(dx * c + dy * s) < this.spec.halfLength + LAMP_RADIUS && Math.abs(-dx * s + dy * c) < this.spec.halfWidth + LAMP_RADIUS) return true;
    }
    const obstacle = this.obstacleAt;
    if (obstacle && !this.inObstacle && this.probes.some(([px, py]) => obstacle(x + px * c - py * s, y + px * s + py * c))) return true;
    return false;
  }

  private syncSprite(time: number) {
    const step = (Math.PI * 2) / SPRITE_ANGLE_STEPS;
    // Lying on the ground: knocked a quarter-turn askew and blinking.
    const angle = Math.round(this.heading / step) * step + (this.down > 0 ? Math.PI / 2 : 0);
    this.sprite.setAlpha(this.underBridge ? 0.35 : this.down > 0 && Math.floor(time / 100) % 2 ? 0.4 : 1);
    this.shadow.setVisible(!this.underBridge);
    // Rumble on rough surfaces, scaled by speed.
    const amp = this.surface.rumble * Math.min(1, this.speed / 60);
    const jx = amp ? Math.round(Math.sin(time * 0.07) * amp) : 0;
    const jy = amp ? Math.round(Math.cos(time * 0.091) * amp) : 0;
    // Sway is sideways to the direction of travel; the shadow stays put, which reads as leaning.
    const sx = -Math.sin(this.heading) * this.swayOffset;
    const sy = Math.cos(this.heading) * this.swayOffset;
    const hop = this.bumpTimer > 0 ? -1 : 0; // lifted 1px off its shadow for a moment after a curb
    this.sprite.setPosition(Math.round(this.x + jx + sx), Math.round(this.y + jy + sy) + hop).setRotation(angle).setDepth(standDepth(this.y));
    this.shadow.setPosition(this.x + 1, this.y + 2).setRotation(angle);
  }
}
