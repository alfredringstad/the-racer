import Phaser from 'phaser';
import type { Car } from '../game/Car';
import type { Crowd } from '../game/People';
import { FONT, fontSafe } from '../game/font';
import { PALETTE } from '../game/palette';
import { latLonToPx } from '../game/spawns';
import { TILE_SIZE } from '../game/tiles';
import { prop, type TiledMap, type TrackMap } from '../game/TrackMap';
import { Dressings } from './Dressings';
import { Router, type Road } from './Router';
import { FIRST_MISSION, MISSIONS } from './chapters';
import { MissionRunner, type StoryHost } from './missions';
import { PLACES, placeById } from './places';
import { StoryState, TIME_LABEL, browserStore, type TimeOfDay } from './state';
import { StoryAudio } from './StoryAudio';
import { StoryNpcs, type ExtraKind, type NpcPose } from './StoryNpcs';
import { UNKNOWN_NAME, CARDS, ORDERS, CHOICES, DIALOGUE, GOALS, PAPERS, type Character } from './text';
import { Cinematics } from './ui/Cinematics';
import { DialogueBox } from './ui/DialogueBox';
import type { Modal } from './ui/modal';
import { DeliveryList } from './ui/DeliveryList';
import { Newspaper } from './ui/Newspaper';
import { ObjectiveHud } from './ui/ObjectiveHud';
import { Phone } from './ui/Phone';
import { RunHud } from './ui/RunHud';

export type StoryMode = 'new' | 'continue';

export interface StoryOptions {
  map: TiledMap;
  car: Car;
  metresPerTile: number;
  crowd: Crowd;
  track: TrackMap;
  /** Night switch of the lighting; the story calls it when the time of day changes. */
  setNight(night: boolean): void;
  /** Follow lerp the camera uses, so a look can hand control back. */
  followLerp: number;
}

/**
 * Runs the storyline inside the race scene: owns the story state and mission runner, implements the host the runner talks to
 * (dialogue, cards, newspaper, fades, objective), and tells the scene when to lock the player's controls.
 */
export class StoryDirector implements StoryHost {
  readonly state: StoryState;
  readonly runner: MissionRunner;
  private places = new Map<string, { x: number; y: number }>();
  private dialogue: DialogueBox;
  private cinema: Cinematics;
  private newspaper = new Newspaper();
  private deliveryList = new DeliveryList();
  private hud: ObjectiveHud;
  private modal?: Modal;
  private clock: Phaser.GameObjects.BitmapText;
  private clockBg: Phaser.GameObjects.Image;
  private debug?: Phaser.GameObjects.BitmapText;
  private goalNow?: { key: string; place: string };
  private store = browserStore();
  private keyHandlers: [string, (e?: KeyboardEvent) => void][] = [];
  private npcs: StoryNpcs;
  private audio: StoryAudio;
  private phone = new Phone();
  private runHud: RunHud;
  private dressings: Dressings;
  private router: Router;
  private nextGuide = 0;
  /** Van health during a timed run, 0..100, and where the leg began (for a retry). */
  private health = 100;
  private runStart?: { x: number; y: number; heading: number };
  private lastHit = 0;

  /**
   * The story state for this run: a fresh one for a new story, else the one in the registry (a restart) or the saved game.
   * Made before the scene builds the player's vehicle, which needs `startOf`.
   */
  static prepare(scene: Phaser.Scene, mode: StoryMode): StoryState {
    const registry = scene.registry;
    const store = browserStore();
    const resumed = mode === 'continue' ? ((registry.get('storyState') as StoryState | undefined) ?? (store && StoryState.load(store))) : undefined;
    const state = resumed || new StoryState();
    registry.set('storyState', state);
    return state;
  }

  /** Where the player's vehicle starts, in map px and degrees: the `start` of the mission the state is on (the first one for a new game). */
  static startOf(state: StoryState, map: TiledMap): { x: number; y: number; heading: number } | undefined {
    const d = state.data;
    const id = d.mission ?? (d.done.length === 0 ? FIRST_MISSION : undefined);
    const start = MISSIONS.find((m) => m.id === id)?.start;
    const place = start && placeById(start.place);
    return start && place ? { ...latLonToPx(map, place.lat, place.lon), heading: start.heading } : undefined;
  }

