import { Landmarks } from './Landmarks';
import { ChunkStats } from './ChunkStats';
import type { World } from '../world/World';
import type { BakedGround } from '../world/BakedGround';
import Phaser from 'phaser';
import { SHOPS, shopOfTileId } from './shops';
import { standDepth } from '../world/depth';
import { BUILDING_STYLES, buildingTile, decorRowsBelow, FACADES, TILE_SHEET, treeTrunk, STOREFRONTS, isBikeLaneId, LIB_GLASS, surfaceOfTileId, T, TILE_COUNT, TILE_SIZE, waterDiagWater, type Surface } from './tiles';
import { PALETTE } from './palette';
import { PointIndex } from './PointIndex';
import { SIGN_FOOT_ROW, SIGN_H, SIGN_W, SIGNAL_FRAME0, PED_SIGNAL_FRAME0, signalState, pedestrianState, type SignalState } from './signs';
import { SURFACES } from './surfaces';
import { BuildingEdges } from './BuildingEdges';
import { GroundShapes } from './GroundShapes';
import { VectorOverlay } from './VectorOverlay';
import { SurfaceFields, fieldSurface, groundSurface, type Field } from './SurfaceField';
import { Barriers } from './Barriers';
import { Furniture } from './Furniture';
import { ParkedCars } from './ParkedCars';
import { Entrances } from './Entrances';
import { ShapeIndex, areasOfMap, islandsOfMap, shapesOfMap } from './ShapeIndex';

const SURFACE_LIST = Object.keys(SURFACES) as Surface[];
/** Chunk edge in tiles. Only chunks near the camera exist as Phaser tilemaps. */
const CHUNK = 32;
const CHUNK_PX = CHUNK * TILE_SIZE;

// The subset of the Tiled JSON format we read.
interface TiledProperty {
  name: string;
  type: string;
  value: unknown;
}
interface TiledObject {
  id: number;
  name: string;
  type: string;
  x: number;
  y: number;
  point?: boolean;
  width?: number;
  height?: number;
  polyline?: { x: number; y: number }[];
  polygon?: { x: number; y: number }[];
  properties?: TiledProperty[];
}
interface TiledLayer {
  name: string;
  type: 'tilelayer' | 'objectgroup';
  data?: number[];
  objects?: TiledObject[];
}
export interface TiledMap {
  width: number;
  height: number;
  properties?: TiledProperty[];
  tilesets: { firstgid: number; tiles?: { id: number; properties?: TiledProperty[] }[] }[];
  layers: TiledLayer[];
}

export interface Lamp {
  x: number; // foot of the post
  y: number;
  seed: number; // 0–1, staggers switch-on time
}

export interface Glow {
  x: number;
  y: number;
  kind: 'window' | 'shop';
  seed: number;
}

export interface SignPost {
  x: number; // foot of the post
  y: number;
  frame: number;
  kind: string;
  value?: number;
  /** Travel direction of the traffic the sign is for, radians. */
  facing: number;
  /** Signals only: phase group at its junction, number of groups there, and the junction's cycle offset (s). */
  group?: number;
  groups?: number;
  offsetS?: number;
}

/** Colours of the signal states (red, yellow, green), for the night glow. */
export const SIGNAL_COLOURS = [PALETTE.glowRed, PALETTE.glowYellow, PALETTE.glowGreen, PALETTE.glowAmber];

/** Collision radius of a lamp post (and sign post), px. */
export const LAMP_RADIUS = 1.5;

interface Chunk {
  /** The ground tiles; only when the ground is drawn live (a baked chunk is one picture). */
  map?: Phaser.Tilemaps.Tilemap;
  /** What the vector shapes make of each pixel (undefined when no shape reaches the chunk). */
  field?: Field;
  objects: Phaser.GameObjects.GameObject[];
  textures: string[];
}

