import type { Lamp, SignPost } from '../game/TrackMap';
import type { PointIndex } from '../game/PointIndex';
import type { Surface } from '../game/tiles';

/**
 * Everything gameplay asks the map: physics, NPCs, walkers, boats, story. Nothing here knows about tiles, chunks or shapes.
 * `TrackMap` implements it today; the baked world of docs/rendering-redesign.md will implement it next, so consumers
 * depend on this interface, not on TrackMap.
 */
export interface World {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly metresPerTile: number;

  /** What a land vehicle drives on at the pixel (the deck where there is a bridge). */
  surfaceAt(x: number, y: number): Surface;
  /** What is under any deck: water stays water under a bridge (boats). */
  groundAt(x: number, y: number): Surface;
  /** Static solids and the story's extra ones. */
  isSolidAt(x: number, y: number): boolean;
  bikeLaneAt(x: number, y: number): boolean;
  onRailsAt(x: number, y: number): boolean;
  /** A cobbled carriageway (as opposed to a cobbled square): walkers keep off it except at crossings. */
  cobbleCarriagewayAt(x: number, y: number): boolean;
  /** Is the answer for this pixel final? (False only while its chunk is not built; always true once the world is baked.) */
  readyAt(x: number, y: number): boolean;

  readonly lamps: PointIndex<Lamp>;
  /** Lamp and sign posts close enough to matter for collision at (x, y). */
  obstaclesNear(x: number, y: number, r?: number): { x: number; y: number }[];
  stopSignalAhead(x: number, y: number, fx: number, fy: number, timeMs: number, reach: number): number | undefined;
  pedSignalNear(x: number, y: number): SignPost | undefined;
  /** 1 while pedestrians may cross at this signal, else 0. */
  pedestrianWalkAt(head: SignPost, timeMs: number): 0 | 1;
}
