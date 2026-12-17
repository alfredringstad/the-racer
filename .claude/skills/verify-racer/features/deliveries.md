# Deliveries

In chapter 1 the player drives the yellow van to five stops. Each leg has a countdown and a van health bar, a GPS line gives the next turn, and the
delivery list ticks off each stop. Running out of time or wrecking the van restarts the leg.

## Sub-features

- `deliver-hud` shows the goal, distance, GPS line, countdown and health bar.
- `deliver-arrive` opens the list with the stop ticked off and the next one marked.
- `deliver-police` stops the clock for Micke's remark the first time the Rådhuset cordon is in view.
- `deliver-late` shows `FÖR SENT!` and puts the van back where the leg began.
- `deliver-damage` lowers the health bar on crashes and slows the van.
- `deliver-wrecked` shows `BILEN ÄR KÖRD I BOTTEN!` and restarts the leg.
- `deliver-all` ends with `ALLA LEVERERADE`.

## How to get to it (user POV)

- Finish the story opening (S on the title screen).
- Press L on the title screen with a save made during the deliveries.
- Dev server only: press D on the title screen to skip the opening.

## Driving it with racer.mjs

Preconditions: baseline, then `$R press d` and `$R wait "js:!race.story.locked && !!story.runner.run" --timeout 20`.

- **HUD.** `$R shot deliver-hud`. `texts` has `LEVERANS 1: STADSBIBLIOTEKET`, a distance, a Swedish turn instruction and `1:30` or less.
- **Arrive.** `$R setup "approach(500)"`, `$R drive --timeout 60`, then `$R wait "text:KÖRORDER"`, `$R wait "js:ticks() === 1"` and `$R shot deliver-arrive`. Stop 1 is ticked and struck through, and stop 2 is marked in gold.
- **Next leg.** `$R press enter --until "js:!race.story.locked && !!story.runner.run"`. The goal is `kanelsnurran` and a new clock runs from 70.
- **Late.** Stand still and `$R wait "text:FÖR SENT" --timeout 100`, then `$R shot deliver-late`. Press Enter until unlocked as above: same step, full clock,
  health 100, van back at the start of the leg.
- **Damage.** `$R hold up 3000` into something solid, then `$R state`. `health` is below 100.
- **All five.** Repeat Arrive and Next leg. Goals in order: `stadsbiblioteket`, `kanelsnurran`, `strykjarnet`, `byggbjornen`, `tidningshuset`. After the last,
  `$R wait "text:ALLA LEVERERADE"` and `$R shot deliver-all`.
- **Proof.** `actions.log` shows the step, seconds left and health after each drive; the shots show the list after each stop.

## Gotchas

- The order list ignores Enter for 1.7 seconds after a delivery, although its `ENTER` hint shows at once (a small product bug in `DeliveryList.ts`). `press enter --until` gets past that by pressing again.
- `$R drive` without `approach` starts a whole crosstown leg, and the robot driver often comes in late or wrecked on leg 1. That says nothing about
  the game. Use `approach`, and report that the full distance was not driven.
- After a lost leg, press Enter until unlocked, then `approach` and `drive` again. Suspect the game when the same stop fails three times from 500 px.
- `$R drive` presses Enter on the police remark by itself. To prove `deliver-police`, drive by hand with `hold` near the Rådhuset.
- `story.tp` to the current goal completes the leg without driving. Fine for reaching a later leg, not proof of arriving.
- Frame rate matters for timed legs. Do not run a second instance or a build during one.
