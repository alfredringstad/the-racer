# Implementation plan: Norrköpingsspelet storyline

Source: the "Norrköpingsspelet: storyline och karaktärer" doc. Two parts, six chapters, one choice (ch. 5), two endings, sandbox.

## Principle

Build a small **story engine** first, then author chapters as **data** on top of it. Every phase ends with something playable and its own commit. Build one chapter completely (the vertical slice, ch. 1) before starting anything else. It is the cheapest way to find out what the engine is missing.

Reuse what exists: the driving model, vehicles, traffic, crowd, trams, night lighting, HUD street sign, `shops.ts` (named places from OSM nodes), the Flags/editor tooling. What does not exist yet is anything that knows *what the player is supposed to be doing*.

## What exists vs. what the story needs

| Story needs | Today |
|---|---|
| Drive a delivery van, a hatchback, a bike | Hatchback, electric car, bicycle (`vehicles.ts`). No van skin, no kick-scooter, no bus, no tram, no drone |
| City, shops, parked cars, pedestrians, cyclists, car traffic, ambient trams | Done |
| Day/night | Toggle only; no clock |
| Missions, objectives, waypoints | None |
| Dialogue, cutscenes, text cards | None (only RetroFont HUD text) |
| Persistent story state, save | None (registry only) |
| Newspaper, phone | None |
| Police, wanted state | None (car traffic has hit/honk logic to build on) |
| AI racers | None (traffic cars follow `streets`, could be reused) |
| Story-driven city changes (landing pads, glass, silent trams) | Map is static; generator-only |
| Drone-hum audio mix | `GameAudio` exists (switched off) |

## Phase 0: Decisions (answered 2026-10-14)

