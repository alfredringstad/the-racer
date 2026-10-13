import Phaser from 'phaser';
import { relationRings } from '../../scripts/lib/geo';
import type { OsmRelation } from '../../scripts/lib/overpass';
import type { LatLon } from './edits';

/** What the overlay draws, in colours that stay apart from the map's own palette. */
export const OSM_CATEGORIES = {
  building: { label: 'Buildings', colour: 0xff7a59 },
  highway: { label: 'Streets and paths', colour: 0xffd23f },
  railway: { label: 'Rails', colour: 0xb38cff },
  water: { label: 'Water', colour: 0x4cc9f0 },
  green: { label: 'Green and land use', colour: 0x7ddc6b },
  area: { label: 'Squares and car parks', colour: 0xf5a3d8 },
  barrier: { label: 'Barriers', colour: 0xffffff },
  other: { label: 'Everything else', colour: 0xb0b0b0 },
} as const;
export type OsmCategory = keyof typeof OSM_CATEGORIES;

interface RawElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  tags?: Record<string, string>;
  geometry?: LatLon[];
  members?: OsmRelation['members'];
}

interface Pt {
  x: number;
  y: number;
}

/** One OSM element, projected to map pixels. `rings` are closed outlines, `lines` open polylines, `point` a tagged node. */
export interface OsmFeature {
  ref: string;
  tags: Record<string, string>;
  cat: OsmCategory;
  extra: boolean;
  rings: Pt[][];
  lines: Pt[][];
  point?: Pt;
  box: { x0: number; y0: number; x1: number; y1: number };
}

const AREA_KEYS = ['building', 'landuse', 'leisure', 'natural', 'amenity', 'place', 'tourism', 'man_made'];

function categoryOf(tags: Record<string, string>): OsmCategory {
  if (tags.building) return 'building';
  if (tags.railway) return 'railway';
  if (tags.highway && !(tags.area === 'yes' && tags.highway === 'pedestrian')) return 'highway';
  if (tags.natural === 'water' || tags.waterway || tags.water) return 'water';
  if (tags.amenity === 'parking' || tags.place === 'square' || tags.highway === 'pedestrian') return 'area';
  if (tags.barrier) return 'barrier';
  if (tags.leisure || tags.landuse || tags.natural) return 'green';
  return 'other';
}

/** A closed way is an area unless it is a street, rail or barrier loop (roundabouts, fences). */
function isAreaWay(tags: Record<string, string>): boolean {
  if (tags.area === 'yes') return true;
  if (tags.area === 'no' || tags.highway || tags.railway || tags.barrier || tags.waterway) return false;
  return AREA_KEYS.some((k) => tags[k]);
}

/**
 * The raw OpenStreetMap data behind the map (data/osm-cache.json + osm-extras.json, via the dev server), drawn over it and
 * searchable by position, so you can see which element a rendering oddity comes from.
 */
export class OsmOverlay {
  features: OsmFeature[] = [];
  private gfx: Phaser.GameObjects.Graphics;
  private drawnZoom = 0;
  private dirty = true;
  /** Features that are lit up (hovered in the list). */
  focus?: OsmFeature;
  shown = false;
  categories = new Set<OsmCategory>(Object.keys(OSM_CATEGORIES) as OsmCategory[]);

  constructor(scene: Phaser.Scene) {
    this.gfx = scene.add.graphics().setDepth(950);
  }

  async load(toPx: (ll: LatLon) => Pt) {
    const data = (await (await fetch('/__editor/osm')).json()) as { elements: RawElement[]; extras: RawElement[] };
    this.features = [];
    for (const [list, extra] of [[data.elements, false], [data.extras, true]] as const)
      for (const el of list) this.add(el, extra, toPx);
    this.dirty = true;
  }

