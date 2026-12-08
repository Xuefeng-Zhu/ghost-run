# Ghost Run signed traps

The December 9, 2026 UTC leaderboard is the first to award placements. Its placements can appear on December 10. The first three accepted ranked runners each get one placement, using the leaderboard’s existing tie order. The button opens the same placement screen from the inline splash, the expanded lobby, and the ranked receipt.

- The preview uses tomorrow’s rules-v3 maze. Each weekday offers the mud, boost, ice, one-way arrow, conveyor, or portal types that appear in its base element set. A portal placement uses two cells and one slot. The arrow and conveyor controls include a direction picker.
- Both portal pads and single tiles must be empty and clear of the start, exit, and their orthogonal neighbors. The server checks that every reachable stop still has a path to the exit, the fastest route meets the usual input floor, and the fastest score differs from the unsigned maze by at most 20% or 750 ms, whichever is smaller. The check covers combinations that can remain after any withdrawal.
- Saving a ranked finish and withdrawing an overtaken runner’s trap happen together. At publication or the first daily maze request, Redis atomically snapshots the maze and clears provisional placements. A late ranked finish can affect the previous day’s leaderboard while the snapshot stays fixed. If publication or the first request is delayed, the eligible placements are the ones that remain at freeze time.
- Ranked play, replay validation, ghosts, and guest tours use the saved layout. Signed-in practice uses unsigned layouts. Archived practice on a signed day runs solo because the ranked ghosts used different tiles.
- Signatures appear on the tiles, and the splash credits their authors. The receipt counts 66 ms for every entry onto signed mud. For a crossed movement trap, it estimates the slowdown by comparing the fastest score with and without that trap. It shows the largest positive delay. Boosts only speed up movement.

## Verification

- `npm test` passed on Node 24. TypeScript, Biome, all 38 tests, and the client and server builds passed. The route tests cover eligibility and ties, withdrawal, validation of combined placements, concurrent saves, a placement racing the first freeze, cron publication, frozen replay and ghost timing, unsigned practice, and dates without placements.
- Local Chromium with mocked endpoints passed at 320×600, 390×720, and 760×375. The checks covered touch and keyboard selection, saving a portal pair, splash credits, canvas signatures, and the receipt after a ranked finish and after reload. The checks included reduced-motion mode.
