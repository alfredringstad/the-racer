# Phase 2 spec: Chapter 1 "Vardagen" (Friday)

Goal: ch. 1 playable start to finish (~10–15 min), saved, resumable, and good enough to judge the tone. It exercises the Phase 1 engine for real and shows what the engine is still missing.

Story source: the doc's "1. Vardagen (fredag)". Everything below is what has to exist for that to play.

## 1. Map facts (checked against the OSM cache and the generated map)

The map frame is 10544 × 10368 px (~1.5 km square, 1 px = 0.14 m). All five anchor places are inside it:

| Place | OSM source | Map px | Notes |
|---|---|---|---|
| Kaktusplanteringen | way 93314170 (58.59423, 16.18466) | 5476, 1808 | In Karl Johans park, north end. Start. |
| Rådhuset / Tyska torget | way 285809156, way 88702600 | 5694, 3369 | ~220 m south of the start |
| Drottninggatan | way 47460598 and others (secondary, N–S) | pick a spot along it | Tram street |
| Strykjärnet | way 88798635 (58.58901, 16.18036) | 2682, 5337 | |
| Stadsbiblioteket | way 97595668 (58.58467, 16.19108) | 6068, 9806 | Far south, ~1.1 km from the start |
| Café Broadway | node 1185240402 "Broadway Kvarterskrog" (58.59345, 16.17990) | 3417, 1887 | Close to the start, west |

**Not in the frame:** Herrebrogatan, Skarphagen (Skarphagsleden is ~7500 px west and ~1600 px south of the frame edge), Haga, Kärrhagen. **No OSM entry at all:** Tidningsredaktionen. These need decisions (see section 8).

At the van's speeds the whole chapter route is a couple of minutes of pure driving. The chapter's length comes from scenes and the delivery rhythm, not distance.

## 2. Correction to the master plan

`vehicles.ts` already has **Folkabuss (bus), EPA-traktor and scooter** besides the hatchback, electric car, bike and boat. Passenger mode (ch. 3 Wed) and elspark (ch. 3 Tue) therefore need game modes, not new vehicles. Phase 4 gets cheaper.

## 3. Content to author

### 3.1 Places (`places.ts`)
`kaktusplanteringen` (start), `radhuset`, `drottninggatan`, `strykjarnet`, `stadsbiblioteket`, `tidningsredaktionen`, `broadway`, plus off-map gates (section 5.6) and the Haga flat as an off-map scene. Each place has fictional in-game names where the original is a business (Café Broadway becomes the in-game café name chosen in Phase 0).

