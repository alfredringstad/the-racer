/** Tests for the story engine's pure parts (state, mission runner, content checks). Run with `npm run test-story`. */
import { StoryState, newStoryData, type KeyValueStore } from '../src/story/state';
import { MissionRunner, type Mission, type StoryHost } from '../src/story/missions';
import { MISSIONS } from '../src/story/chapters';
import { PLACES } from '../src/story/places';
import { ORDERS, CARDS, CHOICES, DIALOGUE, GOALS, PAPERS } from '../src/story/text';
import { FONT } from '../src/game/font';
import { Router } from '../src/story/Router';

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${detail}`}`);
}

class MemStore implements KeyValueStore {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

// --- state: save / load / bad data
{
  const s = new StoryState();
  s.setFlag('a'); s.addMoney(40); s.addTrust('drivers', 7); s.addMemory('m1'); s.setDay(5, 'night'); s.setPath('no'); s.setProgress('x', 3);
  const store = new MemStore();
  s.save(store);
  const back = StoryState.load(store)!;
  check('state round-trips', JSON.stringify(back.data) === JSON.stringify(s.data));
  check('flags are unique', (s.setFlag('a'), s.data.flags.filter((f) => f === 'a').length === 1));
  check('a new game starts with the broken lamp', new StoryState().hasFlag('lamp.broken'));
  check('money never negative', (s.addMoney(-9999), s.data.money === 0));
  check('trust clamps to 0..100', (s.addTrust('friend', 500), s.data.trust.friend === 100));
  check('day wraps', (s.setDay(9), s.data.day === 2));
  check('garbage is rejected', StoryState.parse('{nope') === undefined && StoryState.parse(null) === undefined);
  check('other version is rejected', StoryState.parse(JSON.stringify({ ...newStoryData(), version: 99 })) === undefined);
  const partial = StoryState.parse(JSON.stringify({ version: 1, flags: ['x', 5], day: 'tuesday', trust: { drivers: 'a' } }))!;
  check('bad fields fall back to defaults', partial.data.flags.length === 1 && partial.data.day === 4 && partial.data.trust.drivers === 0);
  check('hasSave / erase', StoryState.hasSave(store) && (StoryState.erase(store), !StoryState.hasSave(store)));
  const log: string[] = [];
  const t = new StoryState();
  t.onChange((w) => log.push(w));
  t.setFlag('f'); t.setFlag('f'); t.clearFlag('f');
  check('onChange fires once per real change', log.join() === 'flag:f,unflag:f', log.join());
}

// --- runner, with a scripted fake host
const viewing = { on: false };
function fakeHost() {
  const pos = { x: 0, y: 0 };
  const calls: string[] = [];
  const pending: { kind: string; done: (n?: number) => void }[] = [];
  const host: StoryHost = {
    playerPos: () => pos,
    placePos: (id) => (id === 'a' ? { x: 100, y: 0 } : id === 'b' ? { x: 0, y: 100 } : undefined),
    say: (k, d) => (calls.push(`say:${k}`), pending.push({ kind: 'say', done: d })),
    choose: (k, d) => (calls.push(`choose:${k}`), pending.push({ kind: 'choose', done: d as (n?: number) => void })),
    card: (k, d) => (calls.push(`card:${k}`), pending.push({ kind: 'card', done: d })),
    paper: (k, d) => (calls.push(`paper:${k}`), pending.push({ kind: 'paper', done: d })),
    orders: (k, d) => (calls.push(`orders:${k}`), pending.push({ kind: 'orders', done: d })),
    fade: (dir, _ms, d) => (calls.push(`fade:${dir}`), d()),
    bars: (on, d) => (calls.push(`bars:${on}`), d()),
    look: (p, _h, d) => (calls.push(`look:${p}`), d()),
    goal: (g) => calls.push(g ? `goal:${g.key}` : 'goal:none'),
    teleport: (p) => calls.push(`tp:${p}`),
    runBegin: (s) => calls.push(`runBegin:${s}`),
    runEnd: () => calls.push('runEnd'),
    runFailed: (r, d) => (calls.push(`runFailed:${r}`), pending.push({ kind: 'run', done: d })),
    timeChanged: (t) => calls.push(`time:${t}`),
    focus: (t, _ms, d) => (calls.push(`focus:${t.place ?? t.npc}`), d()),
    follow: (d) => (calls.push('follow'), d()),
    track: (id) => calls.push(`track:${id}`),
    zoom: (to, _ms, d) => (calls.push(`zoom:${to}`), d()),
    crowd: (level) => calls.push(`crowd:${level}`),
    walk: (id, to, _ms, _run, d) => (calls.push(`walk:${id}:${to}`), d()),
    extra: (op) => calls.push(`extra:${op.id}`),
    bark: (id) => calls.push(`bark:${id}`),
    prop: (op) => calls.push(`prop:${op.id}`),
    dress: (id, on) => calls.push(`dress:${id}:${on}`),
    inView: () => viewing.on,
    npc: (op, d) => (calls.push(`npc:${op.id}:${op.remove ? 'remove' : (op.pose ?? 'spawn')}`), d()),
    call: (who, k, d) => (calls.push(`call:${who}:${k}`), pending.push({ kind: 'call', done: d })),
    sound: (n) => calls.push(`sound:${n}`),
    flashVan: (d) => (calls.push('flashVan'), d()),
  };
  return { host, pos, calls, pending };
}

{
  const { host, pos, calls, pending } = fakeHost();
  const state = new StoryState();
  const missions: Mission[] = [
    {
      id: 'm1', chapter: 1, next: 'm2',
      steps: [
        { t: 'goTo', place: 'a', goal: 'g1', radius: 20 },
        { t: 'say', key: 's1' },
        { t: 'effect', effect: { flags: ['seen'], money: 10, time: 'evening' } },
        { t: 'say', key: 'only-if-seen', if: 'seen' },
        { t: 'say', key: 'never', unless: 'seen' },
        { t: 'choose', key: 'c1', effects: [{ flags: ['no'] }, { flags: ['yes'], teleport: 'b' }] },
      ],
    },
    { id: 'm2', chapter: 1, steps: [{ t: 'wait', seconds: 1 }, { t: 'effect', effect: { flags: ['m2done'] } }] },
  ];
  const r = new MissionRunner(state, host, missions);
  r.start('m1');
  check('goTo sets the goal', calls.includes('goal:g1') && state.data.mission === 'm1' && state.data.step === 0);
  pos.x = 70; r.update(16);
  check('far from the place: still on goTo', r.stepIndex === 0);
  pos.x = 85; r.update(16);
  check('arriving advances', r.stepIndex === 1 && calls.includes('say:s1') && r.busy);
  pending.shift()!.done();
  check('guards: if passes, unless is skipped', calls.includes('say:only-if-seen') && !calls.includes('say:never') && state.hasFlag('seen') && state.data.money === 10 && state.data.time === 'evening' && calls.includes('time:evening'));
  const stale = pending[0];
  pending.shift()!.done();
  check('choice prompt shown', calls.includes('choose:c1'));
  stale.done();
  check('late callback from an earlier step is ignored', r.stepIndex === 5);
  pending.shift()!.done(1);
  check('choice applies its effect (teleport + flag)', state.hasFlag('yes') && !state.hasFlag('no') && calls.includes('tp:b'));
  check('mission done, next mission started', state.data.done.includes('m1') && r.current?.id === 'm2');
  r.update(600); check('wait holds', !state.hasFlag('m2done'));
  r.update(600); check('wait ends', state.hasFlag('m2done') && state.data.mission === null && state.data.done.includes('m2'));
}

{
  // A timed goTo: the clock runs, arriving ends the run, running out of time or wrecking the van restarts the leg.
  const { host, pos, calls, pending } = fakeHost();
  const state = new StoryState();
  const r = new MissionRunner(state, host, [{ id: 'run', chapter: 1, steps: [{ t: 'goTo', place: 'a', goal: 'g1', radius: 20, seconds: 30 }, { t: 'effect', effect: { flags: ['arrived'] } }] }]);
  pos.x = 500;
  r.start('run');
  check('timed goTo starts a run', calls.includes('runBegin:30') && r.run?.left === 30 && !r.busy);
  r.update(10000);
  check('the clock counts down', Math.round(r.run!.left) === 20);
  r.update(21000);
  check('out of time: the host is told and the player is locked', calls.includes('runFailed:time') && r.busy && !r.run);
  pos.x = 80; r.update(16);
  check('arriving while the failure is shown does not finish the leg', !state.hasFlag('arrived'));
  pos.x = 500;
  pending.shift()!.done();
  check('after the retry the leg starts again with a full clock', r.run?.left === 30 && !r.busy && calls.filter((c) => c === 'runBegin:30').length === 2);
  r.fail('wrecked');
  check('wrecking the van fails the run too', calls.includes('runFailed:wrecked'));
  pending.shift()!.done();
  pos.x = 80; r.update(16);
  check('arriving ends the run', state.hasFlag('arrived') && !r.run && calls.at(-1) !== 'runBegin:30' && calls.includes('runEnd'));
}

{
  // A `see` trigger: the first time the scenery is in view the clock stops for a dialogue, once.
  const { host, pos, calls, pending } = fakeHost();
  const state = new StoryState();
  const r = new MissionRunner(state, host, [{ id: 'see', chapter: 1, steps: [{ t: 'goTo', place: 'a', goal: 'g1', radius: 20, seconds: 30, see: { id: 'cordon', key: 'k' } }] }]);
  pos.x = 500;
  r.start('see');
  r.update(1000);
  check('nothing in view: the clock runs', Math.round(r.run!.left) === 29 && !calls.includes('say:k'));
  viewing.on = true;
  r.update(1000);
  check('in view: dialogue starts, player locked', calls.includes('say:k') && r.busy);
  pos.x = 80;
  r.update(5000);
  check('the clock is stopped and the leg cannot finish meanwhile', Math.round(r.run!.left) === 29 && r.stepIndex === 0);
  pending.shift()!.done();
  check('after the dialogue the player is free again', !r.busy);
  pos.x = 500;
  r.update(1000);
  check('the clock runs again', Math.round(r.run!.left) === 28);
  r.start('see');
  r.update(100);
  check('seen only once per game', calls.filter((c) => c === 'say:k').length === 1);
  viewing.on = false;
}

{
  // GPS: main street east-west with side streets north (left when driving east) at x=100 and x=50, south (right) at x=200.
  const road = (name: string, pts: [number, number][], oneway = 0) => ({ name, pts: pts.map(([x, y]) => ({ x, y })), oneway, roundabout: false });
  const roads = [
    road('Storgatan', [[0, 0], [50, 0], [100, 0], [200, 0], [300, 0]]),
    road('Nordvägen', [[50, 0], [50, -100]]),
    road('Kyrkgatan', [[100, 0], [100, -100]]),
    road('Sydgatan', [[200, 0], [200, 100]]),
  ];
  const router = new Router(roads, 1);
  const east = 0;
  const p0 = { x: 0, y: 0 };
  const g1 = router.guide(p0, east, { x: 200, y: 100 })!;
  check('first street on the right: nästa gata', g1.turn === 'right' && g1.text.startsWith('Ta nästa gata till höger') && Math.round(g1.metres) === 200, JSON.stringify(g1));
  const g2 = router.guide(p0, east, { x: 50, y: -100 })!;
  check('first street on the left', g2.turn === 'left' && g2.text.startsWith('Ta nästa gata till vänster') && Math.round(g2.metres) === 50, JSON.stringify(g2));
  const g3 = router.guide(p0, east, { x: 100, y: -100 })!;
  check('second street on the left', g3.turn === 'left' && g3.text.startsWith('Ta andra gatan till vänster'), JSON.stringify(g3));
  const g4 = router.guide({ x: 120, y: 0 }, east, { x: 100, y: -100 })!;
  check('facing away from the goal: turn round', g4.turn === 'uturn', JSON.stringify(g4));
  const g5 = router.guide(p0, east, { x: 300, y: 0 })!;
  check('goal straight ahead: keep going', g5.turn === 'straight' && Math.round(g5.metres) === 300, JSON.stringify(g5));
  const g6 = router.guide({ x: 290, y: 0 }, east, { x: 300, y: 0 })!;
  check('at the goal: arrived', g6.turn === 'arrive', JSON.stringify(g6));
  // A roundabout (one-way ring R0 > R1 > R2 > R3 > R0) with the entry at R0, an exit street at R1 and the goal street at R2.
  const ring = (pts: [number, number][]) => ({ name: 'Rondellen', pts: pts.map(([x, y]) => ({ x, y })), oneway: 1, roundabout: true });
  const rb = new Router([
    road('Infarten', [[-100, 0], [0, 0]]),
    ring([[0, 0], [30, -30], [60, 0], [30, 30], [0, 0]]),
    road('Avfart1', [[30, -30], [30, -130]]),
    road('Avfart2', [[60, 0], [160, 0]]),
  ], 1);
  const g8 = rb.guide({ x: -100, y: 0 }, east, { x: 160, y: 0 })!;
  check('roundabout: second exit', g8.turn === 'roundabout' && g8.text.startsWith('I rondellen, ta andra avfarten'), JSON.stringify(g8));
  const oneway = new Router([road('Envägen', [[0, 0], [100, 0]], 1), road('Tvärgatan', [[100, 0], [100, 100]])], 1);
  const g7 = oneway.guide({ x: 10, y: 0 }, east, { x: 100, y: 100 })!;
  check('one-way streets are followed forwards', g7.turn === 'right', JSON.stringify(g7));
}

{
  // The cutscene steps: locked while they run, in order, and a call waits for the player to answer.
  const { host, calls, pending } = fakeHost();
  const state = new StoryState();
  const missions: Mission[] = [{ id: 'cs', chapter: 1, steps: [
    { t: 'npc', id: 'MICKE', place: 'a', pose: 'prone' }, { t: 'focus', place: 'a', ms: 0 }, { t: 'sound', name: 'buzz' },
    { t: 'wait', seconds: 1 }, { t: 'call', who: 'STEFAN', key: 'k' }, { t: 'wait', seconds: 1, free: true }, { t: 'follow' },
  ] }];
  const r = new MissionRunner(state, host, missions);
  r.start('cs');
  check('cutscene steps run in order up to the wait', calls.filter((c) => c !== 'goal:none').join() === 'npc:MICKE:prone,focus:a,sound:buzz', calls.join());
  check('wait locks the player by default', r.busy);
  r.update(1100);
  check('a call waits to be answered', r.busy && calls.includes('call:STEFAN:k') && pending.length === 1);
  pending.shift()!.done();
  check('a free wait leaves the controls to the player', !r.busy && r.stepIndex === 5);
  r.update(1100);
  check('then the camera follows again', calls.includes('follow') && state.data.done.includes('cs'));
}

{
  // Resume from a save, mid-mission.
  const { host, calls } = fakeHost();
  const state = new StoryState();
  const missions: Mission[] = [{ id: 'r', chapter: 1, steps: [{ t: 'say', key: 'one' }, { t: 'say', key: 'two' }] }];
  state.setProgress('r', 1);
  const r = new MissionRunner(state, host, missions);
  r.resume();
  check('resume re-enters the saved step', r.stepIndex === 1 && calls.join() === 'goal:none,say:two', calls.join());
  const cp: Mission[] = [{ id: 'cp', chapter: 1, checkpoints: [0, 3], steps: [0, 1, 2, 3, 4].map((i) => ({ t: 'say' as const, key: `s${i}` })) }];
  for (const [saved, expect] of [[0, 0], [2, 0], [3, 3], [4, 3]]) {
    const st = new StoryState();
    st.setProgress('cp', saved);
    const rr = new MissionRunner(st, fakeHost().host, cp);
    rr.resume();
    check(`checkpoints: saved step ${saved} resumes at ${expect}`, rr.stepIndex === expect, String(rr.stepIndex));
  }
  state.setProgress('gone', 0);
  new MissionRunner(state, host, missions).resume();
  check('resume ignores a mission that no longer exists', true);
}

// --- content: every key a mission uses exists, every place resolves, text fits the font
{
  const placeIds = new Set(PLACES.map((p) => p.id));
  check('place ids are unique', placeIds.size === PLACES.length);
  const ids = new Set<string>();
  let bad = '';
  for (const m of MISSIONS) {
    if (ids.has(m.id)) bad += ` duplicate mission ${m.id};`;
    ids.add(m.id);
    if (m.start && !placeIds.has(m.start.place)) bad += ` ${m.id}.start place;`;
    if (m.next && !MISSIONS.some((x) => x.id === m.next)) bad += ` ${m.id}.next ${m.next} missing;`;
    for (const [i, s] of m.steps.entries()) {
      const where = `${m.id}[${i}]`;
      if (s.t === 'goTo' && !placeIds.has(s.place)) bad += ` ${where} place ${s.place};`;
      if (s.t === 'goTo' && !(s.goal in GOALS)) bad += ` ${where} goal ${s.goal};`;
      if (s.t === 'look' && !placeIds.has(s.place)) bad += ` ${where} look place;`;
      if (s.t === 'say' && !(s.key in DIALOGUE)) bad += ` ${where} dialogue ${s.key};`;
      if (s.t === 'call' && !(s.key in DIALOGUE)) bad += ` ${where} call ${s.key};`;
      if (s.t === 'walk' && !placeIds.has(s.to)) bad += ` ${where} walk to;`;
      if ((s.t === 'extra' || s.t === 'prop') && s.place && !placeIds.has(s.place)) bad += ` ${where} ${s.t} place;`;
      if (s.t === 'focus' && s.place && !placeIds.has(s.place)) bad += ` ${where} focus place;`;
      if (s.t === 'npc' && s.place && !placeIds.has(s.place)) bad += ` ${where} npc place;`;
      if (s.t === 'focus' && !s.place && !s.npc) bad += ` ${where} focus needs a place or npc;`;
      if (s.t === 'card' && !(s.key in CARDS)) bad += ` ${where} card ${s.key};`;
      if (s.t === 'orders' && !(s.key in ORDERS)) bad += ` ${where} orders ${s.key};`;
      if (s.t === 'paper' && !(s.key in PAPERS)) bad += ` ${where} paper ${s.key};`;
      if (s.t === 'choose' && (!(s.key in CHOICES) || CHOICES[s.key].options.length !== s.effects.length)) bad += ` ${where} choice ${s.key};`;
      if (s.t === 'effect' && s.effect.teleport && !placeIds.has(s.effect.teleport)) bad += ` ${where} teleport;`;
    }
  }
  check('missions reference existing places and text', bad === '', bad);

  // The zoom step scales screen-fixed objects with the camera; only the dialogue box is counter-scaled.
  let zoomed = '';
  for (const m of MISSIONS) {
    let zoom = 1;
    let bars = false;
    for (const [i, s] of m.steps.entries()) {
      if (s.t === 'zoom') zoom = s.to;
      if (s.t === 'focus' && s.zoom !== undefined) zoom = s.zoom;
      if (s.t === 'bars') bars = s.on;
      if (zoom !== 1 && (bars || s.t === 'card' || s.t === 'paper' || s.t === 'call')) zoomed += ` ${m.id}[${i}] ${s.t} at zoom ${zoom};`;
    }
  }
  check('letterbox, cards, papers and calls only at zoom 1', zoomed === '', `${zoomed} (zoom back to 1 first)`);

  // Characters the pixel font can't draw show as blanks; flag them (accents on Å/Ä/Ö/É are handled by fontSafe).
  const texts: string[] = [
    ...Object.values(DIALOGUE).flat().map((l) => l.text),
    ...Object.values(GOALS), ...Object.values(CARDS), ...Object.values(ORDERS).flatMap((o) => [o.title, o.driverLabel, o.driver, ...o.rows]),
    ...Object.values(CHOICES).flatMap((c) => [c.prompt, ...c.options.map((o) => o.text)]),
    ...Object.values(PAPERS).flatMap((p) => [p.date, p.weather ?? '', ...p.headlines.flatMap((h) => [h.title, h.body, h.caption ?? '']), ...[...(p.left ?? []), ...(p.right ?? []), ...(p.bottom ?? [])].flatMap((n) => [n.title, n.body])]),
  ];
  const missing = new Set<string>();
  for (const t of texts) for (const c of t.toUpperCase().normalize('NFC')) if (c !== '\n' && !FONT.chars.includes(c)) missing.add(c);
  check('the nickname Profeten is not in the text yet', !texts.some((t) => /profet/i.test(t)), 'it is introduced when he is revealed as the antagonist');
  check('text uses only characters the font has', missing.size === 0, [...missing].join(' '));
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
