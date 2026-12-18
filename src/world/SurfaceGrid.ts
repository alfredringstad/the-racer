import type { Surface } from '../game/tiles';

/**
 * The surface of every pixel of the map, as baked (docs/rendering-redesign.md). Two levels: a 16 px cell is either one
 * code for all its pixels (most are) or the index of a 256-byte block with a code per pixel. Pure data, no Phaser: the
 * bake writes it in Node, the game reads it.
 *
 * File layout (little-endian): u32 width, u32 height, u32 blockCount, u32 cells[cols * rows], u8 blocks[blockCount * 256].
 * A cell with the UNIFORM bit set holds its code in the low byte; otherwise it is a block index.
 */
export const GRID_CELL = 16;
const UNIFORM = 0x80000000;

export class SurfaceGrid {
  private readonly cols: number;

  constructor(
    readonly width: number,
    readonly height: number,
    private readonly cells: Uint32Array,
    private readonly blocks: Uint8Array,
    /** Surface name of each code. */
    readonly names: readonly Surface[],
  ) {
    this.cols = Math.ceil(width / GRID_CELL);
  }

  /** Code of the pixel containing (x, y), or -1 off the map. */
  codeAt(x: number, y: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    if (xi < 0 || yi < 0 || xi >= this.width || yi >= this.height) return -1;
    const v = this.cells[(yi >> 4) * this.cols + (xi >> 4)];
    return v & UNIFORM ? v & 0xff : this.blocks[v * 256 + ((yi & 15) << 4) + (xi & 15)];
  }

  /** Off the map is a building wall, as it always was. */
  surfaceAt(x: number, y: number): Surface {
    const c = this.codeAt(x, y);
    return c < 0 ? 'building' : this.names[c];
  }

  /** Packs one code per pixel (row-major, width × height). */
  static encode(codes: Uint8Array, width: number, height: number): Uint8Array {
    const cols = Math.ceil(width / GRID_CELL);
    const rows = Math.ceil(height / GRID_CELL);
    const cells = new Uint32Array(cols * rows);
    const blocks: Uint8Array[] = [];
    const block = new Uint8Array(256);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        let uniform = true;
        // Pixels off the map's edge repeat the cell's first pixel, so edge cells can still be uniform.
        const first = codes[r * GRID_CELL * width + c * GRID_CELL];
        for (let y = 0; y < GRID_CELL; y++)
          for (let x = 0; x < GRID_CELL; x++) {
            const px = c * GRID_CELL + x;
            const py = r * GRID_CELL + y;
            const v = px < width && py < height ? codes[py * width + px] : first;
            block[y * GRID_CELL + x] = v;
            if (v !== first) uniform = false;
          }
        if (uniform) cells[r * cols + c] = UNIFORM | first;
        else {
          cells[r * cols + c] = blocks.length;
          blocks.push(block.slice());
        }
      }
    const out = new Uint8Array(12 + cells.byteLength + blocks.length * 256);
    const view = new DataView(out.buffer);
    view.setUint32(0, width, true);
    view.setUint32(4, height, true);
    view.setUint32(8, blocks.length, true);
    out.set(new Uint8Array(cells.buffer), 12);
    blocks.forEach((b, i) => out.set(b, 12 + cells.byteLength + i * 256));
    return out;
  }

  static decode(bytes: Uint8Array, names: readonly Surface[]): SurfaceGrid {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(0, true);
    const height = view.getUint32(4, true);
    const blockCount = view.getUint32(8, true);
    const n = Math.ceil(width / GRID_CELL) * Math.ceil(height / GRID_CELL);
    // Copied so the arrays are aligned whatever the source buffer's offset.
    const cells = new Uint32Array(bytes.slice(12, 12 + n * 4).buffer);
    const blocks = bytes.slice(12 + n * 4, 12 + n * 4 + blockCount * 256);
    return new SurfaceGrid(width, height, cells, blocks, names);
  }
}
