import Phaser from 'phaser';
import { Car } from '../game/Car';
import { Controls } from '../game/input';
import { TrackMap, type TiledMap } from '../game/TrackMap';
import type { BakedGround } from '../world/BakedGround';
import { FONT, fontSafe } from '../game/font';
import { PALETTE } from '../game/palette';
import { TILE_SIZE } from '../game/tiles';
import { StreetIndex } from '../game/StreetIndex';
import { TramNetwork } from '../game/TramNetwork';
import { RoadMarkings } from '../game/RoadMarkings';
import { AddressPlates } from '../game/AddressPlates';
import { ShopSigns } from '../game/ShopSigns';
import { Terrain, type HeightFile } from '../game/Terrain';
import { NightLighting } from '../game/Lighting';
import { VEHICLES, vehicleById } from '../game/vehicles';
import { Waterway } from '../game/water';
import { latLonToPx, pxToLatLon, START_PLACES, type StartPlace } from '../game/spawns';
import { TramTraffic } from '../game/Trams';
import { Crowd } from '../game/People';
import { CyclistTraffic } from '../game/Cyclists';
import { CarTraffic } from '../game/CarTraffic';
import { GameAudio } from '../game/GameAudio';
import { StoryDirector, type StoryMode } from '../story/StoryDirector';

import { Flags, type FlagContext } from '../game/Flags';
import { pointAlong, polylineLength, type Pt } from '../game/polyline';
import type { DriveInput } from '../game/input';

/** Sound is switched off for now. Set to true to bring GameAudio back, and add "M MUTE" to the help text again. */
const AUDIO_ENABLED = false;
/** Terrain hillshade (height shadows) drawn over the map. Off for now; the height data still drives car physics. */
const HILLSHADE_ENABLED = false;

const SKID_POOL = 600;
const SKID_SLIP = 22; // px/s of sideways speed before tyres leave marks
/** Tram lines that run as NPC traffic. */
const NPC_TRAM_LINES = ['2', '3'];
const WAKE_SPEED = 15; // px/s through the water before a boat leaves a wake
const LOOKAHEAD = 0.35; // seconds of velocity the camera leads by
const STREET_LOOKUP_MS = 120;
const STOP_RADIUS = 72; // px from a tram stop node at which the sign shows the stop instead

/** Attract mode (behind the title screen): the camera glides along a tram line at this speed, px/s. */
const ATTRACT_SPEED = 28;
const IDLE_INPUT: DriveInput = { throttle: false, brake: false, steer: 0, handbrake: false };

type SignKind = 'street' | 'stop' | 'bus' | 'art';
const SIGN_STYLE: Record<SignKind, { bg: number; text: number }> = {
  street: { bg: PALETTE.signBlue, text: PALETTE.uiText }, // Swedish street sign
  stop: { bg: PALETTE.gold, text: PALETTE.ink }, // tram stop
  bus: { bg: PALETTE.busBody, text: PALETTE.ink }, // bus stop
  art: { bg: PALETTE.woodDark, text: PALETTE.uiText }, // a sight: brown, as on Swedish road signs
};

export class RaceScene extends Phaser.Scene {
  private track!: TrackMap;
  private car!: Car;
  private controls!: Controls;
  /** Dev-only: F flags the spot for review, Shift+F adds a note. */
  private flags?: Flags;
  private hudSpeed!: Phaser.GameObjects.BitmapText;
  private hudSurface!: Phaser.GameObjects.BitmapText;
  /** Position readout (map px and lat/lon) for pointing at a spot in the map editor; G toggles it. */
  private hudCoords!: Phaser.GameObjects.BitmapText;
  private hudCoordsBox!: Phaser.GameObjects.Image;
  private skids: Phaser.GameObjects.Image[] = [];
  private skidIndex = 0;
  private look = new Phaser.Math.Vector2();
  private streets!: StreetIndex;
  private sign!: Phaser.GameObjects.Container;
  private signText!: Phaser.GameObjects.BitmapText;
  private signBg!: Phaser.GameObjects.Image;
  private signBorder!: Phaser.GameObjects.Image;
  private tram!: TramNetwork;
  private streetName: string | undefined;
  private nextStreetLookup = 0;
  private lighting!: NightLighting;
  private wasDown = false;
  private trams!: TramTraffic;
  private crowd!: Crowd;
  private cyclists!: CyclistTraffic;
  private traffic!: CarTraffic;
  private audio?: GameAudio;
  /** The storyline, when a story game is running (started from the title screen). */
  private story?: StoryDirector;
  /** Running behind the title screen: no player, no HUD, the camera tours the city. */
  private attract = false;
  /** Where this race started (unset in attract mode). */
  private place?: StartPlace;
  private fadeInOnStart = false;
  private attractPath: Pt[] = [];
  private attractDist = 0;
  private attractDir = 1;

