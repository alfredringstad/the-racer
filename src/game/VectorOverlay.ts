import { PALETTE } from './palette';
import { T, TILE_SIZE, TILESET_COLUMNS } from './tiles';
import { CURB_DEPTH, DRAWN, LEVEL, MARGIN, OVER_WATER, ROAD_TILE, WATERSIDE, distance, type Field } from './SurfaceField';

/**
 * Roads and bike lanes that run at an angle to the tile grid. Tiles can only draw them as a staircase, so the generator
 * leaves them out of the tile layer (their cells are plain paving/grass) and writes their centrelines instead (layers
 * `roadshapes` and `lanes`, with `widthPx`). Each chunk strokes them here at pixel resolution: a straight band with a curb
 * along both edges, over open ground (paving/grass) only. Tile roads and tile lanes beside it count as paved, so the shape
 * stays flush with them and gets no curb there; where shapes overlap, asphalt wins over cobble over lane.
 * What is covered and drawn is decided in `SurfaceField`, which physics (`TrackMap.surfaceAt`) reads too; this class only paints it.
 */

/** Base tile of each cover kind (same order as COVER in SurfaceField): its row 14 holds the curb texels, row 15 the surface texture. Gravel has its own texture tile and no curb. */
const BASES = [T.PAVING - 15, T.PAVING - 15, undefined, T.BIKE_LANE, T.ROAD_COBBLE, T.ROAD_ASPHALT, T.PAVING - 15];
const STEPS_LEVEL = 7;
const FOOTWAY_LEVEL = 2;
const GRAVEL_LEVEL = 3;
const BIKE_LEVEL = 4;
const COBBLE_LEVEL = 5;
const ASPHALT_LEVEL = 6;

export class VectorOverlay {
  private readonly pixels: Uint8ClampedArray;
  private readonly sheetW: number;

  constructor(private readonly scene: Phaser.Scene) {
    const img = scene.textures.get('tiles').getSourceImage() as HTMLImageElement | HTMLCanvasElement;
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    this.pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    this.sheetW = canvas.width;
  }

  private texel(id: number, x: number, y: number) {
    const col = id % TILESET_COLUMNS;
    const row = Math.floor(id / TILESET_COLUMNS);
    const i = ((row * TILE_SIZE + y) * this.sheetW + col * TILE_SIZE + x) * 4;
    const p = this.pixels;
    return (p[i + 3] << 24) | (p[i + 2] << 16) | (p[i + 1] << 8) | p[i];
  }

  /** Paints what the field says is drawn: surface texture with a curb (or a railing over water) along its edge. */
  drawChunk(key: string, f: Field): Phaser.GameObjects.Image | undefined {
    const { x0, y0, w, h, pw, ph, data: field, treads, plaza } = f;
    // Paved = covered or a road tile; the curb runs along its edge where the other side is open ground or a building, not along a road.
    const unpaved = new Uint8Array(pw * ph);
    for (let i = 0; i < unpaved.length; i++) unpaved[i] = field[i] & (LEVEL | ROAD_TILE) ? 0 : 1;
    // Curb band by distance to the nearest unpaved pixel (3-4 chamfer: 3 per step, 4 diagonal; ≤ 4 is 1 px, ≤ 8 is 2 px, ≤ 12 is 3 px).
    const edge = distance(unpaved, pw, ph);
    // Railing only where the nearest uncovered pixel is water (a deck's end on a quay has curbs, not rails, along the land edge).
    const wet = new Uint8Array(pw * ph);
    for (let i = 0; i < wet.length; i++) wet[i] = field[i] & WATERSIDE ? 1 : 0;
    const wetEdge = distance(wet, pw, ph);
    // Gravel has no curb: its edge is a ragged, darker rim of the same pebbles.
    const gravelEdge = [0.4, 0.2, 0.07].map((t) => mix(abgr(PALETTE.gravelDark), INK, t));
    const profiles = BASES.map((base) => (base === undefined ? gravelEdge : [this.texel(base + 14, 8, 0), this.texel(base + 14, 8, 1), this.texel(base + 14, 8, 2)]));
    // Where cobble meets asphalt (or a bike lane) it gets a border: a dark seam along the join and a light course of stones behind it.
    const tarmac = new Uint8Array(pw * ph);
    for (let i = 0; i < tarmac.length; i++) {
      const l = field[i] & LEVEL;
      tarmac[i] = field[i] & DRAWN && (l === BIKE_LEVEL || l === ASPHALT_LEVEL) ? 1 : 0;
    }
    const tarmacEdge = distance(tarmac, pw, ph);
    const seam = mix(abgr(PALETTE.cobbleDark), INK, 0.5);
    const course = abgr(PALETTE.cobbleLight);
    // A cobble square is raised a little above the cobbled street round it: a dark kerb line along its edge where it meets that street, with a lit course of stones inside.
    let plazaEdge: Uint16Array | undefined;
    if (plaza) {
      const street = new Uint8Array(pw * ph);
      for (let i = 0; i < street.length; i++) street[i] = field[i] & DRAWN && (field[i] & LEVEL) === COBBLE_LEVEL && !plaza[i] ? 1 : 0;
      plazaEdge = distance(street, pw, ph);
    }
    const data = new Uint32Array(w * h);
    let drawn = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const v = field[(y + MARGIN) * pw + x + MARGIN];
        if (!(v & DRAWN)) continue;
        const level = v & LEVEL;
        const e = edge[(y + MARGIN) * pw + x + MARGIN];
        const band = e <= 4 ? 1 : e <= 8 ? 2 : e <= 12 ? 3 : 4;
        const surface = level === FOOTWAY_LEVEL ? footTexel(x0 + x, y0 + y) : this.texel(level === GRAVEL_LEVEL ? T.GRAVEL : BASES[level - 1]! + 15, (x0 + x) & 15, (y0 + y) & 15);
        const profile = profiles[level - 1];
        if (level === COBBLE_LEVEL && plaza?.[(y + MARGIN) * pw + x + MARGIN]) {
          const t = plazaEdge![(y + MARGIN) * pw + x + MARGIN];
          if (t <= 12) {
            data[y * w + x] = t <= 4 ? KERB_LINE : t <= 8 ? KERB_LINE_LIT : mix(course, surface, 0.5);
            drawn++;
            continue;
          }
        }
        if (level === COBBLE_LEVEL) {
          const t = tarmacEdge[(y + MARGIN) * pw + x + MARGIN];
          if (t <= 4 || t <= 8) {
            data[y * w + x] = t <= 4 ? seam : mix(course, surface, 0.35);
            drawn++;
            continue;
          }
        }
        // Over water the edge is a railing (lit top rail, dark rail, shadow on the deck), as on the tile bridges; elsewhere a curb.
        const rail = v & OVER_WATER && wetEdge[(y + MARGIN) * pw + x + MARGIN] <= e + 1;
        const edgeProfile = rail ? RAIL : profile;
        // A walkway meets land flush (it is only a deck over water): no curb along an edge that isn't water.
        if (level === STEPS_LEVEL) {
          const t = treads?.[(y + MARGIN) * pw + x + MARGIN] ?? 0;
          if (t >= 3) {
            // Boardwalk: planks across the deck, a dark handrail along each edge with its lit top inside it and a shadow on the planks.
            data[y * w + x] = band === 1 ? WOOD_RAIL : band === 2 ? WOOD_RAIL_LIT : t === 3 ? WOOD_SEAM : band === 3 ? mix(t === 4 ? PLANK_A : PLANK_B, INK, 0.3) : t === 4 ? PLANK_A : PLANK_B;
            drawn++;
            continue;
          }
          // Flight of steps: paving with a dark riser line and a lit nosing per tread, a handrail-dark rim on both sides.
          data[y * w + x] = band === 1 ? mix(surface, INK, 0.45) : t === 1 ? mix(surface, INK, 0.35) : t === 2 ? mix(surface, LIGHT, 0.4) : surface;
          drawn++;
          continue;
        }
        data[y * w + x] = level === FOOTWAY_LEVEL ? (band === 1 ? mix(surface, INK, 0.3) : surface) : band > CURB_DEPTH || (level === 1 && !rail) ? surface : band === CURB_DEPTH ? mix(edgeProfile[band - 1], surface, 0.6) : edgeProfile[band - 1];
        drawn++;
      }
    if (!drawn) return undefined;