/** Draws something extra for one chunk. `key` is unique per chunk and decorator, for texture names. */
export type ChunkDecorator = (key: string, x: number, y: number, w: number, h: number) => ChunkExtras | undefined;

export interface ChunkExtras {
  objects: Phaser.GameObjects.GameObject[];
  textures?: string[];
}

export const prop = <T>(props: TiledProperty[] | undefined, name: string) =>
  props?.find((p) => p.name === name)?.value as T | undefined;

/**
 * The Tiled map, rendered in chunks around the camera (a single Phaser tilemap of
 * ~650×650 tiles × 2 layers would be ~850k Tile objects), plus a flat per-tile
 * surface lookup. Surfaces come from the tileset's `surface` tile property
 * (editable in Tiled), falling back to the built-in tile table. A decor tile with a
 * solid surface (steeples, statues) overrides the ground below it; a tree is solid only at its trunk.
 */
export class TrackMap implements World {
  readonly width: number;
  readonly height: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly metresPerTile: number;
  private readonly ground: number[];
  private readonly decor: number[];
  private readonly firstgid: number;
  private readonly surfaces: Uint8Array;
  /** Tree trunks by tile index: the solid pixels of a tree, [x, y, w, h] in tile px (treeTrunk in tiles.ts). */
  private readonly trunks = new Map<number, [number, number, number, number]>();
  private readonly buildingEdges: BuildingEdges;
  private readonly groundShapes: GroundShapes;
  /** Roads and bike lanes at an angle to the grid, drawn as vectors (see VectorOverlay). */
  readonly shapes: ShapeIndex;
  private readonly vectorOverlay: VectorOverlay;
  private readonly fields: SurfaceFields;
  /** Fences, walls, hedges, bollards: thin solid lines (see Barriers). */
  readonly barriers: Barriers;
  /** Benches, bins, shelters, post boxes...: small objects, the sturdy ones solid (see Furniture). */
  readonly furniture: Furniture;
  readonly parkedCars: ParkedCars;
  /** The Kaktusplanteringen (see Landmarks). */
  readonly landmarks: Landmarks;
  /** Set by the story: more solid things (police cars at a cordon). */
  extraSolid?: (x: number, y: number) => boolean;
  /** Stoops and canopies at doors, and their night lights (see Entrances). */
  readonly entrances: Entrances;
  private readonly chunks = new Map<string, Chunk>();
  /** 1 where tram rails cross the tile (set by TramNetwork). */
  railTiles?: Uint8Array;
  /** Extra things built with each chunk (e.g. tram rails), added with `addChunkDecorator`. */
  private readonly chunkDecorators: { name: string; draw: ChunkDecorator; flat: boolean }[] = [];
  /** Baked chunk pictures still loading. */
  private imagesPending = 0;
  /** How long each stage of a chunk build takes (see ChunkStats). */
  readonly buildStats = new ChunkStats();
  readonly lamps: PointIndex<Lamp>;
  readonly glows: PointIndex<Glow>;
  readonly signs: PointIndex<SignPost>;
  /** Traffic signal heads that currently exist, with the post data they cycle by. */
  private readonly signalSprites = new Map<Phaser.GameObjects.Image, SignPost>();

