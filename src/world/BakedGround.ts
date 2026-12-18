import type { Surface } from '../game/tiles';
import { SurfaceGrid } from './SurfaceGrid';

/**
 * The ground as baked by `npm run bake` (docs/rendering-redesign.md, migration step 2): one picture per 512 px chunk of
 * everything flat (ground tiles, roads, shores, building edges, markings, barriers, furniture, stoops, plates, shop signs,
 * tram rails, the Kaktus bed) and the surface of every pixel. Served from public/world/ (not in git).
 */
export interface BakeMeta {
  version: 2;
  /** 'freeze': captured from the live renderer, so it shows exactly what the live chunks show. */
  kind: 'freeze';
  width: number;
  height: number;
  chunkPx: number;
  cols: number;
  rows: number;
  /** Surface name of each grid code. */
  surfaces: Surface[];
  /** Commit the bake was made from (with + when the working tree had changes), for people. */
  commit: string;
  /** Fingerprint of the bake's inputs (scripts/world/inputs.ts): the bake is fresh while bakeKey() still gives this. */
  key: string;
}

export interface BakedGround {
  meta: BakeMeta;
  grid: SurfaceGrid;
  chunkUrl(cx: number, cy: number): string;
}

export const WORLD_DIR = 'world';
export const chunkFile = (cx: number, cy: number) => `chunks/${cx}_${cy}.png`;

/**
 * `?world=live` draws the ground live, `?world=baked` insists on the bake (an error in the console if there is none), anything else
 * uses the bake when the server has a fresh one: the dev server answers 404 for a stale bake's meta.json, and a build only ships a
 * fresh one (vite.config.ts).
 */
export type WorldMode = 'live' | 'baked' | 'auto';
export const worldMode = (): WorldMode => {
  const v = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('world');
  return v === 'live' || v === 'baked' ? v : 'auto';
};

/** The bake, if one is served and the mode allows it; otherwise undefined and the game draws the ground live. */
export async function fetchBaked(mode = worldMode()): Promise<BakedGround | undefined> {
  if (mode === 'live') return undefined;
  try {
    const res = await fetch(`${WORLD_DIR}/meta.json`, { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status === 404 ? 'no fresh bake is served (it is missing, stale or being baked)' : `meta.json: ${res.status}`);
    const meta = (await res.json()) as BakeMeta;
    if (meta.version !== 2) throw new Error(`bake version ${meta.version} is not 2`);
    const grid = await fetch(`${WORLD_DIR}/surface.grid?v=${meta.key}`);
    if (!grid.ok) throw new Error(`surface.grid: ${grid.status}`);
    return await loadBaked(meta, await grid.arrayBuffer());
  } catch (e) {
    (mode === 'baked' ? console.error : console.info)(`world: drawing the ground live: ${(e as Error).message}`);
    return undefined;
  }
}

async function loadBaked(meta: BakeMeta, gzipped: ArrayBuffer): Promise<BakedGround> {
  const stream = new Blob([gzipped]).stream().pipeThrough(new DecompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  // The key in the URL keeps the browser from mixing chunks of an earlier bake into this one.
  return { meta, grid: SurfaceGrid.decode(bytes, meta.surfaces), chunkUrl: (cx, cy) => `${WORLD_DIR}/${chunkFile(cx, cy)}?v=${meta.key}` };
}