    const tex = this.scene.textures.createCanvas(key, w, h)!;
    const img = tex.context.createImageData(w, h);
    new Uint32Array(img.data.buffer).set(data);
    tex.context.putImageData(img, 0, 0);
    tex.refresh();
    return this.scene.add.image(x0, y0, key).setOrigin(0).setDepth(0.27);
  }
}

const abgr = (hex: number) => (255 << 24) | ((hex & 0xff) << 16) | (hex & 0xff00) | ((hex >> 16) & 0xff);
/** Edge colour of gravel, 0xAABBGGRR (the palette's ink). */
const INK = abgr(PALETTE.ink);
const LIGHT = abgr(PALETTE.cobbleLight);
/** Edge of a raised cobble square: a near-black kerb line, a lit course of stones behind it. */
const KERB_LINE = mix(abgr(PALETTE.cobbleDark), INK, 0.8);
const KERB_LINE_LIT = mix(abgr(PALETTE.cobbleLight), LIGHT, 0.5);
const PLANK_A = mix(abgr(PALETTE.wood), abgr(PALETTE.gravelLight), 0.3);
const PLANK_B = mix(abgr(PALETTE.wood), abgr(PALETTE.gravelLight), 0.18);
const WOOD_SEAM = mix(abgr(PALETTE.woodDark), INK, 0.35);
const WOOD_RAIL = mix(abgr(PALETTE.woodDark), INK, 0.2);
const WOOD_RAIL_LIT = mix(abgr(PALETTE.wood), abgr(PALETTE.gravelLight), 0.5);
/** Footway surface: small 4 px setts in running bond, each a touch lighter or darker, with dark joints, so it reads apart from the paving's big slabs. */
const FOOT = [abgr(PALETTE.footway), abgr(PALETTE.footwayLight), abgr(PALETTE.footwayDark)];
const FOOT_JOINT = mix(abgr(PALETTE.footwayDark), INK, 0.25);
function footTexel(x: number, y: number) {
  const row = y >> 2;
  const u = x + (row & 1) * 2;
  if ((y & 3) === 3 || (u & 3) === 3) return FOOT_JOINT;
  const h = Math.imul((u >> 2) * 73856093 ^ row * 19349663, 0x9e3779b1) >>> 29;
  return h === 0 ? FOOT[1] : h === 1 ? mix(FOOT[0], FOOT[2], 0.35) : FOOT[0];
}
/** Bridge railing bands, outermost first. */
const RAIL = [abgr(PALETTE.railDark), abgr(PALETTE.ink), abgr(PALETTE.shadow)];

/** Blend of two 0xAABBGGRR colours: `t` of `b`, the rest of `a`. */
function mix(a: number, b: number, t: number) {
  const ch = (shift: number) => Math.round(((a >>> shift) & 255) * (1 - t) + ((b >>> shift) & 255) * t);
  return (255 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