  constructor(
    private readonly scene: Phaser.Scene,
    readonly data: TiledMap,
    /** When given, the flat ground is the baked picture and `surfaceAt` reads the baked grid (see BakedGround). */
    private readonly baked?: BakedGround,
  ) {
    if (baked && (baked.meta.chunkPx !== CHUNK_PX || baked.meta.width !== data.width * TILE_SIZE || baked.meta.height !== data.height * TILE_SIZE))
      throw new Error('The baked world does not fit this map: run npm run bake');
    this.width = data.width;
    this.height = data.height;
    this.widthPx = this.width * TILE_SIZE;
    this.heightPx = this.height * TILE_SIZE;
    this.metresPerTile = prop<number>(data.properties, 'metresPerTile') ?? 2.25;
    this.ground = this.layer('ground').data!;
    this.decor = this.layer('decor').data ?? [];
    this.landmarks = new Landmarks(scene, data);
    this.landmarks.clearDecor(this.decor, this.width);
    // The Kaktus bed is part of the baked picture.
    if (!baked) this.landmarks.create();

    const tileset = data.tilesets[0];
    this.firstgid = tileset.firstgid;
    const surfaceByGid = new Map<number, Surface>();
    for (const t of tileset.tiles ?? []) {
      const s = prop<Surface>(t.properties, 'surface');
      if (s) surfaceByGid.set(t.id + tileset.firstgid, s);
    }
    const surfaceOfGid = (gid: number) => (gid > 0 ? (surfaceByGid.get(gid) ?? surfaceOfTileId(gid - this.firstgid)) : undefined);

    this.buildingEdges = new BuildingEdges(scene, this.ground, this.firstgid, this.width, this.height);
    this.groundShapes = new GroundShapes(scene, data, this.ground, this.firstgid, this.width, this.height);
    this.shapes = new ShapeIndex(shapesOfMap(data), islandsOfMap(data), areasOfMap(data));
    this.barriers = new Barriers(data);
    this.furniture = new Furniture(data);
    this.parkedCars = new ParkedCars(data);
    this.entrances = new Entrances(data);
    this.vectorOverlay = new VectorOverlay(scene);
    this.fields = new SurfaceFields(this.shapes, this.ground, this.firstgid, this.width, this.height);
    this.surfaces = new Uint8Array(this.width * this.height);
    for (let i = 0; i < this.surfaces.length; i++) {
      let s = surfaceOfGid(this.ground[i]) ?? 'paving';
      const d = surfaceOfGid(this.decor[i]);
      // Steeples and statues make their tile solid; a tree only its trunk (`trunks`), so cars and people pass under the crown.
      if (d && d !== 'tree' && SURFACES[d].solid) s = d;
      const trunk = this.decor[i] > 0 ? treeTrunk(this.decor[i] - this.firstgid) : undefined;
      if (trunk) this.trunks.set(i, trunk);
      // Roads and lanes over open ground stay out of this per-tile surface: `surfaceAt` asks the pixel field (or the shapes) for them, since a
      // tile whose centre was on a lane made its whole 16 px drive like asphalt, verge included.
      this.surfaces[i] = SURFACE_LIST.indexOf(s);
    }

    const lamps = (data.layers.find((l) => l.name === 'lights')?.objects ?? [])
      .filter((o) => o.type === 'street_lamp')
      .map((o) => ({ x: o.x, y: o.y, seed: hash01(o.x, o.y) }));
    this.lamps = new PointIndex(lamps);

    // Night glows: every storefront, and some upper-floor windows.
    const shopGids = new Set<number>();
    const windowGids = new Set<number>();
    for (let id = 0; id < TILE_COUNT; id++) {
      const bt = buildingTile(id);
      if (bt?.part === 'lower' && STOREFRONTS.includes(FACADES[bt.index])) shopGids.add(id + this.firstgid);
      else if ((bt?.part === 'upper' || bt?.part === 'mid') && BUILDING_STYLES[bt.index] !== 'church') windowGids.add(id + this.firstgid);
    }
    for (const id of LIB_GLASS) windowGids.add(id + this.firstgid);
    const glows: Glow[] = [];
    for (let i = 0; i < this.ground.length; i++) {
      const c = i % this.width;
      const r = Math.floor(i / this.width);
      const seed = hash01(c, r);
      if (shopGids.has(this.ground[i])) glows.push({ x: c * TILE_SIZE + 8, y: r * TILE_SIZE + 11, kind: 'shop', seed });
      else if (windowGids.has(this.ground[i]) && seed < 0.4) glows.push({ x: c * TILE_SIZE + 8, y: r * TILE_SIZE + 9, kind: 'window', seed });
      // Named shop fronts (decor strips along an east/west roof edge) light the street on their side; one seed per shop so a front switches on as a whole.
      const shop = shopOfTileId(this.decor[i] - this.firstgid);
      if (shop) glows.push({ x: c * TILE_SIZE + (SHOPS[shop.slot].facing === 'W' ? 2 : 14), y: r * TILE_SIZE + 2, kind: 'shop', seed: hash01(shop.slot, 99) });
    }
    glows.push(...this.entrances.glows());
    this.glows = new PointIndex(glows);

    const signs: SignPost[] = (data.layers.find((l) => l.name === 'signs')?.objects ?? []).map((o) => {
      const facingDeg = prop<number>(o.properties, 'facing') ?? 0;
      // Signals at one junction share a cycle, offset by the OSM node id.
      const node = Number(/node\/(\d+)/.exec(prop<string>(o.properties, 'osm') ?? '')?.[1] ?? 0);
      return {
        x: o.x,
        y: o.y,
        kind: o.type,
        frame: prop<number>(o.properties, 'frame') ?? 0,
        value: prop<number>(o.properties, 'value'),
        facing: (facingDeg * Math.PI) / 180,
        group: prop<number>(o.properties, 'group'),
        groups: prop<number>(o.properties, 'groups'),
        offsetS: hash01(node % 9973, 7) * 60,
      };
    });
    this.signs = new PointIndex(signs);
  }

