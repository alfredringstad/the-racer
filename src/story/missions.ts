/**
 * Missions: a mission is a list of steps, run in order by `MissionRunner`. Steps are plain data; everything the player sees or
 * hears goes through the `StoryHost` interface, so the runner has no Phaser in it and is tested with tsx (scripts/test-story.ts).
 */
import type { Pt } from '../game/polyline';
import { TRUST_GROUPS, TIMES, type StoryState, type TimeOfDay, type TrustGroup } from './state';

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
    | { t: 'goTo'; place: string; goal: string; radius?: number }
    | { t: 'say'; key: string }
    | { t: 'choose'; key: string; effects: Effect[] }
    | { t: 'card'; key: string }
    | { t: 'paper'; key: string }
    | { t: 'wait'; seconds: number }
    | { t: 'fade'; dir: 'out' | 'in'; ms?: number }
    | { t: 'bars'; on: boolean }
    | { t: 'look'; place: string; hold: number }
    | { t: 'effect'; effect: Effect }
  );

export interface Mission {
  id: string;
  chapter: number;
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
  fade(dir: 'out' | 'in', ms: number, done: () => void): void;
  bars(on: boolean, done: () => void): void;
  look(place: string, hold: number, done: () => void): void;
  /** The active objective (or null for none). */
  goal(goal: { key: string; place: string } | null): void;
  teleport(place: string): void;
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
    if (mission && this.find(mission)) this.start(mission, step);
  }

  stop() {
    this.mission = undefined;
    this.token++;
    this.busy = false;
    this.host.goal(null);
  }

  update(dtMs: number) {
    const step = this.mission?.steps[this.index];
    if (!step) return;
    if (step.t === 'goTo') {
      const at = this.host.placePos(step.place);
      const me = this.host.playerPos();
      if (at && Math.hypot(me.x - at.x, me.y - at.y) <= (step.radius ?? DEFAULT_RADIUS)) this.advance();
    } else if (step.t === 'wait') {
      this.waiting -= dtMs / 1000;
      if (this.waiting <= 0) this.advance();
    }
  }

  private advance() {
    this.enter(this.index + 1);
  }

  private enter(i: number) {
    const m = this.mission;
    if (!m) return;
    this.token++;
    this.busy = false;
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
    this.busy = step.t !== 'goTo' && step.t !== 'wait';
    switch (step.t) {
      case 'goTo':
        this.host.goal({ key: step.goal, place: step.place });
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
      case 'fade':
        this.host.fade(step.dir, step.ms ?? 400, done);
        break;
      case 'bars':
        this.host.bars(step.on, done);
        break;
      case 'look':
        this.host.look(step.place, step.hold, done);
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