1. **Names** (decided): protagonist **Micke**, kollegan **Stefan**, barndomsvännen **Viktor**, journalisten **Anna**, Profeten **Eric**. Eric is the in-game name; the doc's "Profeten" stays as the public nickname the paper gives him. All text lives in one dialogue file (`src/story/text.ts`) and the ids in code are `MICKE`, `STEFAN`, `VIKTOR`, `ANNA`, `ERIC`.
2. **Real names** (Leons, Halvars, Café Broadway, the paper, the club): **fictional in-game**, mapped internally to the OSM nodes, like `shops.ts`.
3. **Herrebrogatan 29**: **fictional house number.**
4. **Phone only.** The komradio is dropped as a system: the phone carries the ch. 1 call and the later clues, and the colleague reaches him by phone after the firing. Consequences: remove the radio from ch. 4, the "headset that never goes quiet" on the ja-path becomes a phone/earpiece, and the "Komradion" row in the systems table is replaced by the phone.
5. **Cut order**: the drivable tram goes first (sandbox becomes free drive, day/night toggle and race replays; the ja-path tram scenes stay scripted). Then drone vehicle, ja-path detail, passenger mode, elspark.
6. Alcohol: **no craving mechanic** (the doc's hard rule). Not asked; shout if you want it changed.

## Phase 1: Story engine (foundation, no content)

New folder `src/story/`.

- **`StoryState`**: current chapter/day/time-of-day, flags (`Set<string>`), `money`, `trust` per group (supporters, drivers, journalist, friend), `memories: Set<MemoryId>`, `path: 'yes'|'no'|null`, vehicle paint/lamp state, `cityStage` (0–4, drives world changes). Serialised to `localStorage` with a version number. Exposed on `registry` and `window.game` in dev.
- **Places registry** (`places.ts`, same idea as `SHOPS`): id → OSM node/lat-lon → pixel position via `mapGeo`. Rådhuset, Kaktusplanteringen, Herrebrogatan, Haga flat, Parken, Halvars, Leons, Broadway, Kärrhagen house, tryckeriet... Missing OSM nodes get hand-set lat/lon with a comment. A dev overlay draws all places so we can verify them.
- **Mission runner**: a mission is a list of steps (`goTo`, `deliver`, `wait`, `dialogue`, `race`, `timer`, `custom`) with `onStart/onComplete` effects that set flags, memories, money. Chapters are arrays of missions in `src/story/chapters/ch1.ts`... Steps are pure data plus a small interpreter, so the engine stays testable without Phaser.
- **Objective HUD**: one-line goal, a **direction arrow** at the screen edge towards the active place, a map marker/ring at the destination (world-space, depth above ground), distance read-out. Fits the 384×288 canvas; use existing palette and RetroFont.
- **Dialogue box**: bottom panel, typewriter text in the 3×5/RetroFont, name tag, optional choice (2 options, for ch. 5). Input pauses the vehicle but not the world. Text lives in `src/story/text.ts` (Swedish), keyed.
- **Cutscene helpers**: letterbox bars, fade to black, text card ("Lägenheten i Haga"), scripted camera pan/hold, input lock. Interiors are *not* modelled; they are fade + text card + one pixel-art still (static image, can be drawn later; coloured rectangle placeholder first).
- **Triggers**: circular/area triggers on places (enter, stop-for-N-seconds, press E near an NPC). NPC "story characters" are the existing `People` sprites with fixed position and a prompt; no custom animation needed yet.
- **Clock**: in-game time of day tied to day/night (a day = N real minutes, or advanced only by missions; **recommendation: advance by missions**, fewer systems, matches the day-by-day structure). Weekday label in HUD.
- **Newspaper**: full-screen overlay showing the day's headline(s) from state; read at day start and via a key.
- Save/continue entry on `TitleScene`; New Game resets state.

Exit criteria: a 3-step dummy mission (drive to point, dialogue, flag set) works, survives reload.

## Phase 2: Vertical slice, Chapter 1 "Vardagen" (Friday)

1. Start scene: player placed face-down in Kaktusplanteringen (Karl Johans park), "Aj." text, ear-buzz (reuse `GameAudio` oscillator, low-pass tone fading out; needs `AUDIO_ENABLED` turned back on or this one voice exempted).
2. Newspaper pickup (two headlines), phone ring + kollegan call (dialogue, no portraits).
3. Delivery van: a recoloured/larger `CAR_MODELS` entry as a *player vehicle* (yellow firm van, broken rear lamp = visible on sprite and tail-light, matters for the plot). Add to `vehicles.ts`.
4. Five deliveries to the five anchor places (Rådhuset, Drottninggatan, Strykjärnet, Stadsbiblioteket, Tidningsredaktionen). Each has a short **place beat** (an ambient look-at or tiny cutscene: people looking up at the empty tower, tram screech, etc.). They have to be tagged so later chapters can reuse them.
5. Herrebrogatan door scene (door closes, no recognition). Broadway scene with kollegan (keys, "vart ska du?"). Haga flat text card with bottle/post clues and his false conclusion.
6. End-of-chapter card; state saved at "Saturday morning".

Exit criteria: ch. 1 can be played start to finish in ~10–15 min, saves, and reloads. This is the milestone to show and judge tone before building more.

## Phase 3: Chapter 2 "Staden" (Sat–Sun) and the race mode

- **Delivery of bottles / returpunkt**: pick up → drop-off → money. First use of `money`. Needs a place + a "carry" state on the vehicle.
- **Matchday at Parken**: a small non-driving scene or a walk-through section (bike or on foot is not supported; **recommendation: a scripted drive-to, fade, text/dialogue crowd scene with chant text and a pixel-art still**). Memory #1 (ramsorna).
- **The note under the wiper** → Halvars.
- **Racing mode** (reused for ch. 3 Wed, and as income in part 2): checkpoint race along a route with AI opponents. AI drivers reuse `CarTraffic`'s street graph and `Car` physics with a racing line (follow a precomputed route at a target speed with corner slowdowns; rubber banding). Checkpoint gates drawn as world markers, start grid, countdown, result screen, winnings/stake. Build this as its own unit with a data-defined `RaceDef` (route of place ids / points, laps, opponents, difficulty).
- **Rear light replacement**: a shop stop; sets `lampFixed`, changes van sprite/tail-light, changes what the witness says.
- **Leons** (gives the sausage beat; Profeten drone show sets the first `cityStage` tick; ear buzz returns). **Drone show** is a scripted cutscene: drone sprites cross the screen, buzz audio.
- Letter and police headline (Sunday) via the newspaper.

## Phase 4: Chapter 3 "Farföräldrarnas hem" (Mon–Thu) — game mode variety

Each day = mode + area + evening headline. Build each mode small and generically; each one is reused later (see doc's "Spellägen").

| Day | Mode to build | Work |
|---|---|---|
| Mon, Ingelsta | **Effektivitet** (multi-pickup routing, score by total distance/time) | Multiple pickup/drop pairs active at once, order chosen by the player, par-time score. Also feeds police check cutscene |
| Tue, Strömmen/Åbackarna | **Elspark** + a race against kollegan | New `VehicleSpec` (kick-scooter; probably a variant of the bike spec with different handling) and bridge-only delivery targets. Rematch race uses Phase 3 racing |
| Wed, City | **Passagerare** (bus: pick up, drop at specific stop, mood timer) + rail replacement | Needs a bus vehicle spec and passenger state. Tram line disabled between two stops (see below) |
| Thu, Skarphagen/Kärrhagen | **På tid** (time-limited drive) | Reuses the timer step. Photo scene, newspaper hits, police arrival, flight to Haga, statue pickup, drive to the house |

Supporting systems introduced here:

- **Tram disruption**: `TramNetwork`/`Trams` need to be able to *suppress* tram traffic on named segments/lines (runtime flag), with a replacement bus line. Later the same flag silences all trams (cityStage 3).
- **Police**: first real use is Thursday and then the ch. 4–5 escape. Build a minimal **pursuit**: a police car NPC that targets the player when `wanted` is on and the player is seen in line-of-sight/range; busted if boxed in or reached for N seconds; escape by distance or by hiding at a refuge. Extend `CarTraffic` rather than writing a second traffic system.
- **Roadworks** props along the future landing-pad streets (see world changes) as route obstacles in week 1.
- Memory #2 (childhood/photo/partner). The house in Kärrhagen as a safe place: statue stored there.

## Phase 5: Part 2: Chapters 4 & 5 and world changes

**World changes (cityStage)**. Keep the generator unchanged and deterministic. Implement as **runtime decorators** keyed by `StoryState.cityStage`, like `Furniture`/`ShopSigns` are chunk decorators:

- Landing pads: decals/props on open ground along Promenaderna (positions from the `streets` layer + lindens; a list of lat/lon spots in `places.ts` is simplest).
- Strykjärnet glass: recolour tint of the building's wall tiles at runtime (the tint system already exists: `retintBuildingTile`, `WALL_TINTS`), plus reflective glass tiles if wanted. Needs one new tint bank.
- Drone hub on Rådhuset roof: roof decor at the tower, replaces the statue spot. Gull-Olle returns there in the finale.
- Silent trams: see tram flag; remove tram sounds.

**Part 2 mechanics**

- **Ch. 4**: repaint garage scene (the van's sprite changes: new paint, logo removed, with `ensureCarTextures` recolouring this is cheap), phone calls from the colleague (clue lines and side tasks, delivered as short phone dialogue while driving and at night), journalist info-trade (dialogue + a swap-item puzzle UI: simple two-column picker), side jobs ("småjobb") board that spawns efficiency/passenger jobs for the supporters, drivers and others → `trust` and money. Night racing for income with risk (police chance).
- **Ch. 5, escape**: police chase using Phase 4 pursuit + time-pressure mode, with drivers' help as scripted interventions (a blocker car, a shortcut gate).
- **The offer**: drone cutscene ("staden uppifrån": the map rendered from above, muted audio), dialogue with the choice. Sets `path`.
- **Branching** after the choice. Both paths share the finale entry conditions.

## Phase 6: The two paths

**Nej-path** (cheaper): small jobs, trust deepens, newspaper keeps hunting him, trams cancelled visibly, kollegan delivers the logs; a final push to reach the friend; barndomsvännen scene. **Needs content to keep it as strong as ja-path** (open question in the doc): proposal: a per-group trust "quest" each (supporters: organise a banner run; drivers: a race against a rigged opponent; journalist: smuggle the logs to the paper).

**Ja-path** (more systems):

- Drone vehicle: top-down flight at constant altitude with different handling, ignores streets/solid tiles, delivery targets are rooftop pads. Reuse input/camera; no new physics beyond a "flying" vehicle spec flag in `Car`.
- Visible degeneration in systems: phone earpiece that never goes quiet (the colleague's calls get cut off), **memories stop** (no memory triggers), places change (cityStage ramps), sound mixing to drone hum. All implemented as flags read by existing systems, so the engine cost is small.
- "Lådan": scripted delivery with an open/no-open choice.
- The damage missions (pulling down the contact wires, towing the last tram) require **tram depot vehicle handling**: a prototype of the sandbox tram.
- "Vägen tillbaka": one trust-restoring action per group, each costing money/stability. Reuse nej-path quests as templates.

## Phase 7: Finale, endings, sandbox

- **Kulturnatten**: scripted night event across the city. Staged crowd (spawn many `Crowd` people towards Tyska torget), drivers blocking pursuers (scripted AI cars), a final delivery to the printing house (time/pursuit), newspaper reveal, supporters filling the square, Gull-Olle placed on the roof (decor swap), trams rolling (clear tram suppression), credits.
- **Endings**: two endings composed from state flags (path, whether the friend scene happened). Each ends with a still + text card.
- **Sandbox**: unlock after credits: free drive, day/night toggle (already present), re-run any race, **driveable tram**. Tram driving is a new vehicle class: moves along `TramNetwork` polylines, speed along a track, stop control and passengers (reuse passenger mode). Estimated as the single largest new vehicle, so it is the first thing to simplify if scope is short.

## Cross-cutting work

- **Audio**: turn `AUDIO_ENABLED` back on (restore the "M MUTE" help text, per CLAUDE.md), add stems: tram screech, crowd roar, drone hum with crossfade by `cityStage`, ear buzz, phone ring and call tones (synthesised, as everything else).
- **Dev tooling**: reuse the editor/flags pipeline: a **story debug panel** (jump to chapter/mission, set flags, give money, teleport to a place, toggle cityStage), keyed under dev only. Without it testing ch. 5 means replaying 4 chapters.
- **Content pipeline**: all strings in Swedish in `src/story/text.ts`; all mission data in `src/story/chapters/`; no story logic in `RaceScene` beyond wiring the runner in.
- **Tests**: unit tests (tsx scripts) for the mission interpreter and state serialisation; manual playthrough checklist per chapter in this folder.
- **Map/POI checks**: before each chapter, a script that resolves all place ids and warns if one is off-map or on a building tile (like fetch-map warnings).
- **CLAUDE.md**: document `src/story/` once Phase 1 lands.

## Suggested order and rough sizes

| # | Phase | Size | Playable result |
|---|---|---|---|
| 0 | Decisions | tiny | Answers |
| 1 | Story engine | M | Dummy mission + dialogue + save |
| 2 | Ch. 1 slice | M | First chapter, shows the tone |
| 3 | Ch. 2 + races | L | Racing mode + AI opponents |
| 4 | Ch. 3 + modes + police | XL | Week 1 complete = Part 1 done |
| 5 | Ch. 4–5 + world changes | L | Part 2 up to the choice |
| 6 | Both paths | XL | Two routes |
| 7 | Finale, endings, sandbox | L | Complete game |

Stop after Phase 2 and again after Phase 4 to judge whether the scope still fits; Part 1 on its own is already a small game.

## Biggest risks

1. **Scope of vehicles**: van, scooter, bus, drone, tram. Each is a new feel to tune. Mitigation: first make the van a re-skinned existing car; scooter as a bike variant; bus as a slow, wide car; drone as a flying camera mode.
2. **AI racing quality**: feels bad if opponents are dumb or rubber-band obviously. Build early (Phase 3), tune on one track.
3. **Two-path content cost**: ja-path is mostly systems, nej-path is mostly authored content; keep both on shared mission templates.
4. **Story-time vs. map**: all places must be reachable and recognisable at 384×288. Place-resolution script (above) catches off-map and blocked places.
5. **Testing depth**: late chapters need the debug jumper. Do it in Phase 1.