  constructor() {
    super('Race');
  }

  init(data?: { attract?: boolean; fadeIn?: boolean }) {
    this.attract = !!data?.attract;
    this.fadeInOnStart = !!data?.fadeIn;
  }

  create() {
    const mapData = this.cache.json.get('norrkoping') as TiledMap;
    this.track = new TrackMap(this, mapData, this.registry.get('baked') as BakedGround | undefined);
    this.streets = new StreetIndex(mapData);
    this.tram = new TramNetwork(mapData, this.track.metresPerTile, (x, y) => this.track.surfaceAt(x, y));
    this.track.railTiles = this.tram.railTiles;
    const heightData = this.cache.json.get('norrkoping-height') as HeightFile | undefined;
    const terrain =
      heightData && heightData.width === this.track.width && heightData.height === this.track.height
        ? new Terrain(heightData, this.bridgeMask(mapData), this.waterMask())
        : undefined;
    if (terrain && HILLSHADE_ENABLED)
      this.track.addChunkDecorator('terrain', (key, x, y, w, h) => {
        const shade = terrain.drawChunk(this, key, x, y, w, h, (px, py) => this.track.surfaceAt(px, py), (px, py) => this.track.groundAt(px, py));
        return shade && { objects: [shade], textures: [key] };
      }, { flat: true });
    const markings = new RoadMarkings(mapData);
    this.track.addChunkDecorator('markings', (key, x, y, w, h) => {
      const paint = markings.drawChunk(this, key, x, y, w, h);
      return paint && { objects: [paint], textures: [key] };
    }, { flat: true });
    this.track.addChunkDecorator('barriers', (key, x, y, w, h) => {
      const lines = this.track.barriers.drawChunk(this, key, x, y, w, h);
      return lines && { objects: [lines], textures: [key] };
    }, { flat: true });
    this.track.addChunkDecorator('furniture', (key, x, y, w, h) => {
      const things = this.track.furniture.drawChunk(this, key, x, y, w, h);
      return things && { objects: [things], textures: [key] };
    }, { flat: true });
    this.track.addChunkDecorator('furnitureTops', (key, x, y, w, h) => {
      const tops = this.track.furniture.drawTops(this, key, x, y, w, h);
      return tops && { objects: [tops], textures: [key] };
    }, { flat: false });
    this.track.addChunkDecorator('parkedCars', (_key, x, y, w, h) => {
      const cars = this.track.parkedCars.drawChunk(this, x, y, w, h);
      return cars && { objects: cars };
    }, { flat: false });
    this.track.addChunkDecorator('entrances', (key, x, y, w, h) => {
      const doors = this.track.entrances.drawChunk(this, key, x, y, w, h);
      return doors && { objects: [doors], textures: [key] };
    }, { flat: true });
    const plates = new AddressPlates(mapData);
    this.track.addChunkDecorator('plates', (key, x, y, w, h) => {
      const sign = plates.drawChunk(this, key, x, y, w, h);
      return sign && { objects: [sign], textures: [key] };
    }, { flat: true });
    const shopSigns = new ShopSigns(mapData);
    this.track.addChunkDecorator('shopSigns', (key, x, y, w, h) => {
      const sign = shopSigns.drawChunk(this, key, x, y, w, h);
      return sign && { objects: [sign], textures: [key] };
    }, { flat: true });
    this.track.addChunkDecorator('tramRails', (key, x, y, w, h) => {
      const rails = this.tram.drawChunk(this, key, x, y, w, h);
      return rails && { objects: [rails], textures: [key] };
    }, { flat: true });
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.track.destroy());
    this.streetName = undefined;
    this.skids = [];
    this.skidIndex = 0;
    this.look.set(0, 0);
    const vehicle = vehicleById(this.registry.get('vehicle'));
    const water = new Waterway(mapData, this.track);
    // A story game starts where the running mission says; otherwise at a random well-known place.
    const storyMode = this.attract ? undefined : (this.registry.get('story') as StoryMode | undefined);
    const storyState = storyMode ? StoryDirector.prepare(this, storyMode) : undefined;
    const storyStart = storyState && StoryDirector.startOf(storyState, mapData);
    this.place = this.attract || storyStart ? undefined : this.startPlace();
    let spawn = storyStart ?? (this.place ? { ...latLonToPx(mapData, this.place.lat, this.place.lon), heading: this.place.headingDeg } : this.track.spawn());
    if (vehicle.onWater) spawn = water.spawnNear(spawn.x, spawn.y) ?? spawn;
    this.car = new Car(this, this.track, vehicle, spawn.x, spawn.y, spawn.heading);
    this.car.railCrossed = (x0, y0, x1, y1) => this.tram.railCrossed(x0, y0, x1, y1);
    this.car.terrain = terrain;
    this.car.water = water;
    this.trams = new TramTraffic(this, mapData, NPC_TRAM_LINES);
    this.car.obstacleAt = (x, y) => this.trams.solidAt(x, y);
    this.crowd = new Crowd(this, this.track, mapData, this.trams);
    this.cyclists = new CyclistTraffic(this, mapData, this.crowd, this.trams, this.track);
    this.traffic = new CarTraffic(this, mapData, this.crowd, this.trams, this.track, this.cyclists);
    this.cyclists.cars = this.traffic;
    this.audio = this.attract || !AUDIO_ENABLED ? undefined : new GameAudio(this, this.car);
    this.traffic.onHonk = (x, y) => this.audio?.honk(x, y, this.car);
    this.controls = new Controls(this);

