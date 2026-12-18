---
name: flags
description: Work through the flags the user dropped in the running game (F / Shift+F in npm run dev), stored in data/flags/flags.jsonl with a screenshot each. Use when asked to look at, fix or close flags.
---

1. Read `data/flags/flags.jsonl`. Each line is a `SavedFlag` (`src/game/Flags.ts`); work on the `status: "open"` ones. `note` and `kind` (bug or change) say what the user wants.
2. View `data/flags/<screenshot>`, then find the spot (`x`/`y` in map px, `lat`/`lon`) in the map and the code behind it.
3. Fix it, run `npm run check`, and commit.
4. Set that line's `status` to `"done"` and its `commit` to the fix's short sha, and commit the flags file.