  /** Colour state of a signal head at `timeMs` (see SignalState). */
  signalAt(sign: SignPost, timeMs: number): SignalState {
    return signalState(sign.group ?? 0, sign.groups ?? 2, sign.offsetS ?? 0, timeMs / 1000);
  }

  /** Switches the lamps of the loaded signal heads. */
  updateSignals(timeMs: number) {
    for (const [sprite, sign] of this.signalSprites)
      sprite.setFrame(sign.kind === 'ped_signal' ? PED_SIGNAL_FRAME0 + this.pedestrianWalkAt(sign, timeMs) : SIGNAL_FRAME0 + this.signalAt(sign, timeMs));
  }

  /** 1 while pedestrians may cross at this signal, else 0. */
  pedestrianWalkAt(sign: SignPost, timeMs: number) {
    return pedestrianState(sign.group ?? 0, sign.groups ?? 2, sign.offsetS ?? 0, timeMs / 1000);
  }

  /** Nearest pedestrian signal head within `r` px of (x, y): the one that controls a crossing there. */
  pedSignalNear(x: number, y: number, r = 26): SignPost | undefined {
    let best: SignPost | undefined;
    let bestD = r;
    for (const s of this.signs.query(x - r, y - r, x + r, y + r)) {
      const d = s.kind === 'ped_signal' ? Math.hypot(s.x - x, s.y - y) : Infinity;
      if (d < bestD) [best, bestD] = [s, d];
    }
    return best;
  }

  /**
   * Distance ahead (px) to a traffic signal that tells traffic at (x, y) heading (fx, fy) to stop, within `reach`;
   * undefined if there is none. Heads stand at the stop line, to the right of the road. A yellow too close to
   * stop for doesn't count.
   */
  stopSignalAhead(x: number, y: number, fx: number, fy: number, timeMs: number, reach: number): number | undefined {
    const R = reach + 56;
    let best: number | undefined;
    for (const s of this.signs.query(x - R, y - R, x + R, y + R)) {
      if (s.kind !== 'signal' || Math.cos(s.facing) * fx + Math.sin(s.facing) * fy < 0.8) continue;
      const dx = s.x - x;
      const dy = s.y - y;
      const ahead = dx * fx + dy * fy;
      const right = -dx * fy + dy * fx; // right of travel (y down)
      if (ahead <= 0 || ahead > reach || right < -4 || right > 56) continue;
      const state = this.signalAt(s, timeMs);
      if (state === 2 || (state === 1 && ahead < 18)) continue;
      if (best === undefined || ahead < best) best = ahead;
    }
    return best;
  }