    for (let i = 0; i < SKID_POOL; i++)
      this.skids.push(this.add.image(-10, -10, 'px').setTint(PALETTE.ink).setAlpha(0.3).setDepth(5).setVisible(false));

    const cam = this.cameras.main;
    cam.setBounds(0, 0, this.track.widthPx, this.track.heightPx);
    cam.setRoundPixels(true);
    cam.startFollow(this.car, true, 0.12, 0.12);
    cam.centerOn(spawn.x, spawn.y);
    this.track.updateChunks(cam.worldView);
    cam.setBackgroundColor(PALETTE.ink);

    // Night mode persists across restarts; ?night in the URL starts at night.
    const night = (this.registry.get('night') as boolean | undefined) ?? new URLSearchParams(location.search).has('night');
    this.lighting = new NightLighting(this, this.track, night);

    this.createHud();

    this.story = storyState && storyMode
      ? new StoryDirector(this, { map: mapData, car: this.car, crowd: this.crowd, track: this.track, metresPerTile: this.track.metresPerTile, followLerp: 0.12, setNight: (n) => { if (n !== this.lighting.isNight) { this.lighting.toggle(); this.registry.set('night', this.lighting.isNight); } } }, storyState, storyMode)
      : undefined;
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.story?.destroy());

    this.input.keyboard!.on('keydown-C', () => {
      this.scene.pause();
      this.scene.launch('Credits');
    });
    this.input.keyboard!.on('keydown-R', () => this.restartHere());
    this.input.keyboard!.on('keydown-N', () => {
      this.lighting.toggle();
      this.registry.set('night', this.lighting.isNight);
    });
    this.input.keyboard!.on('keydown-G', () => {
      const on = !this.hudCoords.visible;
      this.hudCoords.setVisible(on);
      this.hudCoordsBox.setVisible(on);
      this.registry.set('coords', on);
    });
    if (import.meta.env.DEV && !this.attract) {
      this.flags = new Flags(this);
      this.input.keyboard!.on('keydown-F', (e: KeyboardEvent) => (e.shiftKey ? this.flags!.withNote(this.flagContext()) : this.flags!.quick(this.flagContext())));
    }
    this.input.keyboard!.on('keydown-V', () => {
      if (this.story) return; // the story keeps Micke in the van
      const i = VEHICLES.indexOf(this.car.spec);
      this.registry.set('vehicle', VEHICLES[(i + 1) % VEHICLES.length].id);
      this.restartHere();
    });

    if (this.attract) this.startAttractMode(mapData);
    else if (this.fadeInOnStart && !this.story?.startsBlack) cam.fadeIn(400, 0x2b, 0x2a, 0x3a);
  }

  /** Restarts at the same start place. The data must be passed: a bare `restart()` reuses the title screen's `fadeIn: true`, which means a new race. */
  private restartHere() {
    this.scene.restart({ attract: this.attract, fadeIn: false });
  }

  /** Hides the player and HUD and points the camera at a tram line to wander along. */
  private startAttractMode(map: TiledMap) {
    this.car.sprite.setVisible(false);
    this.car.shadow.setVisible(false);
    this.car.x = this.car.y = -1000; // out of the world, so its lights and hitbox stay out of the way
    for (const o of this.children.list as (Phaser.GameObjects.GameObject & Phaser.GameObjects.Components.ScrollFactor & Phaser.GameObjects.Components.Visible & Phaser.GameObjects.Components.Depth)[])
      if (o.scrollFactorX === 0 && o.depth >= 99) o.setVisible(false);
    const cam = this.cameras.main;
    cam.stopFollow();
    // The longest tram route, starting from its point nearest the middle of the map.
    const routes = (map.layers.find((l) => l.name === 'tramRoutes')?.objects ?? [])
      .filter((o) => o.polyline && o.polyline.length > 1)
      .map((o) => o.polyline!.map((p) => ({ x: o.x + p.x, y: o.y + p.y })));
    this.attractPath = routes.sort((a, b) => polylineLength(b) - polylineLength(a))[0] ?? [this.track.spawn()];
    const mid = { x: this.track.widthPx / 2, y: this.track.heightPx / 2 };
    let best = Infinity;
    for (let s = 0; s < polylineLength(this.attractPath); s += 32) {
      const p = pointAlong(this.attractPath, s);
      const d = Math.hypot(p.x - mid.x, p.y - mid.y);
      if (d < best) [best, this.attractDist] = [d, s];
    }
    const p = pointAlong(this.attractPath, this.attractDist);
    cam.centerOn(p.x, p.y);
  }

  /** Glides the camera back and forth along the attract route. */
  private updateAttractCamera(delta: number) {
    const len = polylineLength(this.attractPath);
    this.attractDist += (this.attractDir * ATTRACT_SPEED * delta) / 1000;
    if (this.attractDist > len || this.attractDist < 0) {
      this.attractDir *= -1;
      this.attractDist = Phaser.Math.Clamp(this.attractDist, 0, len);
    }
    const target = pointAlong(this.attractPath, this.attractDist);
    const cam = this.cameras.main;
    const k = 1 - Math.exp(-delta / 600); // ease, so corners in the route turn into gentle curves
    cam.centerOn(cam.midPoint.x + (target.x - cam.midPoint.x) * k, cam.midPoint.y + (target.y - cam.midPoint.y) * k);
  }

  /** What NPCs treat as the player in attract mode: a still, out-of-the-way stand-in at the view centre. */
  private attractHazard() {
    const view = this.cameras.main.worldView;
    return { x: view.centerX, y: view.centerY, vx: 0, vy: 0, heading: 0, speed: 0, spec: { ...this.car.spec, onWater: true } };
  }

  private waterMask(): Uint8Array {
    const mask = new Uint8Array(this.track.width * this.track.height);
    for (let r = 0; r < this.track.height; r++)
      for (let c = 0; c < this.track.width; c++)
        mask[r * this.track.width + c] = this.track.surfaceAt(c * TILE_SIZE + 8, r * TILE_SIZE + 8) === 'water' ? 1 : 0;
    return mask;
  }

  /** Tiles covered by the map's 'bridges' layer (drivable spans over water). */
  private bridgeMask(map: TiledMap): Uint8Array {
    const mask = new Uint8Array(this.track.width * this.track.height);
    for (const o of map.layers.find((l) => l.name === 'bridges')?.objects ?? []) {
      const c0 = Math.floor(o.x / TILE_SIZE);
      const r0 = Math.floor(o.y / TILE_SIZE);
      const c1 = Math.ceil((o.x + (o.width ?? TILE_SIZE)) / TILE_SIZE);
      const r1 = Math.ceil((o.y + (o.height ?? TILE_SIZE)) / TILE_SIZE);
      for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) if (c >= 0 && r >= 0 && c < this.track.width && r < this.track.height) mask[r * this.track.width + c] = 1;
    }
    // Decks of oblique bridges (vector shapes over water tiles).
    for (let r = 0; r < this.track.height; r++)
      for (let c = 0; c < this.track.width; c++)
        if (this.track.groundAt(c * TILE_SIZE + 8, r * TILE_SIZE + 8) === 'water' && this.track.shapes.bridgeAt(c * TILE_SIZE + 8, r * TILE_SIZE + 8)) mask[r * this.track.width + c] = 1;
    return mask;
  }

  private text(x: number, y: number, s: string, color: number = PALETTE.uiText) {
    return this.add.bitmapText(x, y, FONT.key, fontSafe(s)).setTint(color).setScrollFactor(0).setDepth(100);
  }

  /**
   * A new race (from the title screen) starts at a random well-known place, not the same as last
   * time; resets (R) and vehicle changes (V) keep you where you are.
   */
  private startPlace(): StartPlace {
    const last = this.registry.get('startPlace') as number | undefined;
    if (last !== undefined && !this.fadeInOnStart) return START_PLACES[last];
    const options = START_PLACES.map((_, i) => i).filter((i) => i !== last);
    const i = options[Math.floor(Math.random() * options.length)];
    this.registry.set('startPlace', i);
    return START_PLACES[i];
  }

  private createHud() {
    const { width, height } = this.scale;
    this.add.image(0, 0, 'px').setOrigin(0).setDisplaySize(68, 17).setTint(PALETTE.uiBg).setAlpha(0.75).setScrollFactor(0).setDepth(99);
    this.hudSpeed = this.text(3, 2, '000 KM/H', PALETTE.uiAccent);
    this.hudSurface = this.text(3, 9, '');
    const coordsOn = (this.registry.get('coords') as boolean | undefined) ?? true;
    this.hudCoordsBox = this.add.image(0, 17, 'px').setOrigin(0).setDisplaySize(72, 15).setTint(PALETTE.uiBg).setAlpha(0.75).setScrollFactor(0).setDepth(99).setVisible(coordsOn);
    this.hudCoords = this.text(3, 19, '').setVisible(coordsOn);

    const credit = this.text(2, height - 8, '(C) OPENSTREETMAP CONTRIBUTORS').setAlpha(0.7);
    this.add.image(0, height - 9, 'px').setOrigin(0).setDisplaySize(credit.width + 4, 9).setTint(PALETTE.uiBg).setAlpha(0.5).setScrollFactor(0).setDepth(99);

    const hint = this.text(0, 24, `${this.place ? `${this.place.name}\n` : ''}${this.car.spec.name}\n\nARROWS/WASD DRIVE\nSPACE HANDBRAKE\nV VEHICLE  N NIGHT\nG COORDS${import.meta.env.DEV ? '  F FLAG' : ''}${this.registry.get('story') ? '  M MUTE' : ''}\nR RESET  C CREDITS`);
    hint.setX(Math.round((width - hint.width) / 2)).setCenterAlign();
    const box = this.add.image(hint.x - 4, hint.y - 3, 'px').setOrigin(0).setDisplaySize(hint.width + 8, hint.height + 5)
      .setTint(PALETTE.uiBg).setAlpha(0.8).setScrollFactor(0).setDepth(99);
    this.time.delayedCall(5000, () => this.tweens.add({ targets: [hint, box], alpha: 0, duration: 600 }));

    // Street sign, top right: white text on blue with a white rim, like a Swedish street sign.
    this.signBorder = this.add.image(0, 0, 'px').setOrigin(0).setTint(PALETTE.uiText);
    this.signBg = this.add.image(1, 1, 'px').setOrigin(0).setTint(PALETTE.signBlue);
    this.signText = this.add.bitmapText(4, 3, FONT.key, '').setTint(PALETTE.uiText);
    this.sign = this.add.container(0, -20, [this.signBorder, this.signBg, this.signText]).setScrollFactor(0).setDepth(100);
  }

  private setStreet(name: string | undefined, kind: SignKind = 'street') {
    const id = name && `${kind}:${name}`;
    if (id === this.streetName) return;
    this.streetName = id;
    const { width } = this.scale;
    this.tweens.killTweensOf(this.sign);
    const show = () => {
      if (!name) return;
      this.signText.setText(fontSafe(name)).setTint(SIGN_STYLE[kind].text);
      this.signBg.setTint(SIGN_STYLE[kind].bg);
      const w = this.signText.width + 8;
      const h = FONT.cellHeight + 5;
      this.signBorder.setDisplaySize(w, h);
      this.signBg.setDisplaySize(w - 2, h - 2);
      this.sign.setPosition(width - w - 3, -h - 2);
      this.tweens.add({ targets: this.sign, y: 3, duration: 180, ease: 'Back.Out' });
    };
    // Slide the old sign out, then the new one in.
    if (this.sign.y > -10) this.tweens.add({ targets: this.sign, y: -20, duration: 120, ease: 'Quad.In', onComplete: show });
    else show();
  }

  update(time: number, delta: number) {
    const car = this.car;
    if (this.attract) this.updateAttractCamera(delta);
    const input = this.attract || this.story?.locked ? IDLE_INPUT : this.controls.read();
    this.story?.update(time, delta);
    this.trams.update(delta, car);
    car.update(input, delta, time);
    this.audio?.update(delta, car, input, this.trams.bell);
    // Knocking someone over costs a little speed.
    const view = this.cameras.main.worldView;
    const night = this.lighting.night;
    const hazard = this.attract ? this.attractHazard() : car;
    const knocked = this.crowd.update(delta, view, hazard, night) + this.cyclists.update(delta, view, hazard, night);
    if (knocked > 0) {
      car.vx *= 0.8;
      car.vy *= 0.8;
    }
    this.traffic.update(delta, view, hazard, night);
    this.story?.damage(time, car.impact, knocked);
    this.track.updateChunks(this.cameras.main.worldView);
    this.track.updateSignals(time);

    // Camera leads the car a little in the direction of travel.
    const k = 1 - Math.exp(-delta / 250);
    this.look.x += (car.vx * LOOKAHEAD - this.look.x) * k;
    this.look.y += (car.vy * LOOKAHEAD - this.look.y) * k;
    this.cameras.main.setFollowOffset(-this.look.x, -this.look.y);
    if (car.down > 0 && !this.wasDown) this.cameras.main.shake(200, 0.012);
    this.wasDown = car.down > 0;
    if (car.impact > 45) this.cameras.main.shake(120, Math.min(0.02, car.impact / 6000));
    else if (car.bump > 20) this.cameras.main.shake(70, Math.min(0.005, car.bump / 40000));

    // Lamp posts draw over the car when it's behind (north of) them, under it otherwise.
    for (const pole of this.track.poleSprites) pole.setDepth(pole.y > car.y ? 11 : 9.5);
    this.lighting.update(delta, car, input.brake && car.forwardSpeed > 5, this.trams.trams.map((t) => t.lights), this.cyclists.lights, this.traffic.lights);

    if (car.spec.wake) {
      if (Math.abs(car.forwardSpeed) > WAKE_SPEED && !car.underBridge) this.dropWake();
    } else if (Math.abs(car.slip) > SKID_SLIP || (input.handbrake && car.speed > 30)) this.dropSkids();

    const kmh = Math.abs(car.forwardSpeed) * (this.track.metresPerTile / TILE_SIZE) * 3.6;
    this.hudSpeed.setText(String(Math.round(kmh)).padStart(3, '0') + ' KM/H');
    this.hudSurface.setText(
      car.down > 0
        ? car.downReason
        : car.wobble > 0.35
          ? 'WOBBLY!'
          : this.trams.bell
            ? 'DING DING!'
            : Math.abs(car.grade) >= 0.02
              ? `${car.surface.label} ${car.grade > 0 ? '+' : '-'}${Math.round(Math.abs(car.grade) * 100)}%`
              : car.surface.label,
    );

    if (this.hudCoords.visible) {
      const ll = pxToLatLon(this.cache.json.get('norrkoping') as TiledMap, car.x, car.y);
      this.hudCoords.setText(`${Math.round(car.x)},${Math.round(car.y)}\n${ll.lat.toFixed(5)},${ll.lon.toFixed(5)}`);
    }

    if (time >= this.nextStreetLookup) {
      this.nextStreetLookup = time + STREET_LOOKUP_MS;
      const stop = this.tram.stopNear(car.x, car.y, STOP_RADIUS);
      const street = this.streets.at(car.x, car.y);
      const label = stop ? undefined : this.track.furniture.labelNear(car.x, car.y);
      if (stop) this.setStreet(stop.name, 'stop');
      else if (label) this.setStreet(label.text, label.kind);
      else this.setStreet(street);
    }
  }

  private flagContext(): FlagContext {
    const car = this.car;
    const ll = pxToLatLon(this.cache.json.get('norrkoping') as TiledMap, car.x, car.y);
    return {
      x: Math.round(car.x),
      y: Math.round(car.y),
      lat: Math.round(ll.lat * 1e7) / 1e7,
      lon: Math.round(ll.lon * 1e7) / 1e7,
      street: this.streets.at(car.x, car.y),
      surface: car.surface.label,
      vehicle: car.spec.id,
      headingDeg: Math.round(Phaser.Math.RadToDeg(car.heading)),
      speedKmh: Math.round(Math.abs(car.forwardSpeed) * (this.track.metresPerTile / TILE_SIZE) * 3.6),
      night: this.lighting.isNight,
      zoom: this.scale.displayScale ? Math.round(1 / this.scale.displayScale.x) : 1,
    };
  }

  /** Dark pixels under the rear wheels, recycled from a fixed pool. */
  /** Light pixels fanning out behind a boat's stern, from the same recycled pool as skid marks. */
  private dropWake() {
    const { heading, x, y, spec } = this.car;
    const c = Math.cos(heading);
    const s = Math.sin(heading);
    const back = -spec.halfLength;
    for (const side of [-1, 1]) {
      const spread = side * spec.halfWidth * (0.3 + Math.random() * 0.5);
      const skid = this.skids[this.skidIndex];
      this.skidIndex = (this.skidIndex + 1) % SKID_POOL;
      skid.setPosition(Math.round(x + back * c - spread * s), Math.round(y + back * s + spread * c)).setTint(PALETTE.waterLight).setAlpha(0.8).setVisible(true);
      this.tweens.killTweensOf(skid);
      this.tweens.add({ targets: skid, alpha: 0, duration: 1500 });
    }
  }

  private dropSkids() {
    const c = Math.cos(this.car.heading);
    const s = Math.sin(this.car.heading);
    for (const [wx, wy] of this.car.spec.skidWheels) {
      const skid = this.skids[this.skidIndex];
      this.skidIndex = (this.skidIndex + 1) % SKID_POOL;
      skid.setPosition(Math.round(this.car.x + wx * c - wy * s), Math.round(this.car.y + wx * s + wy * c)).setVisible(true);
    }
  }
}