### 3.2 Text (`text.ts`), all Swedish
- Start: "Aj." beat, newspaper issue for Friday (two headlines: Gull-Olle försvunnen; the Eric profile), phone call from Stefan.
- Delivery lines: pickup instruction per parcel (short), place beats for the five anchor places (narration lines: people looking up at the empty tower; tram screech on Drottninggatan; brick, the falls and the river at Strykjärnet; the lindens along the Promenader at the library; Anna barely looking up at the paper).
- Herrebrogatan door scene (narration, no dialogue): door shuts, "något i kvarteren känns bekant".
- Broadway scene: Stefan hands over the keys, "du ser förskräcklig ut", Micke's "vart ska du egentligen?", Stefan sighing and giving the address.
- Haga flat: three cards (empty bottles; unopened post with a warning from the firm; someone else's clothes), Micke's false conclusion.
- Chapter cards: "1. VARDAGEN / FREDAG" at the start; end card and "LÖRDAG" on completion.
- Micke hides the memory loss: his lines are short and non-committal ("Ja.", "Mm.", "Jag fixar det"). No line may name him; Stefan says "Micke" on the phone because the name is part of the call.

All text through the Phase 1 test (font characters, key existence).

### 3.3 Clue flags (set in ch. 1, read later)
`clue.buzz` (ear ringing), `clue.number` (the boss gave Stefan the phone number), `clue.keys` (keys on the office floor), `clue.lamp` (broken rear lamp), `conclusion.drunk` (his false belief). No memories in ch. 1 (by design), only these flags.

## 4. Systems to build

### 4.1 Story start and state
- Story mode ignores the random start place: spawns the van at the Kaktusplanteringen (`RaceScene.startPlace`), with the vehicle fixed to the firm van (V is disabled in story mode, R restarts to the last checkpoint rather than a random place).
- Checkpoints: the state saved at mission step boundaries is enough; R reloads from there.
- Time of day: morning → day → evening at Haga, with `timeChanged` toggling night when time is `night` (exists). Add **evening dusk** if cheap (tint) or treat evening as day until a later polish pass.

### 4.2 Firm van (new vehicle)
- `VehicleSpec` `FIRMBIL`: based on `CAR`, heavier (like the `van` NPC model: mass 1.7), slower to accelerate, gentler turn rate, larger hitbox (`van` is 18 × 11 at scale 1; use the npc layout at the player scale 1.5).
- Sprite: yellow van from `CAR_LAYOUTS` (`drawCarModel` in `gen-placeholders`), plus a **broken-lamp variant** texture (dark and cracked rear corner). `lampBroken` is a story-state flag read at spawn; the sprite swaps when it changes (ch. 2 repairs it).
- Night: `Lighting` draws two tail lights; with `lampBroken` it draws one. Needs a small per-vehicle `brokenLeft` input in `NightLighting.update`.
- Asset generation via `gen-placeholders -- --force --only=<new sprite names>`; add to the Boot loader.

### 4.3 On-foot waking scene (no on-foot play exists)
The player cannot walk. The intro is a cutscene, not a mechanic:
1. Black. Fade in on a figure lying face down (a people-sheet frame; check `people-sheet.ts` for the knocked-down frame, add a lying frame if none) in the cactus bed, camera fixed on it, letterbox on.
2. "Aj." text, ear-buzz tone (needs audio: see 4.7).
3. He gets up (swap to standing frame, one-second tween), the newspaper lies on the ground (newspaper modal opens with the Friday issue).
4. The phone rings (4.4). Dialogue. A last cut to the van, bars off, control to the player in the van at the park edge.
- Pieces: `StoryNpc` sprite (below, 4.5), a `prone` pose and a `stand` transition, a camera hold, and a `placeVehicle` step that teleports the van next to him.

### 4.4 Phone
- A phone overlay (small phone icon bouncing at the top right while it rings; one line of text per call "STEFAN RINGER...") that opens into the existing dialogue box with `phone: true` lines (name tag "STEFAN (TEL)": exists).
- Step `call` { key } = ring N seconds, then `say`. The player can answer by Enter; if driving, the van keeps control until answered (so calls during later gameplay can interrupt without locking the car).
- Ring sound: see 4.7.

### 4.5 Story NPCs
- `StoryNpc`: a static, non-walking person sprite placed at a place (from `people-sheet`), with a name and optionally a facing. Used for Stefan at the café entrance, Viktor at the door (seen only through the door scene so Viktor is a still, not a sprite), Anna at the editorial office window, the witness later.
- Per-mission `npcs: [{ id, place, look, pose }]`; spawned when the mission starts, removed when it ends. A `look` is a recolour of the generic person (hair/clothes), defined in a small `story/characters.ts`.
- Solid? No; they stand where cars don't drive (pavement beside the entrance).

### 4.6 Deliveries
- New step types: `pickup` { place, parcel } and `deliver` { place, parcel, goal, stopSeconds }. Delivering completes when the van is inside the radius and slower than a threshold for `stopSeconds` (default 0.6), so the player must stop, not just brush past.
- `carrying: string[]` on `StoryState` (parcel ids), with a HUD chip ("PAKET 2/5") next to the clock. Parcels are plain ids; their contents never matter in ch. 1.
- A **delivery leg template** in `chapters/ch1.ts`: `goTo`-style objective, `deliver`, optional place beat (`bars on → look → narration → bars off`), then the next leg. Five legs, tagged `place:radhuset`, `place:drottninggatan`... so later chapters can query "has the player been here".
- Order: Kaktusplanteringen → Rådhuset → Drottninggatan → Strykjärnet → Stadsbiblioteket → Tidningsredaktionen (or reorder to shorten the route; the story doesn't care). **Proposed order is geographic from north to south then back north**, ~1.1 km; shorten if it feels like a chore.
- No money in ch. 1 (the doc gives none; pay starts in ch. 2).

### 4.7 Audio (currently off)
`AUDIO_ENABLED = false`. The ear-buzz, phone ring and tram screech (place beat) need sound. Options:
- **A (recommended):** enable `GameAudio`'s context in story mode only, for story one-shots (`tone` calls in a small `StoryAudio`), leave the engine/road sound off as today, and add "M MUTE" back to the help text.
- B: no sound in ch. 1, text-only. Cheaper, but the ear buzz is the opening hook.

### 4.8 Off-map destinations
Herrebrogatan (Skarphagen) is outside the frame. Build one generic mechanism: an **exit gate** place on a frame-edge road, a `gate` step (drive into it → fade out → scene → fade in at the same gate, heading back in). Used now for Skarphagen and the Haga flat, later for the Kärrhagen house and the drive home on Thursday. Spec: `{ t: 'gate', place, scene: key }` plus an `exit` place type with a position on the frame edge and a heading. The frame edge road must exist where the gate stands; check which street leaves the frame towards the south-west (Skarphagsleden direction).

### 4.9 Stills for cutaway scenes
`{ t: 'still', key, text }`: a full-screen picture (any image key) with text below, using the same fade and confirm key as `card`. Stills needed: **the door** (a closing door, a silhouette), **the flat** (bottles on a table), **post/warning**, **clothes on a chair**. First pass: simple generated pixel art from `gen-placeholders` (palette-only; same pipeline as the tileset), to be redrawn in Aseprite later.

### 4.10 Broadway
The doc's scene: Stefan hands over the keys; Micke turns in the doorway, asks where he is going; Stefan gives the address. Needs the `StoryNpc`, a `goTo` to the café, dialogue, and **a key inventory flag** (`has.keys`). No new UI beyond the dialogue box.

### 4.11 Chapter structure and engine additions
- `chapters/ch1.ts`: 10–15 missions or one long mission with named sections. Recommend **one mission per scene** (wake, call, leg1..leg5, door, broadway, flat) chained by `next`, so a reload resumes at a sensible place and each can be jumped to in dev.
- Chapter title card step `card` with a larger title (already supported, add a two-line "chapter" style).
- `StoryState`: add `carrying`, `vehicleLamp` (or just the `lamp.broken` flag).
- Engine tweaks: `call`, `deliver`, `pickup`, `gate`, `still`, `npcs` on a mission, `placeVehicle`. Keep each small and tested like the existing steps.

### 4.12 Dev and tests
- `story.jump('ch1.wake')` etc., a **skip cutscene** key in dev (Esc or `[`), `story.tp(place)`.
- `test-story`: ch. 1 content checks (all places, text keys, stills exist as texture keys, the five anchor `place:` tags present, mission chain reaches the end).
- Manual checklist `docs/ch1-checklist.md`: the 10 beats in order, expected state after each (flags, time, day).

## 5. Out of scope for Phase 2
Money and shops (ch. 2), races, police, memories (the first comes in ch. 2), the Haga flat as an explorable interior, the tidning interior, any walking.

## 6. Build order (one commit each, game playable throughout)
1. Story start: spawn at the Kaktusplanteringen, vehicle lock, chapter card, firm van spec + sprite (+ broken-lamp variant, one tail light at night).
2. `StoryNpc` and the waking scene (prone figure, stand, paper, letterbox).
3. Phone ring/call UI + `StoryAudio` (ring, buzz) behind a story-only audio switch.
4. Delivery system: `pickup`/`deliver`, parcel chip, stop-to-deliver, five legs with place beats.
5. Off-map gate + `still` step, the door scene.
6. Broadway scene with Stefan, keys, flat (stills, conclusion), chapter end and save at Saturday morning.
7. Tests, checklist, tuning pass (leg order, distances, text length).

## 7. Size
Medium to large: the engine additions are small each, the real work is the assets (van, figure poses, four stills) and the writing/tuning. Item 1 to 4 alone gives a playable first half.

## 8. Decisions needed from you
1. **Tidningsredaktionen has no map data.** Pick a real building in the frame to stand in (fictional in-game name), or tell me where it is. Suggest a building near Gamla torget or the Tyska torget area so it is on the way.
2. **Off-map places.** Use the exit-gate approach (4.8) for Skarphagen/Herrebrogatan/Haga/Kärrhagen? The alternative is to stage them at fictional spots inside the frame, which breaks the geography. Recommended: gates.
3. **Audio in story mode** (4.7): A or B? Recommended: A.
4. **Delivery order** and whether to keep all five legs or shorten (the doc says five places that teach the map; recommended: keep five).
5. **Stefan's look and the café name.** Fictional in-game name for "Broadway Kvarterskrog".