  /** Lamp and sign posts close enough to matter for collision at (x, y). */
  obstaclesNear(x: number, y: number, r = 16): { x: number; y: number }[] {
    return [...this.lamps.query(x - r, y - r, x + r, y + r), ...this.signs.query(x - r, y - r, x + r, y + r)];
  }

  layer(name: string): TiledLayer {
    const l = this.data.layers.find((l) => l.name === name);
    if (!l) throw new Error(`Map has no layer "${name}"`);
    return l;
  }

  surfaceAt(x: number, y: number): Surface {
    if (this.baked) return this.baked.grid.surfaceAt(x, y);
    const c = Math.floor(x / TILE_SIZE);
    const r = Math.floor(y / TILE_SIZE);
    if (c < 0 || r < 0 || c >= this.width || r >= this.height) return 'building';
    const trunk = this.trunks.get(r * this.width + c);
    if (trunk) {
      const [tx, ty] = [x - c * TILE_SIZE, y - r * TILE_SIZE];
      if (tx >= trunk[0] && tx < trunk[0] + trunk[2] && ty >= trunk[1] && ty < trunk[1] + trunk[3]) return 'tree';
    }
    const gid = this.ground[r * this.width + c] - this.firstgid;
    if (gid >= T.ROAD_ASPHALT_WATER_DIAG && waterDiagWater(gid, x, y)) return 'water';
    const tile = SURFACE_LIST[this.surfaces[r * this.width + c]];
    // A refuge or splitter island is paving even where the tile under it is classed as road.
    if (tile === 'asphalt' && this.shapes.islands.length > 0 && this.shapes.inIsland(x, y)) return 'paving';
    // The vector shapes' own answer (roads over open ground, decks and shore pixels over water), shared with the renderer.
    const field = this.chunks.get(`${Math.floor(c / CHUNK)},${Math.floor(r / CHUNK)}`)?.field;
    // Not on a tile that is solid or special by its decor (trees, statues): those win, as they always did.
    const open = tile === 'paving' || tile === 'grass' || tile === 'water';
    const own = field && open ? (fieldSurface(field, x, y) ?? groundSurface(field, x, y)) : undefined;
    if (own) return own;
    // A chunk not built yet has no field: the shapes give the same roads to the pixel, without the gap closing and islands.
    if (!field && (tile === 'paving' || tile === 'grass')) return this.shapes.islands.length > 0 && this.shapes.inIsland(x, y) ? tile : (this.vectorSurface(x, y) ?? tile);
    // A bike path that squeezes past a wall or the quay stays drivable along its centreline (the tile grid is coarser than the path).
    if (tile === 'water' || tile === 'building') return this.shapes.laneCoreAt(x, y) ? 'asphalt' : tile;
    return tile;
  }

  /** Has the chunk under this pixel been built, so `surfaceAt` there is the final answer (the pixel field is in place)? */
  readyAt(x: number, y: number) {
    if (this.baked) return true;
    return !!this.chunks.get(`${Math.floor(x / CHUNK_PX)},${Math.floor(y / CHUNK_PX)}`)?.field;
  }

  /** Surface of the tile under a pixel, ignoring vector roads and bridge decks: water stays water under a bridge (boats). */
  groundAt(x: number, y: number): Surface {
    const c = Math.floor(x / TILE_SIZE);
    const r = Math.floor(y / TILE_SIZE);
    if (c < 0 || r < 0 || c >= this.width || r >= this.height) return 'building';
    return SURFACE_LIST[this.surfaces[r * this.width + c]];
  }

  /** Surface of a vector road or lane at the pixel, if it is on one. */
  private vectorSurface(x: number, y: number): Surface | undefined {
    const kind = this.shapes.kindAt(x, y);
    // Gravel paths are narrow: the tile stays open ground (paving/grass) so the pixel field decides, as for water.
    return kind === 'cobble' ? 'cobble' : kind === 'walkway' ? 'paving' : kind === 'gravel' || kind === 'footway' || kind === 'steps' || kind === 'boardwalk' ? undefined : kind ? 'asphalt' : undefined;
  }

