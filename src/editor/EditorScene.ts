import Phaser from 'phaser';
import { TrackMap, type TiledMap } from '../game/TrackMap';
import { RoadMarkings } from '../game/RoadMarkings';
import { TramNetwork } from '../game/TramNetwork';
import { Terrain, type HeightFile } from '../game/Terrain';
import { SIGN_H, SIGN_KINDS, SIGN_W, SPEED_LIMITS, signFrame, type SignKind } from '../game/signs';
import { EDIT_REASONS, applyEdits, mapGeo, strokeCells, newEditId, propOf, type Edit, type EditLayer, type EditReason, type LatLon, PAINT_TILES, type PaintTile } from './edits';

type Obj = TiledMap['layers'][number]['objects'] extends (infer O)[] | undefined ? O : never;

/** Something on the map the editor can select. */
interface Pick {
  layer: EditLayer;
  obj: Obj;
  key: string;
}

const ZOOMS = [0.5, 1, 2, 3, 4];
const DEFAULT_REASON: Record<Edit['op'], EditReason> = { remove: 'not-real', move: 'wrong-position', rotate: 'wrong-position', paint: 'missing', add: 'missing', set: 'wrong-type' };
const PICK_RADIUS = 8; // screen px
const LAYERS: EditLayer[] = ['lights', 'signs', 'markings'];
/** Colours of the parking-lot overlay: stalls will be painted / not painted / an untagged asphalt square. */
const LOT_COLOURS = { yes: 0x8cc068, no: 0xe0a050, candidate: 0x6aa8e0 } as const;
type LotFilter = 'all' | 'stalls' | 'skipped' | 'candidate' | 'changed';
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * Map editor: pan/zoom over the generated map, select lamps, signs and markings, and record corrections
 * (remove / move / add / set) with a reason. The preview is the last built map plus this session's edits.
 */
export class EditorScene extends Phaser.Scene {
  /** The map as last built by fetch-map (already includes all edits saved before this session). */
  private base!: TiledMap;
  private height?: HeightFile;
  /** base + saved + pending edits, rebuilt after every change. */
  private view!: TiledMap;
  private saved: Edit[] = [];
  private pending: Edit[] = [];
  private track?: TrackMap;
  private highlight!: Phaser.GameObjects.Graphics;
  private selected?: Pick;
  private visible = new Set<EditLayer>([...LAYERS, 'parking']);
  private lotsGfx!: Phaser.GameObjects.Graphics;
  private lotFilter: LotFilter = 'all';
  /** Reason picked explicitly in the panel for the next edit; otherwise each operation has a default. */
  private reasonOverride?: EditReason;
  /**
   * An unconfirmed move/rotate of the selection. It is previewed live (applied after all real edits) but only
   * becomes log entries when confirmed.
   */
  private draft?: { layer: EditLayer; key: string; from: LatLon; to: LatLon; angle: number; source: Edit['source'] };
  /** Sidewalk being drawn (map px, snapped to tile centres); becomes a `paint` edit on confirm. */
  private stroke?: { x: number; y: number }[];
  private shiftDown = false;
  private zoomIndex = 1;
  private drag?: { kind: 'pan'; x: number; y: number; sx: number; sy: number } | { kind: 'move'; start: Phaser.Math.Vector2; now: Phaser.Math.Vector2 };

  constructor() {
    super('Editor');
  }

  preload() {
    this.load.image('tiles', 'assets/tiles/tiles.png');
    this.load.image('street-lamp', 'assets/sprites/street-lamp.png');
    this.load.spritesheet('signs', 'assets/sprites/signs.png', { frameWidth: SIGN_W, frameHeight: SIGN_H });
  }

  async create() {
    (window as unknown as { editor: EditorScene }).editor = this; // for poking at from the devtools console
    this.lotsGfx = this.add.graphics().setDepth(900);
    this.highlight = this.add.graphics().setDepth(1000);
    this.setupPanel();
    this.setupInput();
    await this.loadMap();
    const spawn = this.track!.spawn();
    this.cameras.main.centerOn(spawn.x, spawn.y);
  }

  // ---------------------------------------------------------------------------------------------
  // Model

  private async loadMap() {
    const bust = `?t=${Date.now()}`;
    this.base = await (await fetch(`assets/maps/norrkoping.json${bust}`)).json();
    this.height = await fetch(`assets/maps/norrkoping-height.json${bust}`).then((r) => (r.ok ? r.json() : undefined)).catch(() => undefined);
    this.saved = [];
    this.pending = [];
    this.refresh();
  }

