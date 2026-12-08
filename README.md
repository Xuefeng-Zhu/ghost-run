# Ghost Run

Race a new maze each UTC day against the ghosts of previous runners. The five fastest ranked replays appear in the ghost field. Practice leaves the leaderboard and ghost field untouched.

## How to play

The inline Reddit post shows a maze preview, the runner count, the fastest time, and the crown holder. **Race the ghosts** opens the game. The weekday progression starts at 9×9 on Monday and reaches 21×21 on Sunday.

- Swipe on the maze or use the arrow keys. Each move glides through bends until the next junction, dead end, or exit. You can queue one turn during a glide.
- From December 9, 2026 UTC, Monday's Mirror swaps left and right, Friday's Fog remembers explored cells, and Sunday's Lights out gives your runner a small light. The game lobby explains the day's quirk. Finish replays show the full maze.
- Open **Path elements** in the game lobby to see what each tile does.
- Starting a ranked run reveals today’s maze at the countdown and uses that day’s attempt, even if you leave. On today’s post, every practice attempt starts on a fresh random solo training maze, even after a ranked finish. On archived posts, Practice uses the original generated layout. Logged-out players can tour the daily maze and view the run log. **Log in to race** opens Reddit’s sign-in prompt.
- The top ranked runner holds the crown. Their gold ghost always joins ranked races, and setting a strictly faster leading time earns a crown line on your finish card and shared score.
- Starting December 9, 2026 UTC, the first three runners on the accepted ranked leaderboard can select **Set a trap for tomorrow** on the finish card. Choose an element from tomorrow’s set and place it on the preview. Each runner gets one placement. If a faster finish pushes you out of the top three, your trap is withdrawn and the runner who takes your spot can place one. Ties follow leaderboard order.
- The December 10, 2026 maze is the first that can carry signed traps. Look for the authors on the splash and the `u/name` tags on the tiles. The finish card shows the largest measured or estimated trap delay when you encounter one. Practice and training use unsigned mazes. Archived practice is solo when the ranked ghosts ran a signed layout.
- The finish card shows your time, placement, streak, ghosts beaten, and a link to replay the finish. **Post to comments** shares a spoiler-free score from your Reddit account. If Reddit declines the action, the game offers clipboard or selectable text.
- The finish card offers **Join r/…** to signed-in players and remembers successful joins made through the game. Reddit keeps membership private, so players who joined elsewhere may still see the prompt. [Devvit user actions](https://developers.reddit.com/docs/capabilities/server/userActions)
- The sound toggle and first-turn hint remember their state on the device. Reduced motion disables decorative motion and haptics.

## Architecture

- `src/client` contains the POC game, canvas renderer, sound, and inline preview. esbuild produces `public/game.js` and `public/splash.js`.
- `src/shared` contains the versioned maze generator and replay engine. The same engine drives corridor movement, ghost playback, and server validation. Each base-36 entry encodes the elapsed milliseconds since the previous turn and a direction.
- `src/server` uses the bare template’s Node HTTP server and Devvit request context for player identity and post scope. It claims one ranked attempt using Redis `SET NX`, checks replay moves and timing against the stored maze and server start, and calculates the finish time from the replay. A conditional Redis transaction saves the score, replay, finish receipt, and streak date together. Retrying a finish returns its saved receipt. Client input logs can describe a valid automated route, so replay validation cannot establish who entered the moves.
- The install trigger, moderator menu, and `0 0 * * *` scheduler task share a publisher. It claims the UTC date in Redis, embeds the date and maze version in the custom post, and saves the post ID and its maze record. A retry checks for a matching recent post after an ambiguous publication. Ranked starts close at UTC midnight. A run started on time may finish within its session window.
- Publication or the first daily maze request saves the full maze by UTC date. Ranked runs, validation, ghost playback and tours all use that snapshot. Tomorrow’s placement preview is provisional. The server checks that each remaining combination of traps leaves every reachable stop recoverable, stays within the difficulty floor, and changes the fastest score by at most 20% or 750 ms, whichever is smaller. [Signed trap details](TRAPS_DONE.md)
- The inline entry is `default` and the expanded entry is `game`. Sharing uses `reddit.submitComment({runAs: 'USER'})` with `SUBMIT_COMMENT`. Joining uses `reddit.subscribeToCurrentSubreddit()` with `SUBSCRIBE_TO_SUBREDDIT`. Reddit approval governs availability to players. [Devvit user actions](https://developers.reddit.com/docs/capabilities/server/userActions)

## Redis keys

Keys live in the app installation’s Redis namespace.

| Key                                     | Value                                                                                         |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| `maze:{postId}`                         | UTC date and maze generator version                                                           |
| `ghost-run:maze:{date}`                 | Immutable daily maze, including tiles and signed trap authors                                 |
| `traps:{date}`                          | Provisional signed placements for the target maze, removed when it freezes                    |
| `runs:{postId}`                         | Sorted set of Reddit user IDs scored by validated finish milliseconds                         |
| `replay:{postId}:{userId}`              | Ranked name, time, and compact input log                                                      |
| `played:{postId}:{userId}`              | Ranked attempt claim, server start, opponent snapshot, and finish receipt or abandoned status |
| `session:{postId}:{userId}:{attemptId}` | Expiring practice attempt and result receipt                                                  |
| `streak:{userId}`                       | Sorted set of ranked finish dates scored by UTC day number                                    |
| `shared:{postId}:{userId}:{attemptId}`  | Comment submission claim and receipt                                                          |
| `joined:{subredditId}:{userId}`         | Successful join through the game                                                              |
| `ghost-run:first-date`                  | UTC date of the first edition on this installation                                            |
| `ghost-run:post:{date}`                 | Publication status or canonical post ID and URL                                               |
| `ghost-run:publish-lock:{date}`         | Short lease shared by install, menu, and scheduler requests                                   |

## Local checks and Reddit playtest

Use Node.js 24 and Devvit CLI 0.15.6.

```sh
npm install
npm run test:types
npm run lint
npm run test:unit
npm run build
```

`npm test` runs all four checks. The tests exercise maze layouts, replay validation, ranked claims and concurrent finishes, signed trap placement and freeze, training and archived practice, streaks, publication, and comment fallback. Reddit and Redis calls in the route tests use local mocks.

With a Reddit developer account and a test subreddit you moderate, authenticate and run either playtest command. Replace `your_test_sub` with the subreddit name.

```sh
npx devvit login
npm run dev -- r/your_test_sub
# Or run the CLI directly
npx devvit playtest r/your_test_sub
```

Open the post created by the install trigger, or use **Open today’s Ghost Run** in the subreddit moderator menu. [Devvit CLI](https://developers.reddit.com/docs/guides/tools/devvit_cli)