  cobbleCarriagewayAt(x: number, y: number) {
    return this.shapes.cobbleRoadAt(x, y);
  }

  /** Is there a bike lane tile at this pixel? */
  bikeLaneAt(x: number, y: number) {
    const c = Math.floor(x / TILE_SIZE);
    const r = Math.floor(y / TILE_SIZE);
    return c >= 0 && r >= 0 && c < this.width && r < this.height && (isBikeLaneId(this.ground[r * this.width + c] - this.firstgid) || this.shapes.kindAt(x, y) === 'lane');
  }

  onRailsAt(x: number, y: number) {
    const c = Math.floor(x / TILE_SIZE);
    const r = Math.floor(y / TILE_SIZE);
    return !!this.railTiles && c >= 0 && r >= 0 && c < this.width && r < this.height && this.railTiles[r * this.width + c] === 1;
  }

  isSolidAt(x: number, y: number) {
    return SURFACES[this.surfaceAt(x, y)].solid || this.barriers.solidAt(x, y) || this.furniture.solidAt(x, y) || this.landmarks.solidAt(x, y) || !!this.extraSolid?.(x, y) || this.parkedCars.solidAt(x, y) || (this.shapes.islands.length > 0 && this.shapes.inIsland(x, y));
  }

  spawn(): { x: number; y: number; heading: number } {
    const obj = this.layer('objects').objects?.find((o) => o.name === 'spawn');
    return { x: obj?.x ?? this.widthPx / 2, y: obj?.y ?? this.heightPx / 2, heading: prop<number>(obj?.properties, 'heading') ?? 0 };
  }

  /** Create chunks that overlap the camera (plus a margin) and drop ones that are far away. */
  updateChunks(view: Phaser.Geom.Rectangle) {
    const margin = CHUNK_PX / 2;
    const c0 = Math.max(0, Math.floor((view.x - margin) / CHUNK_PX));
    const c1 = Math.min(Math.ceil(this.width / CHUNK) - 1, Math.floor((view.right + margin) / CHUNK_PX));
    const r0 = Math.max(0, Math.floor((view.y - margin) / CHUNK_PX));
    const r1 = Math.min(Math.ceil(this.height / CHUNK) - 1, Math.floor((view.bottom + margin) / CHUNK_PX));
    for (let cy = r0; cy <= r1; cy++) for (let cx = c0; cx <= c1; cx++) if (!this.chunks.has(`${cx},${cy}`)) this.buildChunk(cx, cy);
    for (const [key, chunk] of this.chunks) {
      const [cx, cy] = key.split(',').map(Number);
      if (cx < c0 - 1 || cx > c1 + 1 || cy < r0 - 1 || cy > r1 + 1) this.destroyChunk(key, chunk);
    }
  }

  /** `flat`: what it draws lies flat under everything that moves (depth < 5), so it is part of the baked picture and skipped when baked. */
  addChunkDecorator(name: string, draw: ChunkDecorator, opts: { flat: boolean }) {
    this.chunkDecorators.push({ name, draw, flat: opts.flat });
  }

  /** Resolves once every baked chunk picture asked for so far has loaded (for tests and the audit). */
  async whenLoaded() {
    while (this.imagesPending > 0) await new Promise((r) => setTimeout(r, 10));
  }

  /** Removes every chunk (call before the scene restarts so overlay textures are freed). */
  destroy() {
    for (const [key, chunk] of this.chunks) this.destroyChunk(key, chunk);
  }

  private destroyChunk(key: string, chunk: Chunk) {
    chunk.map?.destroy();
    for (const o of chunk.objects) {
      this.signalSprites.delete(o as Phaser.GameObjects.Image);
      o.destroy();
    }
    for (const t of chunk.textures) this.scene.textures.remove(t);
    this.chunks.delete(key);
  }