  constructor(
    private scene: Phaser.Scene,
    private opts: StoryOptions,
    state: StoryState,
    mode: StoryMode,
  ) {
    const registry = scene.registry;
    this.state = state;
    this.state.onChange(() => this.store && this.state.save(this.store));
    this.npcs = new StoryNpcs(scene);
    this.audio = new StoryAudio(scene);
    this.dressings = new Dressings(scene, opts.map, opts.track);
    // The GPS drives over the same street network as the NPC cars (not pedestrian streets).
    const roads: Road[] = [];
    for (const o of opts.map.layers.find((l) => l.name === 'streets')?.objects ?? []) {
      if (o.type !== 'street' || !o.polyline || o.polyline.length < 2) continue;
      const highway = prop<string>(o.properties, 'highway') ?? '';
      if (['pedestrian', 'footway', 'steps', 'path', 'cycleway'].includes(highway) || prop<boolean>(o.properties, 'noCars')) continue;
      roads.push({ name: o.name, pts: o.polyline.map((p) => ({ x: o.x + p.x, y: o.y + p.y })), oneway: prop<number>(o.properties, 'oneway') ?? 0, roundabout: !!prop<boolean>(o.properties, 'roundabout') });
    }
    this.router = new Router(roads, opts.metresPerTile / TILE_SIZE);

    for (const p of PLACES) this.places.set(p.id, latLonToPx(opts.map, p.lat, p.lon));
    this.dialogue = new DialogueBox(scene);
    // Micke is a stranger to himself until the call: the name tag says so until the flag is set.
    this.dialogue.nameOf = (who) => (who === 'MICKE' && !this.state.hasFlag('knows.name') ? UNKNOWN_NAME : who);
    this.dialogue.onFlag = (flag) => this.state.setFlag(flag);
    this.cinema = new Cinematics(scene, { target: opts.car, lerp: opts.followLerp });
    this.hud = new ObjectiveHud(scene, opts.metresPerTile / TILE_SIZE);
    this.runHud = new RunHud(scene);

    const { width } = scene.scale;
    this.clockBg = scene.add.image(0, 2, 'px').setOrigin(0).setTint(PALETTE.uiBg).setAlpha(0.75).setScrollFactor(0).setDepth(99);
    this.clock = scene.add.bitmapText(0, 2, FONT.key, '').setTint(PALETTE.uiText).setScrollFactor(0).setDepth(100);
    this.refreshClock(width);
    this.state.onChange((what) => {
      if (what === 'day' || what === 'time' || what === 'money') this.refreshClock(width);
    });

    this.runner = new MissionRunner(this.state, this, MISSIONS);
    this.bindKeys();
    if (import.meta.env.DEV) this.exposeDebug();

    if (mode === 'new') {
      this.state.setProgress(null, 0);
      this.runner.start(FIRST_MISSION);
    } else this.runner.resume();
    this.timeChanged(this.state.data.time);
    registry.set('story', 'continue'); // restarts (R, V) from here on pick the story up where it is
  }

  /** The running mission opens with a fade to black: the scene must not fade in over it. */
  get startsBlack() {
    const step = this.runner.current?.steps[this.runner.stepIndex];
    return step?.t === 'fade' && step.dir === 'out';
  }

  /** True while something on screen has taken over: the player's controls are off. */
  get locked() {
    return !!this.modal || this.dialogue.active || this.runner.busy;
  }

  update(time: number, delta: number) {
    this.runner.update(delta);
    this.npcs.update();
    this.dressings.update(time);
    this.dialogue.sync();
    this.opts.car.setBrokenLamp(this.state.hasFlag('lamp.broken'));
    const g = this.goalNow && this.places.get(this.goalNow.place);
    this.hud.set(this.goalNow && g ? { text: GOALS[this.goalNow.key] ?? '', x: g.x, y: g.y, place: placeById(this.goalNow.place)?.name ?? '' } : undefined);
    if (time >= this.nextGuide) {
      this.nextGuide = time + 250;
      this.hud.setGuidance(g && !this.locked ? this.router.guide(this.opts.car, this.opts.car.heading, g) : undefined);
    }
    this.hud.update(time, this.opts.car, this.locked);
    const run = this.runner.run;
    this.opts.car.condition = run ? 0.6 + 0.4 * (this.health / 100) : 1;
    // While a run is on, the countdown and health bar take the place of the clock; both hide with the rest of the HUD while zoomed.
    const hudOn = !!run && this.hidden.length === 0;
    if (hudOn !== this.runHud.visible) this.runHud.show(hudOn);
    this.clock.setVisible(!run && this.hidden.length === 0);
    this.clockBg.setVisible(!run && this.hidden.length === 0);
    if (run) this.runHud.update(delta, run.left, this.health);
    this.debug?.setText(this.debugText());
  }