  /** Re-applies this session's edits to a copy of the base map and rebuilds the visible world. */
  private refresh() {
    this.view = structuredClone(this.base);
    applyEdits(this.view, [...this.saved, ...this.pending, ...this.draftEdits()]);
    const centre = this.cameras.main.midPoint.clone();
    // Hide layers that are switched off by emptying them in the copy the renderer sees.
    const shown = structuredClone(this.view);
    for (const l of shown.layers) if (LAYERS.includes(l.name as EditLayer) && !this.visible.has(l.name as EditLayer)) l.objects = [];
    this.track?.destroy();
    this.track = new TrackMap(this, shown);
    const markings = new RoadMarkings(shown);
    const tram = new TramNetwork(shown, this.track.metresPerTile, (x, y) => this.track!.surfaceAt(x, y));
    const terrain = this.height && this.height.width === this.track.width ? new Terrain(this.height) : undefined;
    if (terrain)
      this.track.chunkDecorators.push((key, x, y, w, h) => {
        const img = terrain.drawChunk(this, key, x, y, w, h, (px, py) => this.track!.surfaceAt(px, py), (px, py) => this.track!.baseSurfaceAt(px, py));
        return img && { objects: [img], textures: [key] };
      });
    this.track.chunkDecorators.push((key, x, y, w, h) => {
      const img = markings.drawChunk(this, key, x, y, w, h);
      return img && { objects: [img], textures: [key] };
    });
    this.track.chunkDecorators.push((key, x, y, w, h) => {
      const img = tram.drawChunk(this, key, x, y, w, h);
      return img && { objects: [img], textures: [key] };
    });
    const cam = this.cameras.main;
    cam.setBounds(-256, -256, this.track.widthPx + 512, this.track.heightPx + 512);
    if (centre.x || centre.y) cam.centerOn(centre.x, centre.y);
    // Keep the selection pointing at the (possibly moved) object in the new view.
    if (this.selected) {
      const obj = this.objects(this.selected.layer).find((o) => propOf<string>(o, 'key') === this.selected!.key);
      this.selected = obj ? { ...this.selected, obj } : undefined;
    }
    this.renderPanel();
  }

  private objects(layer: EditLayer): Obj[] {
    return this.view.layers.find((l) => l.name === layer)?.objects ?? [];
  }

  /** The reason the next edit of this kind gets: the panel's explicit pick, or the operation's default. */
  private reasonFor(op: Edit['op']): EditReason {
    return this.reasonOverride ?? DEFAULT_REASON[op];
  }

  private record(edit: Omit<Edit, 'id' | 'at' | 'reason' | 'note'>, reason?: EditReason) {
    const note = ($('note') as HTMLInputElement).value.trim();
    this.pending.push({ id: newEditId(), at: new Date().toISOString(), reason: this.reasonOverride ?? reason ?? this.reasonFor(edit.op), ...(note ? { note } : {}), ...edit });
    this.resetReason();
    this.refresh();
  }

  /** An explicit reason and note apply to one edit only. */
  private resetReason() {
    this.reasonOverride = undefined;
    ($('note') as HTMLInputElement).value = '';
  }

  private sourceOf(p: Pick): Edit['source'] {
    const osm = propOf<string>(p.obj, 'osm');
    return { rule: propOf<string>(p.obj, 'rule'), osm: osm ? osm.split(' ') : [], type: p.obj.type };
  }

  private removeSelected() {
    const p = this.selected;
    if (!p || p.layer === 'parking') return;
    this.draft = undefined;
    this.selected = undefined;
    this.record({ op: 'remove', layer: p.layer, target: p.key, source: this.sourceOf(p) });
  }

  /** The draft as (unrecorded) edits, for previewing. */
  private draftEdits(): Edit[] {
    const d = this.draft;
    if (!d) return [];
    const base = { id: 'draft', at: '', layer: d.layer, target: d.key, reason: DEFAULT_REASON.move, source: d.source };
    const out: Edit[] = [];
    if (d.from.lat !== d.to.lat || d.from.lon !== d.to.lon) out.push({ ...base, op: 'move', from: d.from, to: d.to });
    if (d.angle) out.push({ ...base, op: 'rotate', angle: d.angle });
    return out;
  }

  /** Nudges the selection (not logged until confirmed). */
  private moveSelected(dx: number, dy: number) {
    const p = this.selected;
    if (!p || p.layer === 'parking' || (!dx && !dy)) return;
    const geo = mapGeo(this.view);
    const here = geo.toLatLon(p.obj.x, p.obj.y);
    this.draft ??= { layer: p.layer, key: p.key, from: here, to: here, angle: 0, source: this.sourceOf(p) };
    this.draft.to = geo.toLatLon(p.obj.x + dx, p.obj.y + dy);
    this.refresh();
  }

  /** Rotates the selected polyline marking (not logged until confirmed). */
  private rotateSelected(deg: number) {
    const p = this.selected;
    if (!p || !p.obj.polyline || !deg) return;
    const here = mapGeo(this.view).toLatLon(p.obj.x, p.obj.y);
    this.draft ??= { layer: p.layer, key: p.key, from: here, to: here, angle: 0, source: this.sourceOf(p) };
    this.draft.angle = ((this.draft.angle + deg + 180) % 360 + 360) % 360 - 180;
    this.refresh();
  }