  private buildChunk(cx: number, cy: number) {
    const t0 = performance.now();
    this.buildChunkStages(cx, cy);
    this.buildStats.chunkDone(performance.now() - t0);
  }

  private buildChunkStages(cx: number, cy: number) {
    const stats = this.buildStats;
    const w = Math.min(CHUNK, this.width - cx * CHUNK);
    const h = Math.min(CHUNK, this.height - cy * CHUNK);
    const [x0, y0] = [cx * CHUNK_PX, cy * CHUNK_PX];
    const chunk: Chunk = { objects: [], textures: [] };
    if (!this.baked) {
      const tilemapT0 = performance.now();
      const map = this.scene.make.tilemap({ tileWidth: TILE_SIZE, tileHeight: TILE_SIZE, width: w, height: h });
      const tileset = map.addTilesetImage('tiles', 'tiles', TILE_SIZE, TILE_SIZE, 0, 0, this.firstgid)!;
      // A plain TilemapLayer: the GPU tilemap layer rendered as a flat colour over everything in Phaser 4.2.1.
      const ground = map.createBlankLayer('ground', tileset, x0, y0, w, h)!;
      for (let r = 0; r < h; r++)
        for (let c = 0; c < w; c++) {
          const g = this.ground[(cy * CHUNK + r) * this.width + cx * CHUNK + c];
          if (g > 0) ground.putTileAt(g, c, r);
        }
      chunk.map = map;
      stats.add('tilemap', performance.now() - tilemapT0);
    }
    stats.time('props', () => this.addProps(cx, cy, w, h, chunk));
    if (this.baked) {
      this.chunks.set(`${cx},${cy}`, chunk);
      stats.time('bakedImage', () => this.addBakedImage(cx, cy, chunk));
      this.decorate(cx, cy, chunk, false);
      return;
    }
    const outlines = stats.time('groundShapes.compute', () => this.groundShapes.compute(x0, y0, w * TILE_SIZE, h * TILE_SIZE));
    chunk.field = stats.time('surfaceField', () => this.fields.build(x0, y0, w * TILE_SIZE, h * TILE_SIZE, outlines));
    // Registered now (not at the end): the chunk decorators (terrain shading) ask `surfaceAt`, which reads this field.
    this.chunks.set(`${cx},${cy}`, chunk);
    const gEdges = outlines && stats.time('groundShapes.paint', () => this.groundShapes.paint(`ground-edges-${cx}-${cy}`, outlines));
    if (gEdges) {
      chunk.objects.push(gEdges);
      chunk.textures.push(`ground-edges-${cx}-${cy}`);
    }
    const field = chunk.field;
    const laneEdges = field && stats.time('vectorOverlay', () => this.vectorOverlay.drawChunk(`vector-${cx}-${cy}`, field));
    if (laneEdges) {
      chunk.objects.push(laneEdges);
      chunk.textures.push(`vector-${cx}-${cy}`);
    }
    const bEdges = stats.time('buildingEdges', () => this.buildingEdges.drawChunk(`building-edges-${cx}-${cy}`, x0, y0, w * TILE_SIZE, h * TILE_SIZE));
    if (bEdges) {
      chunk.objects.push(bEdges);
      chunk.textures.push(`building-edges-${cx}-${cy}`);
    }
    this.decorate(cx, cy, chunk, true);
  }