  destroy() {
    for (const [ev, fn] of this.keyHandlers) this.scene.input.keyboard?.off(ev, fn);
    this.hud.destroy();
    this.runHud.destroy();
    this.dialogue.hide();
    this.npcs.clear();
    this.dressings.clear();
    this.audio.destroy();
  }

  // --- keys

  private bindKeys() {
    const kb = this.scene.input.keyboard!;
    const on = (ev: string, fn: (e?: KeyboardEvent) => void) => {
      kb.on(ev, fn);
      this.keyHandlers.push([ev, fn]);
    };
    const confirm = () => (this.modal ? this.modal.confirm() : this.dialogue.confirm());
    on('keydown-ENTER', confirm);
    on('keydown-E', confirm);
    on('keydown-M', () => this.audio.toggleMute());
    on('keydown-SPACE', () => (this.locked ? confirm() : undefined));
    const move = (d: -1 | 1) => (this.modal ? this.modal.move(d) : this.dialogue.move(d));
    on('keydown-UP', () => move(-1));
    on('keydown-W', () => move(-1));
    on('keydown-DOWN', () => move(1));
    on('keydown-S', () => move(1));
    // P: read the latest paper again.
    on('keydown-P', () => {
      const last = this.state.data.papers.at(-1);
      if (!this.locked && last && PAPERS[last]) this.showModal(this.newspaper.open(this.scene, PAPERS[last], () => (this.modal = undefined)));
    });
    if (import.meta.env.DEV)
      on('keydown-BACKTICK', () => {
        if (this.debug) {
          this.debug.destroy();
          this.debug = undefined;
        } else this.debug = this.scene.add.bitmapText(3, 36, FONT.key, '').setTint(PALETTE.uiAccent).setScrollFactor(0).setDepth(130);
      });
  }

  private showModal(m: Modal) {
    this.modal = m;
  }

  // --- clock

  private refreshClock(width: number) {
    const d = this.state.data;
    const money = d.money > 0 ? `   ${d.money} KR` : '';
    this.clock.setText(fontSafe(`${this.state.dayName} ${TIME_LABEL[d.time]}${money}`));
    const x = Math.round((width - this.clock.width) / 2);
    this.clock.setX(x);
    this.clockBg.setX(x - 2).setDisplaySize(this.clock.width + 3, 9);
  }

  // --- StoryHost

