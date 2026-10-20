/**
 * Missions: a mission is a list of steps, run in order by `MissionRunner`. Steps are plain data; everything the player sees or
 * hears goes through the `StoryHost` interface, so the runner has no Phaser in it and is tested with tsx (scripts/test-story.ts).
 */
import type { Pt } from '../game/polyline';
import { TRUST_GROUPS, TIMES, type StoryState, type TimeOfDay, type TrustGroup } from './state';
import type { Character } from './text';
import type { ExtraKind, NpcPose } from './StoryNpcs';

/** Changes to the story state; every field is optional. */
export interface Effect {
  flags?: string[];
  unflags?: string[];
  money?: number;
  trust?: Partial<Record<TrustGroup, number>>;
  memories?: string[];
  /** Weekday index (0 = Monday) and time of day. */
  day?: { day: number; time?: TimeOfDay };
  time?: TimeOfDay;
  chapter?: number;
  path?: 'yes' | 'no';
  cityStage?: number;
  /** Place id to put the player at. */
  teleport?: string;
}

interface Guard {
  /** Run the step only if this flag is set. */
  if?: string;
  /** Run the step only if this flag is not set. */
  unless?: string;
}

export type Step = Guard &
  (
    /** Drive to a place. With `seconds` it is a timed delivery run: a countdown and a health bar, and running out of time or wrecking the van restarts the leg. */
    | { t: 'goTo'; place: string; goal: string; radius?: number; seconds?: number; /** While driving there: the first time a set of scenery (a `dress` id) comes into view, the clock stops and this dialogue plays (once per game). */ see?: { id: string; key: string } }
    | { t: 'say'; key: string }
    | { t: 'choose'; key: string; effects: Effect[] }
    | { t: 'card'; key: string }
    | { t: 'paper'; key: string }
    /** A clipboard with the day's delivery order (a key of ORDERS in text.ts). */
    | { t: 'orders'; key: string; /** Stops done: their boxes are ticked. */ checked?: number; /** Tick the last done stop with a pop and point at the next (a delivery just made). */ delivered?: boolean }
    | { t: 'wait'; seconds: number; /** Keep the player's controls while waiting. */ free?: boolean }
    | { t: 'fade'; dir: 'out' | 'in'; ms?: number }
    | { t: 'bars'; on: boolean }
    | { t: 'look'; place: string; hold: number }
    /** Moves the camera off the player to a place or a character (at once when `ms` is 0). */
    | { t: 'focus'; place?: string; npc?: Character; ms?: number; /** Zoom to this level while moving. */ zoom?: number }
    /** The camera follows someone (a named character or an extra) wherever they go, until the next `focus` or `follow`. */
    | { t: 'track'; id: string; lerp?: number }
    /** Hands the camera back to the player's vehicle. */
    | { t: 'follow' }
    /** The camera zooms to `to` (1 = normal) over `ms` (0 = at once). The HUD is hidden while zoomed in. */
    | { t: 'zoom'; to: number; ms?: number }
    /** How many people are about: `quiet` empties the city, `normal` restores it. */
    | { t: 'crowd'; level: 'quiet' | 'normal' }
    /** A named character in the world: spawn at a place in a pose, change pose, or remove. */
    | { t: 'npc'; id: Character; place?: string; pose?: NpcPose; remove?: boolean }
    /** Anyone (a named character or an extra) walks or runs to a place; `wait: false` lets the scene go on while they move. */
    | { t: 'walk'; id: string; to: string; ms: number; run?: boolean; wait?: boolean }
    /** An anonymous person or dog in the world: spawn at a place, or remove. */
    | { t: 'extra'; id: string; kind?: ExtraKind; variant?: number; place?: string; face?: 'left' | 'right'; /** Id of whoever holds this dog's lead. */ leash?: string; remove?: boolean }
    /** A dog barks (sound and a "VOFF!" over it). */
    | { t: 'bark'; id: string; times?: number }
    /** A flat prop on the ground (`paper`): put at a place or remove. */
    | { t: 'prop'; id: string; place?: string; remove?: boolean }
    /** Switches a set of scenery on or off (the police cordon round the Rådhuset: `radhuset-police`). */
    | { t: 'dress'; id: string; on: boolean }
    /** A phone call: it rings until the player answers, then the dialogue plays. `UNKNOWN` shows an unknown number. */
    | { t: 'call'; who: Character | 'UNKNOWN'; key: string }
    | { t: 'sound'; name: 'buzz' | 'quiet' }
    /** The player's vehicle flashes its lights (it was found by pressing the key). */
    | { t: 'flashVan' }
    | { t: 'effect'; effect: Effect }
  );

