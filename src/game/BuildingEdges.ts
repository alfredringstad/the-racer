import { BUILDING_STYLES, buildingTile, isRoofPart, lowerWallId, MAX_FACADE_ROWS, midWallId, roofId, surfaceOfTileId, T, TILE_SIZE, TILESET_COLUMNS, upperWallId } from './tiles';

/**
 * Draws oblique building walls as 45° edges instead of tile staircases.
 *
 * Buildings are rasterised tile by tile, so a wall that isn't axis-aligned becomes a staircase of square
 * steps. A convex corner tile (open on two perpendicular sides) that sits on such a staircase (a run of 1-tile
 * steps all going the same way, see `chainStair`) loses the half of its area that faces the corner, which
 * turns the staircase into a 45° outline. The 3/4 view is then redone per pixel column around those tiles:
 * the 16 px above a column's southern edge are lower facade, then storeys of 16 px each (the building's own facade
 * height, up to `MAX_FACADE_ROWS`; the top one is the eave storey), the rest
 * roof, so the facades slide along the diagonal, and the roof gets a dark eave line along the cut.
 * Straight walls and real building corners are left alone. Physics still uses the tiles.
 */

/** Tiles around a cut tile that are redrawn: the facade bands reach this many tiles north of the southern edge. */
const REACH = MAX_FACADE_ROWS;
/** Margin (tiles) of the pixel window around the chunk. */
const MARGIN = MAX_FACADE_ROWS + 1;
/** Weight of the eave/edge colour on the roof and facade pixels along a cut. */
const EAVE_ROOF = 0.45;
const EAVE_WALL = 0.25;
/** Edge colour, 0xAABBGGRR (the palette's ink). */
const INK = 0xff3a2a2b;

/** How far along an edge a staircase is followed. */
const CHAIN = 24;

export class BuildingEdges {
  private readonly pixels: Uint8ClampedArray;
  private readonly sheetW: number;
  private readonly stairs = new Map<number, boolean>();

  constructor(
    private readonly scene: Phaser.Scene,
    private readonly ground: ArrayLike<number>,
    private readonly firstgid: number,
    private readonly width: number,
    private readonly height: number,
  ) {
    const img = scene.textures.get('tiles').getSourceImage() as HTMLImageElement | HTMLCanvasElement;
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    this.pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    this.sheetW = canvas.width;
  }

  private tileAt(c: number, r: number) {
    if (c < 0 || r < 0 || c >= this.width || r >= this.height) return -1;
    return this.ground[r * this.width + c] - this.firstgid;
  }

  private isB(c: number, r: number) {
    const id = this.tileAt(c, r);
    return id >= 0 && surfaceOfTileId(id) === 'building';
  }

  private texel(id: number, x: number, y: number) {
    const col = id % TILESET_COLUMNS;
    const row = Math.floor(id / TILESET_COLUMNS);
    const i = ((row * TILE_SIZE + y) * this.sheetW + col * TILE_SIZE + x) * 4;
    const p = this.pixels;
    return (p[i + 3] << 24) | (p[i + 2] << 16) | (p[i + 1] << 8) | p[i];
  }

  /**
   * Whether (u, v) is an edge tile of a staircase. `u` runs along the edge and `v` across it; `down` says
   * which side is outside. The edge is followed both ways, and it is a staircase when it takes at least three
   * 1-tile steps, all in the same direction (filters out single 1-tile protrusions and notches).
   */
  private chainStair(u: number, v: number, transpose: boolean, down: number) {
    const at = (a: number, b: number) => (transpose ? this.isB(b, a) : this.isB(a, b));
    const edge = (a: number, b: number) => at(a, b) && !at(a, b + down);
    if (!edge(u, v)) return false;
    let sign = 0;
    let steps = 0;
    for (const dir of [1, -1]) {
      let e = v;
      for (let k = 1; k <= CHAIN; k++) {
        const nu = u + dir * k;
        const ne = [e, e + 1, e - 1].find((cand) => edge(nu, cand));
        if (ne === undefined) break;
        if (ne !== e) {
          const s = (ne - e) * dir;
          if (sign && s !== sign) break; // the edge turns back: the staircase ends here
          sign = s;
          steps++;
          e = ne;
        }
      }
    }
    return steps >= 2;
  }

  private stairAt(c: number, r: number) {
    const key = r * this.width + c;
    let s = this.stairs.get(key);
    if (s === undefined) {
      s = this.isB(c, r) && [1, -1].some((d) => this.chainStair(c, r, false, d) || this.chainStair(r, c, true, d));
      this.stairs.set(key, s);
    }
    return s;
  }

