/** Story state: everything the storyline needs to remember. Plain data, no Phaser, so it can be tested with tsx. */

export const TRUST_GROUPS = ['supporters', 'drivers', 'journalist', 'friend'] as const;
export type TrustGroup = (typeof TRUST_GROUPS)[number];

export const DAYS = ['MÅNDAG', 'TISDAG', 'ONSDAG', 'TORSDAG', 'FREDAG', 'LÖRDAG', 'SÖNDAG'] as const;
export const TIMES = ['morning', 'day', 'evening', 'night'] as const;
export type TimeOfDay = (typeof TIMES)[number];
export const TIME_LABEL: Record<TimeOfDay, string> = { morning: 'MORGON', day: 'DAG', evening: 'KVÄLL', night: 'NATT' };

export interface StoryData {
  version: number;
  chapter: number;
  /** Index into DAYS. Part 1 runs Friday (4) to the Thursday after. */
  day: number;
  time: TimeOfDay;
  flags: string[];
  money: number;
  trust: Record<TrustGroup, number>;
  memories: string[];
  /** The choice in chapter 5. */
  path: 'yes' | 'no' | null;
  /** How far the city has been "upgraded" (0 = as it is, 4 = drone hub inaugurated). Drives world changes. */
  cityStage: number;
  /** The running mission and the step it is on; a reload resumes at the start of that step. */
  mission: string | null;
  step: number;
  done: string[];
  /** The newspaper issues the player has seen, newest last. */
  papers: string[];
}

export const STORY_VERSION = 1;
export const SAVE_KEY = 'racer-story';

export function newStoryData(): StoryData {
  return {
    version: STORY_VERSION,
    chapter: 1,
    day: 4,
    time: 'morning',
    // The van has a smashed rear lamp from the night before (ch. 2 replaces it).
    flags: ['lamp.broken'],
    money: 0,
    trust: { supporters: 0, drivers: 0, journalist: 0, friend: 0 },
    memories: [],
    path: null,
    cityStage: 0,
    mission: null,
    step: 0,
    done: [],
    papers: [],
  };
}

/** The part of Storage the story uses, so tests can pass a fake. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type StoryListener = (what: string) => void;

export class StoryState {
  data: StoryData;
  private listeners: StoryListener[] = [];

  constructor(data: StoryData = newStoryData()) {
    this.data = data;
  }

  /** Called after every change (flag, money, mission progress...), with a short label. Used for autosave and the debug view. */
  onChange(fn: StoryListener) {
    this.listeners.push(fn);
  }

  private changed(what: string) {
    for (const fn of this.listeners) fn(what);
  }

  hasFlag(flag: string) {
    return this.data.flags.includes(flag);
  }
  setFlag(flag: string) {
    if (this.hasFlag(flag)) return;
    this.data.flags.push(flag);
    this.changed(`flag:${flag}`);
  }
  clearFlag(flag: string) {
    const i = this.data.flags.indexOf(flag);
    if (i < 0) return;
    this.data.flags.splice(i, 1);
    this.changed(`unflag:${flag}`);
  }

  addMoney(n: number) {
    this.data.money = Math.max(0, this.data.money + n);
    this.changed('money');
  }

  addTrust(group: TrustGroup, n: number) {
    this.data.trust[group] = Math.max(0, Math.min(100, this.data.trust[group] + n));
    this.changed(`trust:${group}`);
  }

  hasMemory(id: string) {
    return this.data.memories.includes(id);
  }
  addMemory(id: string) {
    if (this.hasMemory(id)) return;
    this.data.memories.push(id);
    this.changed(`memory:${id}`);
  }

  setTime(time: TimeOfDay) {
    this.data.time = time;
    this.changed('time');
  }
  /** Moves to the given weekday (and optionally a time of day). */
  setDay(day: number, time: TimeOfDay = 'morning') {
    this.data.day = ((day % 7) + 7) % 7;
    this.data.time = time;
    this.changed('day');
  }
  setChapter(n: number) {
    this.data.chapter = n;
    this.changed('chapter');
  }
  setPath(path: 'yes' | 'no') {
    this.data.path = path;
    this.changed('path');
  }
  setCityStage(n: number) {
    this.data.cityStage = n;
    this.changed('cityStage');
  }

  setProgress(mission: string | null, step: number) {
    this.data.mission = mission;
    this.data.step = step;
    this.changed('progress');
  }
  markDone(id: string) {
    if (!this.data.done.includes(id)) this.data.done.push(id);
    this.changed('done');
  }
  seePaper(id: string) {
    if (!this.data.papers.includes(id)) this.data.papers.push(id);
    this.changed('paper');
  }

  get dayName() {
    return DAYS[this.data.day];
  }

  serialize(): string {
    return JSON.stringify(this.data);
  }

  /** Parses a saved game; anything malformed or from another version gives undefined, never a half-valid state. */
  static parse(text: string | null): StoryState | undefined {
    if (!text) return undefined;
    try {
      const d = JSON.parse(text) as Partial<StoryData>;
      if (!d || d.version !== STORY_VERSION) return undefined;
      const base = newStoryData();
      const strs = (a: unknown) => (Array.isArray(a) ? a.filter((s): s is string => typeof s === 'string') : []);
      const num = (n: unknown, fallback: number) => (typeof n === 'number' && Number.isFinite(n) ? n : fallback);
      const trust = { ...base.trust };
      for (const g of TRUST_GROUPS) trust[g] = num(d.trust?.[g], 0);
      return new StoryState({
        version: STORY_VERSION,
        chapter: num(d.chapter, base.chapter),
        day: ((Math.trunc(num(d.day, base.day)) % 7) + 7) % 7,
        time: TIMES.includes(d.time as TimeOfDay) ? (d.time as TimeOfDay) : base.time,
        flags: strs(d.flags),
        money: num(d.money, 0),
        trust,
        memories: strs(d.memories),
        path: d.path === 'yes' || d.path === 'no' ? d.path : null,
        cityStage: num(d.cityStage, 0),
        mission: typeof d.mission === 'string' ? d.mission : null,
        step: Math.max(0, Math.trunc(num(d.step, 0))),
        done: strs(d.done),
        papers: strs(d.papers),
      });
    } catch {
      return undefined;
    }
  }

  save(store: KeyValueStore) {
    store.setItem(SAVE_KEY, this.serialize());
  }
  static load(store: KeyValueStore): StoryState | undefined {
    return StoryState.parse(store.getItem(SAVE_KEY));
  }
  static hasSave(store: KeyValueStore) {
    return StoryState.load(store) !== undefined;
  }
  static erase(store: KeyValueStore) {
    store.removeItem(SAVE_KEY);
  }
}

/** localStorage, or undefined where it is blocked (private windows, previews). */
export function browserStore(): KeyValueStore | undefined {
  try {
    const s = window.localStorage;
    s.getItem(SAVE_KEY);
    return s;
  } catch {
    return undefined;
  }
}
