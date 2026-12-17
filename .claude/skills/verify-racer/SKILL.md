---
name: verify-racer
description: Drive the real game (Dear Old Norrköping, the Phaser canvas at index.html) in an isolated headless Chrome with real key presses, and capture screenshots plus game state as proof. Use after any change to src/ or public/assets that a player could see or feel - driving, HUD, vehicles, night, traffic, map rendering, story, deliveries, saving - or when asked to verify, screenshot or reproduce something in the running game.
---

# Verify the racer

The game is one WebGL canvas: there is no DOM to click and no ARIA tree. `scripts/racer.mjs` fills that gap. It starts a private
instance, sends real key events through Chrome's DevTools protocol, and reads back what the pixel font shows on screen and where the car is.

Run everything from the repo root:

```bash
R=.claude/skills/verify-racer/scripts/racer.mjs
```

```bash
$R help
```

Needs Node 20.10+, `npm install` done, and Google Chrome (`CHROME_PATH` overrides the macOS default path). No other dependency.

Pick the feature you changed in [features/README.md](features/README.md) and follow its file.

## Launch

```bash
$R start
```

Takes about 5 seconds and returns once the title screen is up. It prints the run id, URL, evidence folder, commit and uncommitted source files.
Each run has its own port, Vite cache and Chrome profile (so an empty save), under `$TMPDIR/racer-verify/<run>/`.

- Never drive the user's own dev server (usually port 5173) or their browser tab. Always `start` your own.
- Several runs can be up at once; then pass `--run ID` or set `RACER_RUN`. Keep timed drives to one run at a time: they share the GPU, and
  a low frame rate changes the result.
- `start --headed` opens a visible window, for showing the user. Don't type in it during a drive.
- Writes are guarded. F (flag) saves to the run folder, not `data/flags/`; every other `POST /__editor/*` gets a 403, so a run cannot touch
  `data/edits/` or rebuild the map.
- Hot reload is off, so an edit never restarts the page mid-drive. After editing source, run `$R reload`.

## Doctor

```bash
$R doctor
```

Read-only. Checks that both processes belong to this run, the write guard answers, the page has focus, frames advance, and the page logged no
errors. Exit code 1 means don't trust the instance: `stop`, then `start`. Run it before the first drive and after anything surprising.
A `same commit` failure only means HEAD moved: `reload` picks up the code, but `start` a new run if the proof should name the new commit.

## Drive

| Command | Use |
| --- | --- |
| `$R press enter` | One real key press. Several keys run in order: `$R press n g`. Combine with `+`: `$R press shift+f` |
| `$R press enter --until COND` | Page through dialogue, the newspaper, the phone and the order list |
| `$R hold up+left 1500 --shot turning` | Drive by hand; the shot is taken while the keys are down |
| `$R drive` | Follow the in-game GPS to the current delivery with the arrow keys. Prints `arrived`, `late`, `wrecked` or `timeout` and where it got stuck; exit 1 unless it arrived |
| `$R wait COND --timeout 20` | Wait for a state. Use this, never a fixed sleep |
| `$R state` | Scenes, every on-screen string, car, street, story step, goal, clock, health, GPS line, save |
| `$R eval 'race.track.surfaceAt(car.x, car.y)'` | Read any value. In scope: `game`, `race`, `car`, `story` (= `window.story`) |
| `$R setup "approach(500)"` | Put the van on the GPS route 500 px before the goal, so `drive` only has the last stretch. Logged as `SETUP (not proof)` |
| `$R setup "story.tp('resecentrum')"` | Any other dev shortcut on `window.story`: `tp`, `tpLL`, `jump`, `flag`, `money`, `stage` |

Conditions: `text:KÖRORDER` (an on-screen string contains it), `gone:KÖRORDER`, `scene:Credits`, `step:47`, `js:car.spec.id === 'bike'`.

Stable handles, best first: on-screen text, scene keys (`Title`, `Race`, `Credits`), story place ids (`src/story/places.ts`), story step
numbers (they shift when a step is added to a chapter, so check `src/story/chapters/`). The font is upper case only.

## Evidence

```bash
$R shot after-delivery
```

Writes `after-delivery.png` and `after-delivery.json` (the `state` at that moment) to `.claude/skills/verify-racer/evidence/<run>/`, which is
git-ignored and survives `stop`. Every command also appends a line to `actions.log` there with the state that followed. Look at the PNG yourself
before you call something proven; the JSON cannot see a drawing bug.

What counts as proof:

- The player's path: title screen, real keys, the state that follows. `setup` and `eval` may get you to the start or read the result; they
  never are the thing being proven. If you used `setup`, say so.
- The action and its result: a shot or `state` before and after, not only the last screen.
- Side effects too: for story progress, read the `save` field and then `reload` and continue from it.
- `$R logs` says `no errors` at the end.
- A visual change: the same spot before and after. `$R setup 'story.tpLL(58.5914, 16.1866)'` puts the van on an exact spot (story mode only).

Report a path you could not reach as not verified, with the command you tried.

Other checks cover what this cannot: `npm run typecheck`, `npm run test-story` (story logic, text, GPS).

## Cleanup

```bash
$R stop
```

Ends only the two processes this run started (checked by pid and command line), removes the run folder, and copies any flags made during the run to
the evidence folder. Run it after a failed attempt too. Never `pkill` node or Chrome: the user's own are running.

## Helpers

- `scripts/racer.mjs`: the command above, executable.
- `scripts/server.mjs`: the write-guarded Vite server; `start` runs it, you don't.

To keep the map in step with the game, the user can run `/pstack:maintain-verification-skill`.