  /** Facade rows of the wall next to (c, r), the row of a column's southern edge: counted up from the nearest street-level tile in that column (2 when there is none). */
  private facadeRowsAt(c: number, r: number) {
    for (const dr of [0, -1, 1, -2, 2])
      if (buildingTile(this.tileAt(c, r + dr))?.part === 'lower') {
        let rows = 1;
        while (rows < MAX_FACADE_ROWS) {
          const part = buildingTile(this.tileAt(c, r + dr - rows))?.part;
          if (part === 'mid') rows++;
          else {
            if (part === 'upper') rows++;
            break;
          }
        }
        return Math.max(rows, 2);
      }
    return 2;
  }

  /** Style index, wall tint and roof tint of the building tiles nearest to (c, r). */
  private lookNear(c: number, r: number) {
    let style: number | undefined;
    let wall: number | undefined;
    let roof: number | undefined;
    for (let d = 0; d <= 4 && (style === undefined || wall === undefined || roof === undefined); d++)
      for (let dr = -d; dr <= d; dr++)
        for (let dc = -d; dc <= d; dc++) {
          if (Math.max(Math.abs(dr), Math.abs(dc)) !== d) continue;
          const bt = buildingTile(this.tileAt(c + dc, r + dr));
          if (!bt) continue;
          const isRoof = isRoofPart(bt.part);
          if (style === undefined && bt.index < BUILDING_STYLES.length && bt.part !== 'detail' && bt.part !== 'slope') style = bt.index;
          if (isRoof) roof ??= bt.tint;
          else wall ??= bt.tint;
        }
    return { style: style ?? 0, wall: wall ?? 0, roof: roof ?? 0 };
  }

  /** [dx, dy] of the two open sides when (c, r) is a convex corner tile on a staircase wall. */
  private cornerAt(c: number, r: number): [number, number] | undefined {
    if (!this.isB(c, r) || !this.stairAt(c, r)) return undefined;
    const openX = [1, -1].filter((d) => !this.isB(c + d, r));
    const openY = [1, -1].filter((d) => !this.isB(c, r + d));
    return openX.length === 1 && openY.length === 1 ? [openX[0], openY[0]] : undefined;
  }