export interface Mission {
  id: string;
  chapter: number;
  /** Where the player's vehicle stands when the mission starts or is resumed (heading in degrees, 0 = east, 90 = south). */
  start?: { place: string; heading: number };
  /** Steps a reload or restart may resume at (it goes back to the nearest one before the saved step). Default: any step. A cutscene sets only its start and the first step after it, since its set-up (characters, camera, black screen) lives in steps before. */
  checkpoints?: number[];
  steps: Step[];
  /** Mission started when this one completes. */
  next?: string;
}

/** What the runner needs from the game. Every async method calls `done` exactly once when it has finished. */
export interface StoryHost {
  playerPos(): Pt;
  placePos(id: string): Pt | undefined;
  say(key: string, done: () => void): void;
  choose(key: string, done: (picked: number) => void): void;
  card(key: string, done: () => void): void;
  paper(key: string, done: () => void): void;
  orders(key: string, done: () => void, opts?: { checked?: number; delivered?: boolean }): void;
  fade(dir: 'out' | 'in', ms: number, done: () => void): void;
  bars(on: boolean, done: () => void): void;
  look(place: string, hold: number, done: () => void): void;
  focus(target: { place?: string; npc?: Character; zoom?: number }, ms: number, done: () => void): void;
  follow(done: () => void): void;
  track(id: string, lerp: number): void;
  zoom(to: number, ms: number, done: () => void): void;
  crowd(level: 'quiet' | 'normal'): void;
  npc(op: { id: Character; place?: string; pose?: NpcPose; remove?: boolean }, done: () => void): void;
  walk(id: string, to: string, ms: number, run: boolean, done: () => void): void;
  extra(op: { id: string; kind?: ExtraKind; variant?: number; place?: string; face?: 'left' | 'right'; leash?: string; remove?: boolean }): void;
  bark(id: string, times: number): void;
  prop(op: { id: string; place?: string; remove?: boolean }): void;
  dress(id: string, on: boolean): void;
  /** Whether a set of scenery switched on with `dress` is on screen. */
  inView(id: string): boolean;
  call(who: Character | 'UNKNOWN', key: string, done: () => void): void;
  sound(name: 'buzz' | 'quiet'): void;
  flashVan(done: () => void): void;
  /** The active objective (or null for none). */
  goal(goal: { key: string; place: string } | null): void;
  teleport(place: string): void;
  /** A timed run starts (`seconds` on the clock), ends (arrived, or the mission moved on), or fails (`time` or `wrecked`: put the player back at the start of the leg, then call `done`). */
  runBegin(seconds: number): void;
  runEnd(): void;
  runFailed(reason: 'time' | 'wrecked', done: () => void): void;
  /** The time of day changed. */
  timeChanged(time: TimeOfDay): void;
}

export const DEFAULT_RADIUS = 28;