  /**
   * The things in the chunk that stand up, each in the y-sorted band (src/world/depth.ts): decor tiles (trees, lindens, steeples,
   * shop strips, café tables, tram stop signs), every tile sorted by the foot of the object it belongs to, and lamp and sign posts.
   */
  private addProps(cx: number, cy: number, w: number, h: number, chunk: Chunk) {
    for (let r = 0; r < h; r++)
      for (let c = 0; c < w; c++) {
        const d = this.decor[(cy * CHUNK + r) * this.width + cx * CHUNK + c];
        if (d <= 0) continue;
        const id = d - this.firstgid;
        const [x, y] = [(cx * CHUNK + c) * TILE_SIZE, (cy * CHUNK + r) * TILE_SIZE];
        chunk.objects.push(this.scene.add.image(x, y, TILE_SHEET, id).setOrigin(0).setDepth(standDepth(y + (1 + decorRowsBelow(id)) * TILE_SIZE)));
      }
    const [x0, y0] = [cx * CHUNK_PX, cy * CHUNK_PX];
    const [x1, y1] = [x0 + w * TILE_SIZE, y0 + h * TILE_SIZE];
    for (const lamp of this.lamps.query(x0, y0, x1, y1)) {
      // Foot of the post (row 21 of the 24px sprite) sits on the map point. Snapped to whole pixels:
      // at a fractional position the post flips by 1px against the tiles as the camera scrolls.
      const [x, y] = [Math.round(lamp.x), Math.round(lamp.y)];
      chunk.objects.push(this.scene.add.image(x, y, 'street-lamp').setOrigin(0.5, 21 / 24).setDepth(standDepth(y)));
    }
    for (const sign of this.signs.query(x0, y0, x1, y1)) {
      const [x, y] = [Math.round(sign.x), Math.round(sign.y)];
      const sprite = this.scene.add.image(x, y, 'signs', sign.frame).setOrigin(SIGN_W / 2 / SIGN_W, SIGN_FOOT_ROW / SIGN_H).setDepth(standDepth(y));
      if (sign.kind === 'signal' || sign.kind === 'ped_signal') this.signalSprites.set(sprite, sign);
      chunk.objects.push(sprite);
    }
  }

  /** Runs the chunk decorators (only the ones that stand up, `withFlat` false, when the flat ones are in the baked picture). */
  private decorate(cx: number, cy: number, chunk: Chunk, withFlat: boolean) {
    const [x0, y0] = [cx * CHUNK_PX, cy * CHUNK_PX];
    const w = Math.min(CHUNK, this.width - cx * CHUNK) * TILE_SIZE;
    const h = Math.min(CHUNK, this.height - cy * CHUNK) * TILE_SIZE;
    this.chunkDecorators.forEach(({ name, draw, flat }, i) => {
      if (flat && !withFlat) return;
      const extras = this.buildStats.time(name, () => draw(`chunk-${i}-${cx}-${cy}`, x0, y0, w, h));
      if (extras) {
        chunk.objects.push(...extras.objects);
        chunk.textures.push(...(extras.textures ?? []));
      }
    });
  }

  /** Loads the chunk's baked picture off the main thread and shows it at depth 0 (nothing, for a frame or two, until it arrives). */
  private addBakedImage(cx: number, cy: number, chunk: Chunk) {
    const key = `world-chunk-${cx}-${cy}`;
    const show = () => {
      if (this.chunks.get(`${cx},${cy}`) !== chunk) return; // dropped while it loaded
      chunk.objects.push(this.scene.add.image(cx * CHUNK_PX, cy * CHUNK_PX, key).setOrigin(0).setDepth(0));
      chunk.textures.push(key);
    };
    if (this.scene.textures.exists(key)) return show();
    const img = new Image();
    img.src = this.baked!.chunkUrl(cx, cy);
    this.imagesPending++;
    img
      .decode()
      .then(() => {
        if (this.chunks.get(`${cx},${cy}`) === chunk && !this.scene.textures.exists(key)) {
          this.scene.textures.addImage(key, img);
          show();
        }
      })
      .catch((e) => console.error(`baked chunk ${cx},${cy}:`, e))
      .finally(() => this.imagesPending--);
  }
}

function hash01(x: number, y: number) {
  let h = (Math.round(x) * 374761393 + Math.round(y) * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
