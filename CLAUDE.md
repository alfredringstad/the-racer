# The Racer

2D top-down arcade racing game set in central Norrköping, Sweden (Phaser 4, Vite, TypeScript). `scripts/fetch-map.ts` generates the map from OpenStreetMap; the story lives in `src/story/` (design: `docs/storyline-implementation-plan.md`). The rendering redesign is in progress: plan in `docs/rendering-redesign.md`, state in `docs/redesign-progress.md`.

- Geographic data comes from OpenStreetMap via Overpass (heights from Lantmäteriet). Never take coordinates, outlines or names from Google Maps: its terms forbid deriving data.
- Phaser 4 differs from v3: read `node_modules/phaser/skills/*/SKILL.md` before relying on v3 knowledge.
- Run `npm run check` before each commit, and `npm run check-map` (rebuilds the map, ~3 min) after changing `scripts/`, `data/` or `src/editor/edits.ts`.
- Before committing anything that changes how the map looks (generator, ground renderers, tiles, edits), run `npm run audit-map -- diff` and look at `.audit/diff/index.html`: a change you didn't mean is a regression even when no check names it, and a fix that only holds at the flagged spot isn't done. A reported fault the audit missed means a rule in `scripts/audit/checks.ts` is missing: add it, and confirm it flags the spot before your fix and not after.
- Work in small steps, and commit each feature on its own once it works and the checks pass.
