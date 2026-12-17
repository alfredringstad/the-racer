# Free drive

From the title screen the player starts a drive at a random well-known place in Norrköping, steers a car through the city, and reads speed,
surface and street name from the HUD. Walls, water and parked cars stop the car.

## Sub-features

- `drive-title` shows the title over a gliding view of the city.
- `drive-start` starts a drive at one of five places.
- `drive-move` accelerates, steers, brakes, reverses and slides with the handbrake.
- `drive-hud` shows speed, surface, position, the street sign and a help box that fades after 5 seconds.
- `drive-collide` stops the car at something solid.

## How to get to it (user POV)

- Press Enter or Space on the title screen.
- Click or tap the title screen.

## Driving it with racer.mjs

Preconditions: baseline.

- **Title.** `$R shot drive-title`. The state lists `PRESS ENTER` (it blinks, so one state may miss it) and scenes `Race` + `Title`.
- **Start.** `$R press enter`, then `$R wait "js:!race.attract && !!car" --timeout 20`. `$R state` shows vehicle `car`, `000 KM/H`, and a help box that
  starts with the place name and `HATCHBACK`.
- **Accelerate.** `$R hold up 1500 --shot drive-move`. The line before shows 0 km/h, the line after shows speed and a new position.
- **Steer.** `$R hold up+right 600`, then `$R state`. `heading` has changed.
- **Brake and reverse.** `$R hold down 2500`, then `$R state`. The car has slowed and then moved backwards.
- **Street sign.** `$R state` while on a named street: `street` and a string with the same name in `texts`.
- **Collision.** Keep `$R hold up 3000` going until the position stops changing between two runs. `$R shot drive-collide` shows the car against the obstacle.
- **Proof.** `drive-title.png`, `drive-move.png`, `drive-collide.png`, and the matching lines of `actions.log`.

## Gotchas

- The start place is random among RESECENTRUM, RÅDHUSET, GAMLA TORGET, INDUSTRILANDSKAPET and KRISTINAPLATSEN, so what lies ahead differs from run to run.
- The car may hit something within 2 seconds of full throttle. Check the PNG before calling a stop a bug.
- `kmh` has no sign: the car rolling backwards shows a positive speed. Compare positions.
- A click also starts the drive, but `racer.mjs` sends no mouse input. Report the click entry as not verified.