  private confirmDraft() {
    const edits = this.draftEdits();
    if (!this.draft) return;
    this.draft = undefined;
    for (const e of edits) {
      const { id: _id, at: _at, reason: _r, ...rest } = e;
      this.record(rest);
    }
    this.refresh();
  }

  private brushWidth() {
    return Phaser.Math.Clamp(Math.round(Number(($('paint-width') as HTMLInputElement).value)) || 1, 1, 12);
  }

  private startStroke() {
    this.draft = undefined;
    this.stroke = [];
    this.renderPanel();
  }

  private endStroke(confirm: boolean) {
    const pts = this.stroke;
    this.stroke = undefined;
    if (confirm && pts?.length) {
      const geo = mapGeo(this.view);
      this.record({ op: 'paint', layer: 'ground', paint: { tile: ($('paint-tile') as HTMLSelectElement).value as PaintTile, points: pts.map((q) => geo.toLatLon(q.x, q.y)), ...(this.brushWidth() > 1 ? { width: this.brushWidth() } : {}) }, source: { rule: 'edit.paint' } });
    }
    this.renderPanel();
  }

  /** Where the next stroke point goes: the middle of the tile under the cursor; Shift locks to the previous point's row/column. */
  private strokePoint(x: number, y: number, lock: boolean) {
    let q = { x: (Math.floor(x / 16) + 0.5) * 16, y: (Math.floor(y / 16) + 0.5) * 16 };
    const last = this.stroke?.[this.stroke.length - 1];
    if (lock && last) q = Math.abs(q.x - last.x) >= Math.abs(q.y - last.y) ? { x: q.x, y: last.y } : { x: last.x, y: q.y };
    return q;
  }

  private cancelDraft() {
    if (!this.draft) return;
    this.draft = undefined;
    this.refresh();
  }

  private addObject(layer: EditLayer, type: string, x: number, y: number, props: Record<string, string | number | boolean>) {
    const id = newEditId();
    const note = ($('note') as HTMLInputElement).value.trim();
    this.pending.push({ id, at: new Date().toISOString(), op: 'add', layer, add: { type, at: mapGeo(this.view).toLatLon(x, y), props }, reason: this.reasonFor('add'), ...(note ? { note } : {}) });
    this.resetReason();
    this.refresh();
    const obj = this.objects(layer).find((o) => propOf<string>(o, 'key') === `edit:${id}`);
    if (obj) this.select({ layer, obj, key: `edit:${id}` });
  }

  // ---------------------------------------------------------------------------------------------
  // Parking lots: polygons from the `parking` layer, with a yes/no decision for painted stalls

  private lots(): Obj[] {
    return this.objects('parking');
  }

  /** Whether the lot will have stalls once the map is rebuilt: the saved/pending decision, else what was generated. */
  private lotWantsStalls(o: Obj): boolean {
    const decided = propOf<boolean>(o, 'slots');
    return typeof decided === 'boolean' ? decided : propOf<string>(o, 'status') === 'stalls';
  }

  private lotChanged(o: Obj): boolean {
    return this.lotWantsStalls(o) !== (propOf<string>(o, 'status') === 'stalls');
  }

  private lotColour(o: Obj): number {
    if (this.lotWantsStalls(o)) return LOT_COLOURS.yes;
    return propOf<string>(o, 'status') === 'candidate' ? LOT_COLOURS.candidate : LOT_COLOURS.no;
  }

  private lotLabel(o: Obj): string {
    return o.name || propOf<string>(o, 'osm') || '?';
  }

  private lotPoints(o: Obj) {
    return (o.polygon ?? []).map((q) => new Phaser.Math.Vector2(o.x + q.x, o.y + q.y));
  }

  private lotArea(o: Obj): number {
    const pts = this.lotPoints(o);
    let a = 0;
    pts.forEach((q, i) => {
      const n = pts[(i + 1) % pts.length];
      a += q.x * n.y - n.x * q.y;
    });
    return Math.abs(a) / 2;
  }

  /** The smallest lot polygon containing the point. */
  private pickLot(x: number, y: number): Pick | undefined {
    let best: Pick | undefined;
    let bestArea = Infinity;
    for (const obj of this.lots()) {
      const key = propOf<string>(obj, 'key');
      if (!key || !pointInPolygon(x, y, this.lotPoints(obj))) continue;
      const area = this.lotArea(obj);
      if (area < bestArea) [best, bestArea] = [{ layer: 'parking', obj, key }, area];
    }
    return best;
  }

