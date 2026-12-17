# Story opening

A new story opens in Karl Johans park: a dog walker finds a man in the cactus bed, he wakes without knowing who he is, reads the paper, takes a call,
and gets into a yellow van where the delivery list tells him his name. The first delivery then starts.

## Sub-features

- `opening-dog` fades in on the dog walker, whose line is tagged `HUNDÄGAREN`.
- `opening-wake` tags the man's lines `OKÄND MAN I GULT` until he knows his name.
- `opening-paper` shows the front page about Gull-Olle.
- `opening-call` rings the phone and plays the call from Stefan.
- `opening-orders` shows the delivery list with `MICKE` as the driver.
- `opening-handover` gives the player the van and starts the first clock.

## How to get to it (user POV)

- Press S on the title screen.
- Press L on the title screen after leaving during the opening: it plays again from its start.

## Driving it with racer.mjs

Preconditions: baseline.

- **Start.** `$R press s`, then `$R wait "text:HUNDÄGAREN" --timeout 30` and `$R shot opening-dog`. The view is zoomed in on the walker and the dog.
- **Wake.** `$R press enter --until "text:OKÄND MAN I GULT"` and `$R shot opening-wake`.
- **Paper.** `$R press enter --until "text:NR 241"` and `$R shot opening-paper`. The headline is `GULL-OLLE SPÅRLÖST FÖRSVUNNEN`.
- **Call.** `$R press enter --until "text:STEFAN"` and `$R shot opening-call`.
- **Orders.** `$R press enter --until "text:KÖRORDER"` and `$R shot opening-orders`. The list has five stops and the driver `MICKE`.
- **Handover.** `$R press enter --until "js:!race.story.locked && !!story.runner.run"` and `$R state`. The goal is `stadsbiblioteket`, the clock runs from 90,
  and `flags` has `knows.name`, `clue.buzz`, `clue.number` and `clue.pocket`.
- **Proof.** The shots in order, and the final state.

## Gotchas

- Enter first completes the typed line, then turns the page, so a string in `texts` may be half typed. `--until` handles both.
- Up to the letterbox the camera is zoomed in, and the race HUD is hidden on purpose.
- The controls are off until the handover. `hold up` moving nothing before that is correct.
- D on the title screen skips all this (dev only). Use it to reach the deliveries, never to prove the opening.
- Sound (ear ringing, phone) cannot be verified here: Chrome runs muted.