/** Applies an effect to the state; returns the time of day it set, if any. */
export function applyEffect(state: StoryState, e: Effect, host?: Pick<StoryHost, 'teleport' | 'timeChanged'>) {
  for (const f of e.flags ?? []) state.setFlag(f);
  for (const f of e.unflags ?? []) state.clearFlag(f);
  if (e.money) state.addMoney(e.money);
  for (const g of TRUST_GROUPS) if (e.trust?.[g]) state.addTrust(g, e.trust[g]!);
  for (const m of e.memories ?? []) state.addMemory(m);
  if (e.chapter !== undefined) state.setChapter(e.chapter);
  if (e.path) state.setPath(e.path);
  if (e.cityStage !== undefined) state.setCityStage(e.cityStage);
  if (e.day) {
    state.setDay(e.day.day, e.day.time ?? 'morning');
    host?.timeChanged(state.data.time);
  } else if (e.time) {
    state.setTime(e.time);
    host?.timeChanged(e.time);
  }
  if (e.teleport) host?.teleport(e.teleport);
}

export class MissionRunner {
  private mission?: Mission;
  private index = 0;
  /** Bumped on every step change, so a late callback from a step that was skipped or restarted is ignored. */
  private token = 0;
  private waiting = 0;
  /** True while a step that needs the player to do nothing but watch (dialogue, card, ...) is running. */
  busy = false;
  /** The running timed leg, if any. */
  private runOn = false;
  /** A failed run is being reset by the host: the leg must not complete meanwhile. */
  private failing = false;
  /** A `see` dialogue is playing: the clock is stopped and the leg cannot finish. */
  private seeing = false;
  private timer?: { left: number; total: number };

  constructor(
    readonly state: StoryState,
    private host: StoryHost,
    private missions: readonly Mission[],
  ) {}

  get current(): Mission | undefined {
    return this.mission;
  }
  get stepIndex() {
    return this.index;
  }

  /** Seconds left and total of the current timed run. */
  get run() {
    return this.timer;
  }

  find(id: string) {
    return this.missions.find((m) => m.id === id);
  }

  /** Starts a mission from its first step (also used to jump around while testing). */
  start(id: string, step = 0) {
    const m = this.find(id);
    if (!m) throw new Error(`unknown mission ${id}`);
    this.mission = m;
    this.enter(step);
  }

  /** Picks up where the saved game stopped: at the start of the step it was on. */
  resume() {
    const { mission, step } = this.state.data;
    const m = mission ? this.find(mission) : undefined;
    if (m) this.start(m.id, m.checkpoints ? Math.max(0, ...m.checkpoints.filter((c) => c <= step)) : step);
  }

  stop() {
    this.endRun();
    this.mission = undefined;
    this.token++;
    this.busy = false;
    this.failing = false;
    this.host.goal(null);
  }

  update(dtMs: number) {
    const step = this.mission?.steps[this.index];
    if (!step || this.failing || this.seeing) return;
    if (step.t === 'goTo') {
      const see = step.see;
      if (see && !this.state.hasFlag(`seen.${see.id}`) && this.host.inView(see.id)) {
        const token = this.token;
        this.state.setFlag(`seen.${see.id}`);
        this.seeing = true;
        this.busy = true;
        this.host.say(see.key, () => {
          if (token !== this.token) return;
          this.seeing = false;
          this.busy = false;
        });
        return;
      }
      const at = this.host.placePos(step.place);
      const me = this.host.playerPos();
      if (at && Math.hypot(me.x - at.x, me.y - at.y) <= (step.radius ?? DEFAULT_RADIUS)) this.advance();
      else if (this.timer) {
        this.timer.left -= dtMs / 1000;
        if (this.timer.left <= 0) this.fail('time');
      }
    } else if (step.t === 'wait') {
      this.waiting -= dtMs / 1000;
      if (this.waiting <= 0) this.advance();
    }
  }

  /** The timed run is lost: the host puts the player back at the start of the leg and the step begins again. */
  fail(reason: 'time' | 'wrecked') {
    const step = this.mission?.steps[this.index];
    if (!this.timer || step?.t !== 'goTo') return;
    const token = this.token;
    this.timer = undefined;
    this.failing = true;
    this.busy = true;
    this.host.runFailed(reason, () => {
      if (token === this.token) this.enter(this.index);
    });
  }