  private decideLot(p: Pick, stalls: boolean) {
    if (this.lotWantsStalls(p.obj) === stalls) return;
    this.record({ op: 'set', layer: 'parking', target: p.key, set: { slots: stalls }, source: this.sourceOf(p) }, stalls ? 'missing' : 'not-real');
  }

  private focusLot(o: Obj) {
    const pts = this.lotPoints(o);
    const xs = pts.map((q) => q.x);
    const ys = pts.map((q) => q.y);
    const cam = this.cameras.main;
    const w = Math.max(...xs) - Math.min(...xs) + 64;
    const h = Math.max(...ys) - Math.min(...ys) + 64;
    const fit = Math.min(cam.width / w, cam.height / h);
    this.zoomIndex = Math.max(0, ZOOMS.filter((z) => z <= fit).length - 1);
    cam.setZoom(ZOOMS[this.zoomIndex]);
    cam.centerOn((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2);
  }

  private drawLots() {
    const g = this.lotsGfx.clear();
    if (!this.visible.has('parking')) return;
    const z = this.cameras.main.zoom;
    for (const o of this.lots()) {
      const pts = this.lotPoints(o);
      if (pts.length < 3) continue;
      const colour = this.lotColour(o);
      const picked = this.selected?.key === propOf<string>(o, 'key');
      g.fillStyle(colour, picked ? 0.45 : 0.22);
      g.fillPoints(pts, true);
      // A white outline marks lots whose decision isn't in the map yet (rebuild to repaint their stalls).
      g.lineStyle((this.lotChanged(o) ? 3 : 1.5) / z, this.lotChanged(o) ? 0xffffff : colour, 1);
      g.strokePoints(pts, true);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Picking

  private pick(x: number, y: number): Pick | undefined {
    const r = PICK_RADIUS / this.cameras.main.zoom;
    let best: Pick | undefined;
    let bestD = r;
    for (const layer of LAYERS) {
      if (!this.visible.has(layer)) continue;
      for (const obj of this.objects(layer)) {
        const key = propOf<string>(obj, 'key');
        if (!key) continue;
        let d: number;
        if (obj.polyline && obj.polyline.length > 1) {
          d = Infinity;
          for (let i = 1; i < obj.polyline.length; i++) {
            const a = obj.polyline[i - 1];
            const b = obj.polyline[i];
            d = Math.min(d, distToSegment(x, y, obj.x + a.x, obj.y + a.y, obj.x + b.x, obj.y + b.y));
          }
        } else {
          // Lamps and signs: the post stands at the point, the sprite reaches ~20px up from it.
          const tall = layer === 'lights' || layer === 'signs';
          d = tall ? distToSegment(x, y, obj.x, obj.y, obj.x, obj.y - 18) : Math.hypot(x - obj.x, y - obj.y);
        }
        if (d < bestD) [best, bestD] = [{ layer, obj, key }, d];
      }
    }
    return best ?? (this.visible.has('parking') ? this.pickLot(x, y) : undefined);
  }

  private select(p: Pick | undefined) {
    if (this.draft) return; // confirm or cancel the draft first
    this.selected = p;
    this.renderPanel();
  }

  private drawHighlight() {
    const g = this.highlight.clear();
    if (this.stroke) {
      const ptr = this.input.activePointer;
      const world = this.cameras.main.getWorldPoint(ptr.x, ptr.y);
      const pts = [...this.stroke, this.strokePoint(world.x, world.y, this.shiftDown)];
      g.fillStyle(0xf2d16b, 0.45);
      for (const [c, r] of strokeCells(pts, this.brushWidth())) g.fillRect(c * 16, r * 16, 16, 16);
      g.lineStyle(2 / this.cameras.main.zoom, 0xf2d16b, 1);
      g.beginPath();
      pts.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
      g.strokePath();
      return;
    }
    const p = this.selected;
    if (!p) return;
    const z = this.cameras.main.zoom;
    const dx = this.drag?.kind === 'move' ? this.drag.now.x - this.drag.start.x : 0;
    const dy = this.drag?.kind === 'move' ? this.drag.now.y - this.drag.start.y : 0;
    g.lineStyle(2 / z, 0xf2d16b, 1);
    if (p.layer === 'parking') {
      g.strokePoints(this.lotPoints(p.obj), true);
    } else if (p.obj.polyline && p.obj.polyline.length > 1) {
      g.beginPath();
      p.obj.polyline.forEach((q, i) => (i ? g.lineTo(p.obj.x + q.x + dx, p.obj.y + q.y + dy) : g.moveTo(p.obj.x + q.x + dx, p.obj.y + q.y + dy)));
      g.strokePath();
      g.strokeCircle(p.obj.x + dx, p.obj.y + dy, 3 / z);
    } else {
      g.strokeCircle(p.obj.x + dx, p.obj.y + dy, 5 / z);
      if (p.layer !== 'markings') g.strokeRect(p.obj.x + dx - 7, p.obj.y + dy - 21, 14, 23);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Input

  private setupInput() {
    const cam = this.cameras.main;
    this.input.on('pointerdown', (ptr: Phaser.Input.Pointer) => {
      const world = cam.getWorldPoint(ptr.x, ptr.y);
      if (this.stroke && ptr.leftButtonDown()) {
        this.stroke.push(this.strokePoint(world.x, world.y, this.shiftDown));
        this.renderPanel();
        return;
      }
      if (ptr.leftButtonDown()) {
        const hit = this.pick(world.x, world.y);
        if (this.draft && !(hit && hit.key === this.selected?.key)) {
          this.drag = { kind: 'pan', x: ptr.x, y: ptr.y, sx: cam.scrollX, sy: cam.scrollY };
          return;
        }
        if (hit?.layer === 'parking') {
          this.select(hit);
          this.drag = { kind: 'pan', x: ptr.x, y: ptr.y, sx: cam.scrollX, sy: cam.scrollY };
          return;
        }
        if (hit && this.selected && hit.key === this.selected.key) {
          this.drag = { kind: 'move', start: world.clone(), now: world.clone() };
          return;
        }
        this.select(hit);
        if (hit) {
          this.drag = { kind: 'move', start: world.clone(), now: world.clone() };
          return;
        }
      }
      this.drag = { kind: 'pan', x: ptr.x, y: ptr.y, sx: cam.scrollX, sy: cam.scrollY };
    });
    this.input.on('pointermove', (ptr: Phaser.Input.Pointer) => {
      const world = cam.getWorldPoint(ptr.x, ptr.y);
      if (this.drag?.kind === 'pan') cam.setScroll(this.drag.sx - (ptr.x - this.drag.x) / cam.zoom, this.drag.sy - (ptr.y - this.drag.y) / cam.zoom);
      else if (this.drag?.kind === 'move') this.drag.now.set(world.x, world.y);
      const ll = this.track ? mapGeo(this.view).toLatLon(world.x, world.y) : undefined;
      $('status').textContent = `${Math.round(world.x)}, ${Math.round(world.y)} px  ·  ${ll ? `${ll.lat.toFixed(6)}, ${ll.lon.toFixed(6)}` : ''}  ·  zoom ${cam.zoom}×`;
    });
    this.input.on('pointerup', () => {
      const d = this.drag;
      this.drag = undefined;
      if (d?.kind === 'move') {
        const dx = Math.round(d.now.x - d.start.x);
        const dy = Math.round(d.now.y - d.start.y);
        if (Math.hypot(dx, dy) >= 1) this.moveSelected(dx, dy);
      }
    });
    this.input.on('wheel', (ptr: Phaser.Input.Pointer, _objs: unknown, _dx: number, dy: number) => {
      const before = cam.getWorldPoint(ptr.x, ptr.y);
      this.zoomIndex = Phaser.Math.Clamp(this.zoomIndex + (dy > 0 ? -1 : 1), 0, ZOOMS.length - 1);
      cam.setZoom(ZOOMS[this.zoomIndex]);
      cam.preRender();
      const after = cam.getWorldPoint(ptr.x, ptr.y);
      cam.setScroll(cam.scrollX + before.x - after.x, cam.scrollY + before.y - after.y);
    });

    for (const type of ['keydown', 'keyup'] as const) window.addEventListener(type, (ev) => (this.shiftDown = ev.shiftKey));
    const kb = this.input.keyboard!;
    kb.on('keydown', (ev: KeyboardEvent) => {
      if ((ev.target as HTMLElement)?.tagName === 'INPUT') return;
      const world = cam.getWorldPoint(this.input.activePointer.x, this.input.activePointer.y);
      if (this.stroke) {
        if (ev.key === 'Enter') this.endStroke(true);
        else if (ev.key === 'Escape') this.endStroke(false);
        else if (ev.key === 'Backspace') {
          this.stroke.pop();
          this.renderPanel();
        }
        return;
      }
      if (ev.key === 'w') this.startStroke();
      else if (ev.key === 'Delete' || ev.key === 'Backspace') this.removeSelected();
      else if (ev.key === 'Enter') this.confirmDraft();
      else if (this.selected?.obj.polyline && (ev.key === 'q' || ev.key === 'e')) this.rotateSelected((ev.key === 'q' ? -1 : 1) * (ev.shiftKey ? 1 : 5));
      else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'z') this.undo();
      else if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') {
        ev.preventDefault();
        void this.save();
      } else if (ev.key === 'l') this.addObject('lights', 'street_lamp', world.x, world.y, { source: 'edit' });
      else if (ev.key === 'k') this.addSign(world.x, world.y);
      else if (ev.key === 'Escape') this.draft ? this.cancelDraft() : this.select(undefined);
    });
  }

  update(_time: number, delta: number) {
    if (!this.track) return; // the map is still loading (create is async)
    const cam = this.cameras.main;
    const keys = this.input.keyboard!.createCursorKeys();
    const pan = (600 * delta) / 1000 / cam.zoom;
    if (keys.left.isDown) cam.scrollX -= pan;
    if (keys.right.isDown) cam.scrollX += pan;
    if (keys.up.isDown) cam.scrollY -= pan;
    if (keys.down.isDown) cam.scrollY += pan;
    this.track.updateChunks(cam.worldView);
    this.drawLots();
    this.drawHighlight();
  }

  // ---------------------------------------------------------------------------------------------
  // Panel

  private setupPanel() {
    $('reasons').addEventListener('change', (e) => {
      this.reasonOverride = (e.target as HTMLInputElement).value as EditReason;
      this.renderPanel();
    });
    for (const box of document.querySelectorAll<HTMLInputElement>('[data-layer]'))
      box.addEventListener('change', () => {
        const layer = box.dataset.layer as EditLayer;
        if (box.checked) this.visible.add(layer);
        else this.visible.delete(layer);
        if (this.selected?.layer === layer && !box.checked) this.selected = undefined;
        this.refresh();
      });
    $('paint-tile').innerHTML = PAINT_TILES.map((t) => `<option value="${t}">${t}</option>`).join('');
    const signs = $('add-sign') as HTMLSelectElement;
    signs.innerHTML =
      SPEED_LIMITS.map((v) => `<option value="speed:${v}">Speed limit ${v}</option>`).join('') +
      SIGN_KINDS.map((k) => `<option value="${k}">${k.replace('_', ' ')}</option>`).join('');
    signs.value = 'speed:30';
    window.addEventListener('beforeunload', (e) => {
      if (this.pending.length) e.preventDefault(); // unsaved edits: let the browser ask
    });
    $('draw-sidewalk').addEventListener('click', (e) => {
      (e.currentTarget as HTMLElement).blur(); // otherwise Enter/Space would re-click the button after confirming
      if (this.stroke) this.endStroke(true);
      else this.startStroke();
    });
    $('lot-filter').addEventListener('change', (e) => {
      this.lotFilter = (e.target as HTMLSelectElement).value as LotFilter;
      this.renderPanel();
    });
    $('undo').addEventListener('click', () => this.undo());
    $('save').addEventListener('click', () => void this.save());
    $('rebuild').addEventListener('click', () => void this.rebuild());
  }

  private addSign(x: number, y: number) {
    const [kind, v] = ($('add-sign') as HTMLSelectElement).value.split(':') as [SignKind, string | undefined];
    const value = v ? Number(v) : undefined;
    this.addObject('signs', kind, x, y, { frame: signFrame(kind, value)!, facing: 0, ...(value !== undefined ? { value } : {}) });
  }

  private renderPanel() {
    // Reason radios: the explicit pick, or the default for what you'd most likely do next with the selection.
    const shown = this.reasonOverride ?? (this.selected?.layer === 'parking' ? undefined : this.selected ? DEFAULT_REASON.remove : DEFAULT_REASON.add);
    $('reasons').innerHTML =
      Object.entries(EDIT_REASONS)
        .map(([k, label]) => `<label><input type="radio" name="reason" value="${k}" ${k === shown ? 'checked' : ''}/> ${label}</label>`)
        .join('') +
      `<div class="muted" style="margin-top:4px">${this.reasonOverride ? 'Applies to the next edit only.' : 'Default per action: remove → doesn’t exist, move → wrong position, add → missing, change → wrong value.'}</div>`;
    ($('draw-sidewalk') as HTMLButtonElement).textContent = this.stroke ? `Finish painting (${this.stroke.length} points)` : 'Paint ground';
    $('draw-hint').innerHTML = this.stroke ? 'Click to add points (snapped to tiles, <kbd>Shift</kbd> locks to a straight line) · <kbd>Enter</kbd> confirm · <kbd>Backspace</kbd> undo point · <kbd>Esc</kbd> cancel' : '<kbd>W</kbd> to start. Paints over water, grass, paving and roads (road edges are re-tiled); buildings are left alone.';
    const p = this.selected;
    const el = $('selected');
    if (!p) {
      el.className = 'muted';
      el.textContent = 'Click a lamp, sign, marking or parking lot.';
    } else if (p.layer === 'parking') {
      el.className = '';
      const o = p.obj;
      const yes = this.lotWantsStalls(o);
      el.innerHTML = `<dl class="kv">
        <dt>Lot</dt><dd>${this.lotLabel(o)}</dd>
        <dt>OSM</dt><dd><a href="https://www.openstreetmap.org/${propOf<string>(o, 'osm')}" target="_blank" rel="noopener">${propOf<string>(o, 'osm')}</a></dd>
        <dt>Tags</dt><dd>${[propOf<string>(o, 'parking') && `parking=${propOf<string>(o, 'parking')}`, propOf<string>(o, 'access') && `access=${propOf<string>(o, 'access')}`].filter(Boolean).join(' ') || '<span class="muted">untagged</span>'}</dd>
        <dt>Size</dt><dd>${propOf<number>(o, 'tiles')} tiles</dd>
        <dt>Generated</dt><dd>${propOf<string>(o, 'status') === 'stalls' ? `${propOf<number>(o, 'stalls')} stalls` : propOf<string>(o, 'why')}</dd>
      </dl>
      <div class="row" style="margin-top:8px">
        <button id="lot-yes" class="${yes ? 'primary' : ''}">Paint stalls</button>
        <button id="lot-no" class="${yes ? '' : 'primary'}">No stalls</button>
      </div>
      ${this.lotChanged(o) ? '<div class="muted" style="margin-top:4px">Changed: save, then Rebuild map to repaint the stalls.</div>' : ''}`;
      $('lot-yes').addEventListener('click', () => this.decideLot(p, true));
      $('lot-no').addEventListener('click', () => this.decideLot(p, false));
    } else {
      el.className = '';
      const osm = (propOf<string>(p.obj, 'osm') ?? '').split(' ').filter(Boolean);
      const props = (p.obj.properties ?? []).filter((q) => !['key', 'rule', 'osm', 'frame'].includes(q.name));
      el.innerHTML = `<dl class="kv">
        <dt>Type</dt><dd>${p.obj.type} <span class="muted">(${p.layer})</span></dd>
        <dt>Key</dt><dd>${p.key}</dd>
        <dt>Rule</dt><dd>${propOf<string>(p.obj, 'rule') ?? ''}</dd>
        <dt>OSM</dt><dd>${osm.map((r) => `<a href="https://www.openstreetmap.org/${r}" target="_blank" rel="noopener">${r}</a>`).join(' ') || '<span class="muted">none</span>'}</dd>
        ${props.map((q) => `<dt>${q.name}</dt><dd>${String(q.value)}</dd>`).join('')}
      </dl>
      <div class="row" style="margin-top:8px">
        <button id="sel-remove">Remove</button>
        ${p.obj.type === 'speed' ? `<select id="sel-speed">${SPEED_LIMITS.map((v) => `<option ${v === propOf<number>(p.obj, 'value') ? 'selected' : ''}>${v}</option>`).join('')}</select>` : ''}
      </div>`;
      $('sel-remove').addEventListener('click', () => this.removeSelected());
      const d = this.draft;
      el.insertAdjacentHTML(
        'beforeend',
        `${p.obj.polyline ? `<div class="row" style="margin-top:8px"><button id="rot-l">↺ 5°</button><button id="rot-r">↻ 5°</button><span class="muted">${d?.angle ?? 0}° · <kbd>Q</kbd>/<kbd>E</kbd>, <kbd>Shift</kbd> = 1°</span></div>` : ''}
        ${d ? `<div class="row" style="margin-top:8px"><button id="draft-ok" class="primary">Confirm change</button><button id="draft-cancel">Cancel</button></div><div class="muted">Unconfirmed: nothing is logged until you confirm (<kbd>Enter</kbd>).</div>` : ''}`,
      );
      document.getElementById('rot-l')?.addEventListener('click', () => this.rotateSelected(-5));
      document.getElementById('rot-r')?.addEventListener('click', () => this.rotateSelected(5));
      document.getElementById('draft-ok')?.addEventListener('click', () => this.confirmDraft());
      document.getElementById('draft-cancel')?.addEventListener('click', () => this.cancelDraft());
      document.getElementById('sel-speed')?.addEventListener('change', (e) => {
        const value = Number((e.target as HTMLSelectElement).value);
        this.record({ op: 'set', layer: p.layer, target: p.key, set: { value, frame: signFrame('speed', value)! }, source: this.sourceOf(p) });
      });
    }
    this.renderLots();
    const short = (e: Edit) => (e.layer === 'parking' ? `${e.target} → ${e.set?.slots ? 'stalls' : 'no stalls'}` : '') || `${e.target ?? e.add?.type ?? (e.paint ? `${e.paint.tile}, ${e.paint.points.length} points${e.paint.width ? `, ${e.paint.width} wide` : ''}` : '')}`.replace(/^(\w+):/, '');
    $('edits').innerHTML = [...this.saved.map((e) => ({ e, saved: true })), ...this.pending.map((e) => ({ e, saved: false }))]
      .reverse()
      .map(({ e, saved }) => `<li class="${saved ? 'saved' : ''}"><span class="op">${e.op}</span> ${e.layer} · ${short(e)}<br><span class="muted">${EDIT_REASONS[e.reason]}${e.note ? ` — ${e.note}` : ''}${saved ? ' · saved' : ''}</span></li>`)
      .join('');
    ($('save') as HTMLButtonElement).disabled = !this.pending.length;
    ($('save') as HTMLButtonElement).textContent = this.pending.length ? `Save (${this.pending.length})` : 'Saved';
    ($('undo') as HTMLButtonElement).disabled = !this.pending.length;
  }

  private renderLots() {
    const list = $('lots');
    const lots = this.lots();
    const status = (o: Obj) => propOf<string>(o, 'status');
    const shown = lots.filter((o) => {
      switch (this.lotFilter) {
        case 'stalls': return this.lotWantsStalls(o);
        case 'skipped': return !this.lotWantsStalls(o) && status(o) !== 'candidate';
        case 'candidate': return status(o) === 'candidate';
        case 'changed': return this.lotChanged(o);
        default: return true;
      }
    });
    // Needs-a-decision first (candidates, then big skipped lots), then lots that have stalls.
    const rank = (o: Obj) => (status(o) === 'candidate' ? 0 : status(o) === 'skipped' ? 1 : 2);
    shown.sort((a, b) => rank(a) - rank(b) || (propOf<number>(b, 'tiles') ?? 0) - (propOf<number>(a, 'tiles') ?? 0));
    const changed = lots.filter((o) => this.lotChanged(o)).length;
    ($('lot-filter') as HTMLSelectElement).value = this.lotFilter;
    $('lot-summary').textContent = `${lots.filter((o) => this.lotWantsStalls(o)).length} of ${lots.length} lots get stalls${changed ? ` · ${changed} changed, rebuild to apply` : ''}`;
    const scroll = list.scrollTop;
    list.innerHTML = shown
      .map((o) => {
        const key = propOf<string>(o, 'key');
        const yes = this.lotWantsStalls(o);
        const detail = status(o) === 'stalls' ? `${propOf<number>(o, 'stalls')} stalls` : propOf<string>(o, 'why');
        return `<li data-key="${key}" class="${this.selected?.key === key ? 'sel' : ''}">
          <span class="dot" style="background:#${this.lotColour(o).toString(16).padStart(6, '0')}"></span>
          <span class="lot-name">${this.lotLabel(o)}<br><span class="muted">${propOf<number>(o, 'tiles')} tiles · ${detail}${this.lotChanged(o) ? ' · <b>changed</b>' : ''}</span></span>
          <button data-yes="${key}" class="${yes ? 'primary' : ''}">Yes</button><button data-no="${key}" class="${yes ? '' : 'primary'}">No</button>
        </li>`;
      })
      .join('') || '<li class="muted">None.</li>';
    list.scrollTop = scroll;
    const byKey = (k: string | undefined): Pick | undefined => {
      const obj = lots.find((o) => propOf<string>(o, 'key') === k);
      return obj && k ? { layer: 'parking', obj, key: k } : undefined;
    };
    for (const li of list.querySelectorAll<HTMLElement>('li[data-key]'))
      li.addEventListener('click', (ev) => {
        const t = ev.target as HTMLElement;
        const pick = byKey(li.dataset.key);
        if (!pick) return;
        if (t.dataset.yes) return this.decideLot(pick, true);
        if (t.dataset.no) return this.decideLot(pick, false);
        this.select(pick);
        this.focusLot(pick.obj);
      });
  }

  private undo() {
    if (this.stroke) return this.endStroke(false);
    if (this.draft) return this.cancelDraft();
    if (!this.pending.pop()) return;
    this.refresh();
  }

  private async save() {
    if (!this.pending.length) return;
    const res = await fetch('/__editor/edits', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(this.pending) });
    if (!res.ok) {
      $('log').textContent = `Save failed: ${await res.text()}`;
      return;
    }
    this.saved.push(...this.pending);
    this.pending = [];
    $('log').textContent = 'Saved to data/edits/log.jsonl.';
    this.renderPanel();
  }

  private async rebuild() {
    if (this.pending.length) await this.save();
    $('log').textContent = 'Rebuilding the map (fetch-map)…';
    ($('rebuild') as HTMLButtonElement).disabled = true;
    try {
      const res = await fetch('/__editor/rebuild', { method: 'POST' });
      const out = (await res.json()) as { ok: boolean; output: string };
      $('log').textContent = out.output.split('\n').filter((l) => /Edits|Zebra|orphaned|Wrote|rror|Parking stalls/.test(l)).join('\n') || out.output;
      if (out.ok) await this.loadMap();
    } finally {
      ($('rebuild') as HTMLButtonElement).disabled = false;
    }
  }
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function pointInPolygon(x: number, y: number, pts: { x: number; y: number }[]) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++)
    if (pts[i].y > y !== pts[j].y > y && x < ((pts[j].x - pts[i].x) * (y - pts[i].y)) / (pts[j].y - pts[i].y) + pts[i].x) inside = !inside;
  return inside;
}
