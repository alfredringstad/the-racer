# Save and continue

The story saves itself in the browser after every change. The title screen offers to continue when there is a save, and picks up at the last checkpoint.

## Sub-features

- `save-auto` writes the save as the story moves on.
- `save-offer` shows `L CONTINUE` on the title screen only when a save exists.
- `save-resume` continues at the start of the leg the player was on.
- `save-new` starts over with S.

## How to get to it (user POV)

- Play the story, close or reload the page, and press L on the title screen.
- Press R during a story drive: the scene restarts at the same checkpoint.

## Driving it with racer.mjs

Preconditions: baseline, in a new run (no save yet).

- **No offer yet.** `$R state` on the title screen has `S NEW STORY` and no string with `L CONTINUE`; there is no `save` field.
- **Make a save.** Follow [Deliveries](./deliveries.md) until leg 2 is running. `save` in `$R state` shows the mission and step.
- **Offer.** `$R reload`, then `$R wait "text:L CONTINUE"` and `$R shot save-offer`.
- **Resume.** `$R press l`, then `$R wait "js:story && !race.story.locked && !!story.runner.run" --timeout 20` and `$R state`. The goal is still
  `kanelsnurran`, the clock is full, and `flags` still has `knows.name`.
- **Start over.** `$R reload`, `$R press s`, `$R wait "text:HUNDÄGAREN" --timeout 30`. The opening plays and `save.step` is low again.
- **Proof.** The `save` field before the reload and the state after L, with `save-offer.png`.

## Gotchas

- Use `$R reload`, not a new run: each run has its own browser profile, so a save never carries over to another run.
- The van resumes in the park where the chapter began, not at the last stop, on the same clock (`Mission.start`). From there a later leg is longer than
  when played straight through.
- Progress inside a leg (position, clock, damage) is not saved by design. Only the leg is.
- Starting a free drive with Enter leaves the save alone.
