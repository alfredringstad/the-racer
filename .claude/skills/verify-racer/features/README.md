# Verification map

The maintained source for verifying what a player sees and does in Dear Old Norrköping. Read this, then follow the matching feature file.

## Baseline preconditions

- `R=.claude/skills/verify-racer/scripts/racer.mjs`, run from the repo root.
- `$R start`, then `$R doctor` with every line `ok`. A new run has an empty save and sits on the title screen.
- `$R reload` returns to the title screen at any time and keeps the save.
- Only drive a run you started.

## Driving conventions

- Start each recipe from the title screen unless its preconditions say otherwise.
- Wait for a condition after each key, never a fixed time. Commands exit 1 when a condition is not met.
- Keys are literal. Text is matched as shown on screen: upper case, with Å, Ä and Ö.
- Pedestrians, cars and trams are random, so judge outcomes (arrived, knocked, stopped), not exact positions.

## Proof and skip reporting

- Name the feature id (for example `deliver-arrive`) in the shot name or the report.
- Attach the PNG, its JSON and the lines of `actions.log` that led there.
- Say which steps used `setup`.
- Report an entry point you did not drive as not verified.

## Feature entry contract

Each file has an H1, one paragraph, then four H2 sections in this order: `Sub-features`, `How to get to it (user POV)`,
`Driving it with racer.mjs`, `Gotchas`.

## Features

- [Free drive](./free-drive.md): title screen, driving, the HUD, street signs, collisions.
- [Keys while driving](./driving-keys.md): vehicles, night, coordinates, reset, credits, flags.
- [Story opening](./story-opening.md): the cutscene from the flowerbed to the van.
- [Deliveries](./deliveries.md): timed legs, GPS, the order list, running late, wrecking the van.
- [Save and continue](./save-and-continue.md): autosave and picking the story up again.

Not mapped yet: the map editor (`/editor.html`, dev only). The harness waits for the game's scenes, so it cannot drive the editor as it is.
