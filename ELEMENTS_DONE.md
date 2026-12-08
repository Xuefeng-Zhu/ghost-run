# Ghost Run path elements

Daily rules v3 start on December 9, 2026 UTC. Fresh training mazes already use v3 and save their version with the attempt. Archived posts and replays use the version recorded for their maze.

- The date seeds the maze, placements and portal destinations. Portals come in pairs or three-pad rings. Matching swirls identify a group, and warping has an 80 ms pause, a landing sound and a brief flash.
- Entering a mud tile takes 132 ms, a boost tile takes 40 ms and a regular tile takes 66 ms. An orb takes 300 ms off the finish score once per run.
- One-way arrows restrict entry and exit to the marked direction. A key opens an optional shortcut for the rest of the run. Ice makes the runner overshoot a junction by one cell if the way ahead is clear. A conveyor pushes one cell when the runner stops on it.
- Ranked validation, live movement and ghost playback use the same timed cell arrivals. The server checks real elapsed time, and the leaderboard uses the orb-adjusted score. The splash names the active elements. The game’s legend explains each one.

## Placement by board size

Portals sit on separate side branches. The main link skips a stretch of the maze, and on days with mud, its far side leads back near a mud tile. Orbs sit in short side pockets where the round trip may cost more or less than the bonus. Each gate and one-way arrow opens a separate shortcut off the underlying maze. The generator checks that a player can still finish from every reachable stop, with or without the key, and that a fastest route uses a beneficial tile or shortcut. Seeded reserve layouts cover every size.

| UTC day   |  Size | Portal groups / pads | Mud | Boost | Orbs | One-way | Key + gate | Ice | Conveyor |
| --------- | ----: | -------------------- | --: | ----: | ---: | ------: | ---------- | --: | -------: |
| Monday    |   9×9 | 1 pair / 2           |   2 |     0 |    0 |       0 | 0          |   1 |        0 |
| Tuesday   | 11×11 | 1 pair / 2           |   0 |     2 |    1 |       0 | 0          |   0 |        0 |
| Wednesday | 13×13 | 1 ring / 3           |   3 |     0 |    0 |       1 | 1 each     |   0 |        0 |
| Thursday  | 15×15 | 0                    |   0 |     3 |    2 |       2 | 0          |   0 |        1 |
| Friday    | 17×17 | 2 pairs / 4          |   0 |     4 |    0 |       0 | 0          |   2 |        2 |
| Saturday  | 19×19 | 1 pair, 1 ring / 5   |   4 |     0 |    0 |       2 | 1 each     |   0 |        0 |
| Sunday    | 21×21 | 2 pairs, 1 ring / 7  |   5 |     5 |    3 |       0 | 0          |   2 |        0 |

## Theoretical best times and inputs

The first v3 rotation figures assume immediate inputs and exclude the countdown. Score includes orb discounts and elapsed time measures the full run. Fewest inputs is the minimum number of turns on any legal finishing route.

| UTC day   | First v3 date | Best score | Elapsed on best route | Inputs on best route | Fewest inputs |
| --------- | ------------- | ---------: | --------------------: | -------------------: | ------------: |
| Monday    | 2026-12-14    |    1.202 s |               1.202 s |                    8 |             8 |
| Tuesday   | 2026-12-15    |    1.166 s |               1.466 s |                   11 |             9 |
| Wednesday | 2026-12-09    |    2.046 s |               2.046 s |                   11 |            11 |
| Thursday  | 2026-12-10    |    2.984 s |               2.984 s |                   12 |            12 |
| Friday    | 2026-12-11    |    3.460 s |               3.460 s |                   14 |            14 |
| Saturday  | 2026-12-12    |    3.248 s |               3.248 s |                   14 |            14 |
| Sunday    | 2026-12-13    |    4.128 s |               4.728 s |                   19 |            14 |

Across 52 dates per weekday from December 9, 2026 through December 7, 2027, the lowest scores and input counts were as follows. They can come from different layouts.

| UTC day   | Lowest score | Fewest inputs on a fastest route | Fewest inputs on any route |
| --------- | -----------: | -------------------------------: | -------------------------: |
| Monday    |      0.806 s |                                6 |                          6 |
| Tuesday   |      0.912 s |                                7 |                          7 |
| Wednesday |      1.136 s |                                8 |                          8 |
| Thursday  |      1.848 s |                               10 |                         10 |
| Friday    |      2.430 s |                               11 |                         11 |
| Saturday  |      1.862 s |                               12 |                         10 |
| Sunday    |      3.120 s |                               14 |                         12 |

## Verification

- `npm test` passed on Node 24. TypeScript, Biome, 28 unit and mocked route tests, and both esbuild bundles passed.
- Tests cover deterministic placement and valid finishing replays on 120 daily seeds and one week of training seeds, all eight element rules, the publication cutoff, saved v1/v2 training sessions, v1 layout hashes, and the December 8 replay at 2.904 seconds. The server rejects an orb-discounted submission made 1 ms before its actual finish.
- A local sweep replayed the best routes for 364 daily layouts and 168 training layouts. The 364 daily layouts were distinct. Daily generation took about 3.2 ms at the median and 45 ms at the slowest. The fastest route took a portal on 302 of the 312 portal days and used the gated shortcut on 15 days.
- Local Chromium smoke tests used mocked endpoints at 390×720, 760×375 and 320×600. They exercised the splash, the legend, steering with a ghost, the orb HUD and the finish replay.
