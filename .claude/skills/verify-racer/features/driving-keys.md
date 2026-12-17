# Keys while driving

During a free drive single keys change the vehicle, switch day and night, hide the coordinates, reset the car and open the credits. In the dev
server F also flags a spot for review.

## Sub-features

- `keys-vehicle` V cycles through eight vehicles: hatchback, delivery van, electric car, bus, EPA tractor, bicycle, scooter, boat.
- `keys-night` N fades between day and night.
- `keys-coords` G hides and shows the position.
- `keys-reset` R starts over.
- `keys-credits` C opens the credits and pauses the game; C or Esc closes them.
- `keys-flag` F saves a flag; Shift+F asks for a note first (dev server only).

## How to get to it (user POV)

- Press the key during a drive. The help box lists them all.
- Open the game with `?night` in the address to start at night.

## Driving it with racer.mjs

Preconditions: baseline, then `$R press enter` and `$R wait "js:!race.attract && !!car" --timeout 20`.

- **Vehicle.** `$R press v`, then `$R wait "js:car.spec.id === 'firmbil'"`. The help box says `BUDBIL`. Further presses give `ev`, `bus`, `epa`, `bike`,
  `scooter`, `boat`, then `car` again. Wait for each id before the next press.
- **Night.** `$R press n`, then `$R wait "js:race.lighting.night === 1"` and `$R shot keys-night`. The city is dark with headlights and lamps. Press N
  again and wait for `js:race.lighting.night === 0`.
- **Night from the address.** `$R reload "/?night"`, start a drive, and `$R eval race.lighting.isNight` is `true`.
- **Coordinates.** `$R press g`, then `$R state`. The `x,y / lat,lon` string is gone from `texts`; G brings it back.
- **Reset.** `$R eval "window.__old = car"`, `$R press r`, then `$R wait "js:car && car !== window.__old"`. The car stands still at a start place.
- **Credits.** `$R press c`, `$R wait scene:Credits`, `$R shot keys-credits`. `state` shows `Race (paused)`. Close with `$R press c`, then
  `$R wait "js:!game.scene.isActive('Credits') && game.scene.isActive('Race')"`. Repeat with `$R press esc`.
- **Flag.** `$R press f`, then `$R wait "text:FLAG #0 SAVED"`. With a note: `$R press shift+f`, `$R type "a note"`, `$R press enter`. After `$R stop` the
  evidence folder has `flags.jsonl` and one PNG per flag.
- **Proof.** The shots above, plus the state after each key.

## Gotchas

- V and R restart the race scene. `car` is a new object, so wait for it as shown instead of reading state at once.
- V and R currently move the car to another random start place, while the comment on `startPlace()` in `src/scenes/RaceScene.ts` says they should keep the
  place. `restart()` without data reuses the earlier `fadeIn: true`. This is a product bug, not a harness fault.
- V does nothing in story mode. That is intended.
- Night fades in over about a second. `race.lighting.isNight` turns true at once, so wait for `race.lighting.night === 1` before a shot.
- `#0` in the flag message comes from the write guard. The real log numbers flags from 1.
- The vehicle and night choices survive R and V but not `$R reload`.