  playerPos() {
    return { x: this.opts.car.x, y: this.opts.car.y };
  }
  placePos(id: string) {
    return this.places.get(id);
  }
  say(key: string, done: () => void) {
    this.dialogue.say(DIALOGUE[key], done);
  }
  choose(key: string, done: (picked: number) => void) {
    this.dialogue.choose(CHOICES[key], done);
  }
  card(key: string, done: () => void) {
    this.showModal(
      this.cinema.card(CARDS[key], () => {
        this.modal = undefined;
        done();
      }),
    );
  }
  paper(key: string, done: () => void) {
    this.showModal(
      this.newspaper.open(this.scene, PAPERS[key], () => {
        this.modal = undefined;
        done();
      }),
    );
  }
  orders(key: string, done: () => void, opts: { checked?: number; delivered?: boolean } = {}) {
    this.showModal(
      this.deliveryList.open(
        this.scene,
        ORDERS[key],
        () => {
          this.modal = undefined;
          done();
        },
        { checked: opts.checked, tick: opts.delivered, onTick: () => this.audio.delivered() },
      ),
    );
  }
  fade(dir: 'out' | 'in', ms: number, done: () => void) {
    this.cinema.fade(dir, ms, done);
  }
  bars(on: boolean, done: () => void) {
    this.cinema.bars(on, done);
  }
  look(place: string, hold: number, done: () => void) {
    const at = this.places.get(place);
    if (at) this.cinema.look(at, hold, done);
    else done();
  }
  focus(target: { place?: string; npc?: Character; zoom?: number }, ms: number, done: () => void) {
    const at = (target.npc && this.npcs.position(target.npc)) || (target.place && this.places.get(target.place));
    if (!at) return done();
    // Moves and zooms together; done when both have finished.
    let left = target.zoom !== undefined ? 2 : 1;
    const part = () => {
      if (--left === 0) done();
    };
    this.cinema.focus(at, ms, part);
    if (target.zoom !== undefined) this.zoom(target.zoom, ms, part);
  }
  follow(done: () => void) {
    this.cinema.refollow(done);
  }
  track(id: string, lerp: number) {
    const sprite = this.npcs.sprite(id);
    if (sprite) this.cinema.track(sprite, lerp);
  }
  zoom(to: number, ms: number, done: () => void) {
    if (to !== 1) this.hideHud(true);
    this.cinema.zoom(to, ms, () => {
      if (to === 1) this.hideHud(false);
      done();
    });
  }
  crowd(level: 'quiet' | 'normal') {
    const crowd = this.opts.crowd;
    crowd.population = level === 'normal' ? undefined : 0;
    if (level === 'quiet') crowd.clear();
  }
  walk(id: string, to: string, ms: number, run: boolean, done: () => void) {
    const at = this.places.get(to);
    if (at) this.npcs.walk(id, at, ms, run, done);
    else done();
  }
  extra(op: { id: string; kind?: ExtraKind; variant?: number; place?: string; face?: 'left' | 'right'; leash?: string; remove?: boolean }) {
    if (op.remove) return this.npcs.remove(op.id, () => {}, true);
    const at = op.place && this.places.get(op.place);
    if (at) this.npcs.spawnExtra(op.id, op.kind ?? 'adult', op.variant ?? 0, at, op.face, op.leash);
  }
  bark(id: string, times: number) {
    this.audio.bark(times);
    for (let i = 0; i < times; i++) this.scene.time.delayedCall(i * 320, () => this.npcs.say(id, 'VOFF!'));
  }
  inView(id: string) {
    return this.dressings.inView(id, this.scene.cameras.main.worldView);
  }
  dress(id: string, on: boolean) {
    this.dressings.set(id, on);
  }
  prop(op: { id: string; place?: string; remove?: boolean }) {
    if (op.remove) return this.npcs.removeProp(op.id);
    const at = op.place && this.places.get(op.place);
    if (at) this.npcs.addProp(op.id, 'story-paper', at);
  }

  private hidden: Phaser.GameObjects.GameObject[] = [];
  /** Hides the race HUD (speed, clock, street sign...) while the camera is zoomed, since screen-fixed objects scale with the zoom. */
  private hideHud(hide: boolean) {
    if (hide) {
      for (const o of this.scene.children.list as (Phaser.GameObjects.GameObject & Phaser.GameObjects.Components.ScrollFactor & Phaser.GameObjects.Components.Visible & Phaser.GameObjects.Components.Depth)[])
        if (o.scrollFactorX === 0 && o.depth >= 98 && o.depth <= 100.5 && o.visible) {
          o.setVisible(false);
          this.hidden.push(o);
        }
    } else {
      for (const o of this.hidden) (o as unknown as Phaser.GameObjects.Components.Visible).setVisible(true);
      this.hidden = [];
    }
  }
  npc(op: { id: Character; place?: string; pose?: NpcPose; remove?: boolean }, done: () => void) {
    if (op.remove) return this.npcs.remove(op.id, done);
    const at = op.place && this.places.get(op.place);
    if (at) this.npcs.spawn(op.id, at, op.pose ?? 'stand');
    else if (op.pose) return this.npcs.setPose(op.id, op.pose, done);
    done();
  }
  call(who: Character | 'UNKNOWN', key: string, done: () => void) {
    this.audio.ring();
    this.showModal(
      this.phone.show(this.scene, who === 'UNKNOWN' ? 'OKÄNT NUMMER' : `${who} RINGER`, () => {
        this.audio.stopRing();
        this.modal = undefined;
        this.dialogue.say(DIALOGUE[key], () => {
          this.audio.hangUp();
          done();
        });
      }),
    );
  }
  sound(name: 'buzz' | 'quiet') {
    if (name === 'buzz') this.audio.buzz(9);
    else this.audio.stopBuzz();
  }
  flashVan(done: () => void) {
    const car = this.opts.car;
    this.audio.keyBeep();
    this.scene.tweens.add({
      targets: [car.sprite],
      alpha: 0.35,
      duration: 160,
      yoyo: true,
      repeat: 3,
      onComplete: () => {
        car.sprite.setAlpha(1);
        done();
      },
    });
  }
  goal(goal: { key: string; place: string } | null) {
    this.goalNow = goal ?? undefined;
  }
  teleport(place: string) {
    const at = this.places.get(place);
    if (!at) return;
    const car = this.opts.car;
    car.x = at.x;
    car.y = at.y;
    car.vx = car.vy = 0;
    this.scene.cameras.main.centerOn(at.x, at.y);
  }
  runBegin() {
    this.health = 100;
    const car = this.opts.car;
    this.runStart = { x: car.x, y: car.y, heading: car.heading };
  }
  runEnd() {
    this.opts.car.condition = 1;
  }
  runFailed(reason: 'time' | 'wrecked', done: () => void) {
    const key = reason === 'time' ? 'run.late' : 'run.wrecked';
    this.cinema.fade('out', 500, () =>
      this.showModal(
        this.cinema.card(CARDS[key], () => {
          this.modal = undefined;
          const car = this.opts.car;
          const at = this.runStart;
          if (at) {
            car.x = at.x;
            car.y = at.y;
            car.heading = at.heading;
            car.vx = car.vy = 0;
            this.scene.cameras.main.centerOn(at.x, at.y);
          }
          this.health = 100;
          this.cinema.fade('in', 500, done);
        }),
      ),
    );
  }

