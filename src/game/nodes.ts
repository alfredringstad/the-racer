import type { Pt } from './polyline';

const CELL = 4;
/** Street vertices closer than this (px) are one junction node. Exact rounding split points that sat on a .5 boundary. */
const TOLERANCE = 1.5;

/** Gives street vertices node ids, merging ones within TOLERANCE px, so two streets meeting at a junction always share a node. */
export class NodeSnapper {
  readonly pos: Pt[] = [];
  private readonly cells = new Map<string, number[]>();

  id(p: Pt): number {
    const cx = Math.floor(p.x / CELL);
    const cy = Math.floor(p.y / CELL);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const n of this.cells.get(`${cx + dx},${cy + dy}`) ?? []) if (Math.hypot(this.pos[n].x - p.x, this.pos[n].y - p.y) <= TOLERANCE) return n;
    const n = this.pos.length;
    this.pos.push({ x: Math.round(p.x), y: Math.round(p.y) });
    const k = `${cx},${cy}`;
    this.cells.set(k, [...(this.cells.get(k) ?? []), n]);
    return n;
  }
}