  /** Redraws the tiles around cut corners; returns undefined when the chunk has none. */
  drawChunk(key: string, x0: number, y0: number, w: number, h: number): Phaser.GameObjects.Image | undefined {
    const c0 = x0 / TILE_SIZE;
    const r0 = y0 / TILE_SIZE;
    const cols = w / TILE_SIZE;
    const rows = h / TILE_SIZE;
    const m = MARGIN;
    const aw = cols + 2 * m;
    const ah = rows + 2 * m;

    // Cut corners over the pixel window, and the chunk tiles near one.
    const corner = new Array<[number, number] | undefined>(aw * ah);
    for (let r = 0; r < ah; r++) for (let c = 0; c < aw; c++) corner[r * aw + c] = this.cornerAt(c0 + c - m, r0 + r - m);
    const affected = new Uint8Array(aw * ah);
    let any = false;
    for (let r = m; r < m + rows; r++)
      for (let c = m; c < m + cols; c++)
        for (let dr = -REACH; dr <= REACH; dr++)
          for (let dc = -REACH; dc <= REACH; dc++)
            if (corner[(r + dr) * aw + c + dc]) {
              affected[r * aw + c] = 1;
              any = true;
            }
    if (!any) return undefined;

    // Building mask per pixel of the window: tiles, minus the half of each corner tile facing its open corner.
    const pm = m * TILE_SIZE;
    const pw = w + 2 * pm;
    const ph = h + 2 * pm;
    const inside = new Uint8Array(pw * ph);
    for (let py = 0; py < ph; py++)
      for (let px = 0; px < pw; px++) {
        const tc = Math.floor(px / TILE_SIZE);
        const tr = Math.floor(py / TILE_SIZE);
        if (!this.isB(c0 + tc - m, r0 + tr - m)) continue;
        const k = corner[tr * aw + tc];
        if (k) {
          const x = px - tc * TILE_SIZE;
          const y = py - tr * TILE_SIZE;
          const towardsX = k[0] > 0 ? x : TILE_SIZE - 1 - x;
          const towardsY = k[1] > 0 ? y : TILE_SIZE - 1 - y;
          if (towardsX + towardsY > TILE_SIZE - 1) continue;
        }
        inside[py * pw + px] = 1;
      }

    // Pixels from each building pixel down to the column's southern edge (1 on the edge itself), capped past the facade.
    const below = new Uint8Array(pw * ph);
    for (let px = 0; px < pw; px++) {
      let run = 0;
      for (let py = ph - 1; py >= 0; py--) {
        run = inside[py * pw + px] ? Math.min(TILE_SIZE * MAX_FACADE_ROWS + 1, run + 1) : 0;
        below[py * pw + px] = run;
      }
    }
    const open = (wx: number, wy: number) => wx < 0 || wy < 0 || wx >= pw || wy >= ph || !inside[wy * pw + wx];

    const rowsCache = new Map<number, number>();
    const tex = this.scene.textures.createCanvas(key, w, h)!;
    const img = tex.context.createImageData(w, h);
    const out = new Uint32Array(img.data.buffer);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (!affected[(r + m) * aw + c + m]) continue;
        const gc = c0 + c;
        const gr = r0 + r;
        const ownB = this.isB(gc, gr);
        const cut = corner[(r + m) * aw + c + m];
        // What shows where a building tile lost pixels: the open neighbour's ground, or paving next to a road.
        let backdrop: number = T.PAVING;
        if (cut) {
          const id = this.tileAt(gc + cut[0], gr);
          if (id >= 0 && surfaceOfTileId(id) !== 'asphalt' && surfaceOfTileId(id) !== 'cobble') backdrop = id;
        }
        for (let y = 0; y < TILE_SIZE; y++)
          for (let x = 0; x < TILE_SIZE; x++) {
            const px = c * TILE_SIZE + x;
            const py = r * TILE_SIZE + y;
            const wx = px + pm;
            const wy = py + pm;
            if (!inside[wy * pw + wx]) {
              if (ownB) out[py * w + px] = this.texel(backdrop, x, y);
              continue;
            }
            const d = below[wy * pw + wx] - 1; // 0 on the southernmost building pixel of the column
            let id: number;
            let ty = y;
            // Facade rows of the building whose wall this column belongs to, read off its tiles next to the edge.
            const rb0 = Math.floor((y0 + py + d) / TILE_SIZE);
            const rows = rowsCache.get(gc * 100000 + rb0) ?? (rowsCache.set(gc * 100000 + rb0, this.facadeRowsAt(gc, rb0)), rowsCache.get(gc * 100000 + rb0)!);
            if (d < TILE_SIZE * rows) {
              // Facade: the tile that stands in this column next to the edge.
              const rb = Math.floor((y0 + py + d) / TILE_SIZE);
              let lower = -1;
              for (const dr of [0, -1, 1, -2, 2]) {
                const cand = this.tileAt(gc, rb + dr);
                if (buildingTile(cand)?.part === 'lower') {
                  lower = cand;
                  break;
                }
              }
              const near = this.lookNear(gc, rb);
              const lowerTile = lower >= 0 ? buildingTile(lower)! : undefined;
              const style = lowerTile && lowerTile.index < BUILDING_STYLES.length ? lowerTile.index : near.style;
              const wall = lowerTile ? lowerTile.tint : near.wall;
              const k = Math.floor(d / TILE_SIZE);
              if (k === 0) id = lower >= 0 ? lower : lowerWallId(BUILDING_STYLES[style], wall);
              else if (k === rows - 1) id = upperWallId(BUILDING_STYLES[style], wall);
              else id = midWallId(BUILDING_STYLES[style], wall);
              ty = TILE_SIZE * (k + 1) - 1 - d;
            } else {
              // Roof: this tile's own piece (slope, ridge...) when it is one, else the nearest building's plain roof.
              const own = this.tileAt(gc, gr);
              if (own >= 0 && isRoofPart(buildingTile(own)?.part ?? 'upper')) id = own;
              else {
                const near = this.lookNear(gc, gr);
                id = roofId(BUILDING_STYLES[near.style], near.roof);
              }
            }
            let colour = this.texel(id, x, ty);
            // Edge line along the cut, on the building side of the diagonal.
            if (cut && (open(wx + 1, wy) || open(wx - 1, wy) || open(wx, wy + 1) || open(wx, wy - 1)))
              colour = mix(colour, INK, d < TILE_SIZE * rows ? EAVE_WALL : EAVE_ROOF);
            out[py * w + px] = colour;
          }
      }
    tex.context.putImageData(img, 0, 0);
    tex.refresh();
    return this.scene.add.image(x0, y0, key).setOrigin(0).setDepth(0.3);
  }
}

/** Blend of two 0xAABBGGRR colours: `t` of `b`, the rest of `a`. */
function mix(a: number, b: number, t: number) {
  const ch = (shift: number) => Math.round(((a >>> shift) & 255) * (1 - t) + ((b >>> shift) & 255) * t);
  return (255 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