  private add(el: RawElement, extra: boolean, toPx: (ll: LatLon) => Pt) {
    const tags = el.tags ?? {};
    const ref = `${el.type}/${el.id}`;
    let rings: Pt[][] = [];
    let lines: Pt[][] = [];
    let point: Pt | undefined;
    if (el.type === 'node') {
      if (!Object.keys(tags).length || el.lat === undefined || el.lon === undefined) return;
      point = toPx({ lat: el.lat, lon: el.lon });
    } else if (el.type === 'way') {
      const g = el.geometry;
      if (!g || g.length < 2) return;
      const pts = g.map(toPx);
      const closed = g.length > 3 && g[0].lat === g[g.length - 1].lat && g[0].lon === g[g.length - 1].lon;
      if (closed && isAreaWay(tags)) rings = [pts.slice(0, -1)];
      else lines = [pts];
    } else {
      if (tags.type !== 'multipolygon') return; // routes and the like would be drawn as one big loop
      rings = relationRings(el as unknown as OsmRelation).map((r) => r.map(toPx).slice(0, -1));
      if (!rings.length) return;
    }
    const all = [...rings.flat(), ...lines.flat(), ...(point ? [point] : [])];
    const xs = all.map((q) => q.x);
    const ys = all.map((q) => q.y);
    this.features.push({ ref, tags, cat: categoryOf(tags), extra, rings, lines, point, box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } });
  }

  find(ref: string): OsmFeature | undefined {
    return this.features.find((f) => f.ref === ref);
  }

  invalidate() {
    this.dirty = true;
  }

  /** Redraws when something changed (toggles, zoom, focus). */
  update(zoom: number) {
    if (!this.dirty && zoom === this.drawnZoom) return;
    this.dirty = false;
    this.drawnZoom = zoom;
    const g = this.gfx.clear();
    if (!this.shown) return;
    const w = 1.5 / zoom;
    for (const f of this.features) {
      if (!this.categories.has(f.cat) || f === this.focus) continue;
      this.draw(g, f, OSM_CATEGORIES[f.cat].colour, w, 0.85, zoom);
    }
    if (this.focus) this.draw(g, this.focus, 0xffffff, 3 / zoom, 1, zoom);
  }

  private draw(g: Phaser.GameObjects.Graphics, f: OsmFeature, colour: number, width: number, alpha: number, zoom: number) {
    g.lineStyle(width, colour, alpha);
    for (const ring of f.rings) g.strokePoints(ring as unknown as Phaser.Math.Vector2[], true);
    for (const line of f.lines) g.strokePoints(line as unknown as Phaser.Math.Vector2[], false);
    if (f.point) {
      g.fillStyle(colour, alpha);
      const s = 2.5 / zoom;
      g.fillRect(f.point.x - s, f.point.y - s, s * 2, s * 2);
    }
  }

  /** Features under the point, nearest first (areas by size, smallest first). `reach` is in map px. */
  at(x: number, y: number, reach: number): OsmFeature[] {
    const hits: { f: OsmFeature; rank: number }[] = [];
    for (const f of this.features) {
      if (!this.categories.has(f.cat)) continue;
      const b = f.box;
      if (x < b.x0 - reach || x > b.x1 + reach || y < b.y0 - reach || y > b.y1 + reach) continue;
      let d = Infinity;
      if (f.point) d = Math.hypot(x - f.point.x, y - f.point.y);
      for (const line of f.lines) for (let i = 1; i < line.length; i++) d = Math.min(d, distToSegment(x, y, line[i - 1], line[i]));
      for (const ring of f.rings) for (let i = 0; i < ring.length; i++) d = Math.min(d, distToSegment(x, y, ring[i], ring[(i + 1) % ring.length]));
      const within = f.rings.filter((r) => inside(x, y, r)).length % 2 === 1;
      // Things whose outline is at the cursor come first, then areas the cursor is inside of, smallest first.
      if (d <= reach) hits.push({ f, rank: d });
      else if (within) hits.push({ f, rank: 1000 + (b.x1 - b.x0) * (b.y1 - b.y0) });
    }
    return hits.sort((a, b) => a.rank - b.rank).map((h) => h.f);
  }
}

function distToSegment(px: number, py: number, a: Pt, b: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2));
  return Math.hypot(px - a.x - t * dx, py - a.y - t * dy);
}

function inside(x: number, y: number, pts: Pt[]) {
  let in_ = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++)
    if (pts[i].y > y !== pts[j].y > y && x < ((pts[j].x - pts[i].x) * (y - pts[i].y)) / (pts[j].y - pts[i].y) + pts[i].x) in_ = !in_;
  return in_;
}
