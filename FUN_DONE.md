# Ghost Run daily quirks and crown ghost

## Daily quirks

- The UTC post date controls the rotation starting December 9, 2026. The first Fog is Friday, December 11, the first Lights out is Sunday, December 13, and the first Mirror is Monday, December 14. Training uses the post's quirk.
- Mirror swaps horizontal inputs for keys, swipes, and the directional pad. The hint shows the input to use. The replay log records the actual movement.
- Fog reveals about three cells around the runner, keeps explored cells dimly visible, and shows the start and exit markers. Lights out follows the runner with a two-cell light and leaves tiles faintly visible. Distant ghosts glow in both modes. Finish playback shows the full maze.

## Crown ghost

- The leaderboard's first accepted ranked run holds the crown and always appears in the ranked ghost field. The splash shows the holder and time. Empty leaderboards have no crown line.
- Ranked finishes compare the validated score with the leader inside the existing watched leaderboard transaction. A strictly faster score takes the crown from the holder at save time. Equal times still share a rank, and the leaderboard's existing tie order chooses one crown holder.
- The finish card and share text show who lost the crown or say that the runner holds it. A takeover stays on its saved receipt. Reloading an older receipt shows whether the runner currently holds the crown. Reduced motion keeps the finish banner static.

## Verification

- `npm test` passed on Node 24 at both commits, with 30 tests for daily quirks and 31 after the crown ghost. Both runs included TypeScript, Biome, the test suite, and the client and server builds.
- Local Chromium with mocked endpoints covered 390×720, 320×600, and 760×375. It checked the date gate, all three Mirror inputs, Fog memory, the Lights out radius, and full-maze finish playback. The replay engine accepted the logs captured from the three quirk races.
- Crown checks covered empty and populated splashes, the gold canvas ghost, takeover and holding receipts, and reduced-motion behavior. Mocked route tests verified tied scores, a leader change during a race, finish retries, legacy receipts, both copy formats, and server-generated Reddit comment text.