  private endRun() {
    if (!this.timer && !this.runOn) return;
    this.timer = undefined;
    this.runOn = false;
    this.host.runEnd();
  }

  private advance() {
    this.enter(this.index + 1);
  }

  private enter(i: number) {
    const m = this.mission;
    if (!m) return;
    this.token++;
    this.busy = false;
    this.failing = false;
    this.seeing = false;
    this.endRun();
    this.host.goal(null);
    // Skip steps whose guard doesn't hold.
    while (i < m.steps.length) {
      const s = m.steps[i];
      if ((s.if && !this.state.hasFlag(s.if)) || (s.unless && this.state.hasFlag(s.unless))) i++;
      else break;
    }
    this.index = i;
    if (i >= m.steps.length) {
      this.finish(m);
      return;
    }
    this.state.setProgress(m.id, i);
    const step = m.steps[i];
    const token = this.token;
    const done = () => {
      if (token === this.token) this.advance();
    };
    this.busy = step.t !== 'goTo' && !(step.t === 'wait' && step.free);
    switch (step.t) {
      case 'goTo':
        this.host.goal({ key: step.goal, place: step.place });
        if (step.seconds) {
          this.timer = { left: step.seconds, total: step.seconds };
          this.runOn = true;
          this.host.runBegin(step.seconds);
        }
        break;
      case 'wait':
        this.waiting = step.seconds;
        break;
      case 'say':
        this.host.say(step.key, done);
        break;
      case 'choose':
        this.host.choose(step.key, (picked) => {
          if (token !== this.token) return;
          const eff = step.effects[picked];
          if (eff) applyEffect(this.state, eff, this.host);
          this.advance();
        });
        break;
      case 'card':
        this.host.card(step.key, done);
        break;
      case 'paper':
        this.state.seePaper(step.key);
        this.host.paper(step.key, done);
        break;
      case 'orders':
        this.host.orders(step.key, done, { checked: step.checked, delivered: step.delivered });
        break;
      case 'fade':
        this.host.fade(step.dir, step.ms ?? 400, done);
        break;
      case 'bars':
        this.host.bars(step.on, done);
        break;
      case 'look':
        this.host.look(step.place, step.hold, done);
        break;
      case 'focus':
        this.host.focus(step, step.ms ?? 900, done);
        break;
      case 'track':
        this.host.track(step.id, step.lerp ?? 0.06);
        this.advance();
        break;
      case 'follow':
        this.host.follow(done);
        break;
      case 'zoom':
        this.host.zoom(step.to, step.ms ?? 0, done);
        break;
      case 'crowd':
        this.host.crowd(step.level);
        this.advance();
        break;
      case 'walk':
        this.host.walk(step.id, step.to, step.ms, !!step.run, step.wait === false ? () => {} : done);
        if (step.wait === false) this.advance();
        break;
      case 'extra':
        this.host.extra(step);
        this.advance();
        break;
      case 'bark':
        this.host.bark(step.id, step.times ?? 1);
        this.advance();
        break;
      case 'prop':
        this.host.prop(step);
        this.advance();
        break;
      case 'dress':
        this.host.dress(step.id, step.on);
        this.advance();
        break;
      case 'npc':
        this.host.npc(step, done);
        break;
      case 'call':
        this.host.call(step.who, step.key, done);
        break;
      case 'sound':
        this.host.sound(step.name);
        this.advance();
        break;
      case 'flashVan':
        this.host.flashVan(done);
        break;
      case 'effect':
        applyEffect(this.state, step.effect, this.host);
        this.advance();
        break;
    }
  }

  private finish(m: Mission) {
    this.mission = undefined;
    this.state.markDone(m.id);
    this.state.setProgress(null, 0);
    if (m.next) this.start(m.next);
  }
}

export { TIMES };