  /** Damage to the van from a crash (`impact`, px/s) or from running people over (`people`); only counts during a timed run. */
  damage(time: number, impact: number, people: number) {
    if (!this.runner.run || this.locked) return;
    let hit = people * 6;
    if (impact > 25) hit += Math.min(30, (impact - 10) * 0.1);
    if (hit <= 0 || time - this.lastHit < 350) return;
    this.lastHit = time;
    this.health = Math.max(0, this.health - hit);
    if (this.health <= 0) this.runner.fail('wrecked');
  }

  timeChanged(time: TimeOfDay) {
    this.opts.setNight(time === 'night');
  }

  // --- dev tools

  private debugText() {
    const d = this.state.data;
    const t = Object.entries(d.trust).map(([k, v]) => `${k.slice(0, 3)}${v}`).join(' ');
    return fontSafe(
      [
        `CH${d.chapter} ${this.state.dayName} ${d.time}`,
        `${d.mission ?? '-'} STEP ${d.step}`,
        `${d.money} KR  CITY ${d.cityStage}  PATH ${d.path ?? '-'}`,
        t,
        `MEM ${d.memories.join(',') || '-'}`,
        `FLAGS ${d.flags.join(',') || '-'}`,
      ].join('\n'),
    );
  }

  /** window.story in the browser console: jump(missionId, step?), flag(name), money(n), stage(n), tp(placeId), places(), state. */
  private exposeDebug() {
    const api = {
      state: this.state,
      runner: this.runner,
      jump: (id: string, step = 0) => {
        this.modal?.dispose?.();
        this.modal = undefined;
        this.dialogue.hide();
        this.npcs.clear();
        this.dressings.clear();
        this.audio.stopRing();
        this.scene.cameras.main.setZoom(1);
        this.hideHud(false);
        this.runner.start(id, step);
      },
      flag: (f: string) => this.state.setFlag(f),
      money: (n: number) => this.state.addMoney(n),
      stage: (n: number) => this.state.setCityStage(n),
      tp: (id: string) => this.teleport(id),
      guide: () => {
        const g = this.goalNow && this.places.get(this.goalNow.place);
        return g && this.router.guide(this.opts.car, this.opts.car.heading, g);
      },
      route: () => {
        const g = this.goalNow && this.places.get(this.goalNow.place);
        return g && this.router.debugRoute(this.opts.car, this.opts.car.heading, g);
      },
      tpLL: (lat: number, lon: number) => {
        const at = latLonToPx(this.opts.map, lat, lon);
        this.opts.car.x = at.x;
        this.opts.car.y = at.y;
        this.opts.car.vx = this.opts.car.vy = 0;
        this.scene.cameras.main.centerOn(at.x, at.y);
      },
      places: () => PLACES.map((p) => p.id),
      reset: () => {
        this.store && StoryState.erase(this.store);
        this.scene.registry.set('story', 'new');
        this.scene.scene.restart();
      },
    };
    (window as unknown as { story: typeof api }).story = api;
  }
}
