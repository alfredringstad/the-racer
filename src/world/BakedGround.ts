import type { Surface } from '../game/tiles';
import { SurfaceGrid } from './SurfaceGrid';

/**
 * The ground as baked by `npm run bake:freeze` (docs/rendering-redesign.md, migration step 2): one picture per 512 px chunk of
 * everything flat (ground tiles, roads, shores, building edges, markings, barriers, furniture, stoops, plates, shop signs,
 * tram rails, the Kaktus bed) and the surface of every pixel. Served from public/world/ (not in git).
 */
export interface BakeMeta {
  version: 1;
  /** 'freeze': captured from the live renderer, so it shows exactly what the live chunks show. */
  kind: 'freeze';
  width: number;
  height: number;
  chunkPx: number;
  cols: number;
  rows: number;
  /** Surface name of each grid code. */
  surfaces: Surface[];
  /** Commit the bake was made from (with + when the working tree had changes), and the map file's length, to spot a stale bake. */
  commit: string;
  mapBytes: number;
}

export interface BakedGround {
  meta: BakeMeta;
  grid: SurfaceGrid;
  chunkUrl(cx: number, cy: number): string;
}

export const WORLD_DIR = 'world';
export const chunkFile = (cx: number, cy: number) => `chunks/${cx}_${cy}.png`;

/** Baked ground is opt-in (`?world=baked`) until the bake runs by itself, so a stale bake never shows without asking. */
export const bakedWanted = () => typeof location !== 'undefined' && new URLSearchParams(location.search).get('world') === 'baked';

export async function loadBaked(meta: BakeMeta, gzipped: ArrayBuffer): Promise<BakedGround> {
  const stream = new Blob([gzipped]).stream().pipeThrough(new DecompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return { meta, grid: SurfaceGrid.decode(bytes, meta.surfaces), chunkUrl: (cx, cy) => `${WORLD_DIR}/${chunkFile(cx, cy)}` };
}
