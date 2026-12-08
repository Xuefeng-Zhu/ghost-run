import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {routeLog} from '../test/route-log.ts'
import {DAY_MS, utcDate} from './api.ts'
import {traceCorridor} from './grid.ts'
import {
  BRANCHING_MAZE_VERSION,
  exits,
  generateMaze,
  isDate,
  type Maze,
  move,
  solveMaze,
} from './maze.ts'
import {MAX_LOG_LENGTH, MAX_TIME_MS, replayRun} from './replay.ts'

test('maze version 1 matches the POC and remains the default through December 7', () => {
  assert.equal(isDate('2024-02-29'), true)
  assert.equal(isDate('2026-02-29'), false)
  assert.throws(() => generateMaze('bad'), /Invalid puzzle date/)
  assert.throws(() => generateMaze('2026-12-07', 0), /Unknown maze version/)

  const weeklyHashes: string[] = [
    'b2bd1e81f1e56e4a416645a924a9ce82c3426810e7d46dc6beae9ce8db12aff6',
    '01577d9f35a79af83eb918174f5ee2d7f80bc18a24ea13da7332bac05a8743ff',
    '6c66770895421b17ed1dce6b36ae19c9710aa83cb0fe759f860829f3bc21b869',
    '38c7e707a5bc53201232d2b6356e9f81e05dc3e86871658867c54ba23435d0db',
    '76dd53b59639a46c77d37393315fd62a0c9e4716b1615680222fba32af85853e',
    'fb753108272a76ee66361d4824cfe6973126726a091f31f5b8df689be0518eb5',
    'abf64a83fc8bb79e66dcf81470762964e78daeaa6ca4ee67f006e3034e33759a',
  ]
  const monday = Date.parse('2026-12-07')
  for (const [index, expected] of weeklyHashes.entries()) {
    const date = utcDate(monday + index * DAY_MS)
    const maze = generateMaze(date, 1)
    assert.equal(maze.size, 9 + 2 * index)
    assert.equal(
      createHash('sha256').update(JSON.stringify(maze.passages)).digest('hex'),
      expected,
      date,
    )
  }
  const legacyMazes = {
    '2026-12-06':
      'f248933da006c00f18ee1af7a4baf60db7a59594c2f233e37509bd0adbdeef2c',
    '2026-12-07':
      '3c32f34fea729e5c930a8ef0db5f4d162fe6e067c01c9445ca2329fdb8c68e83',
  }
  for (const [date, expected] of Object.entries(legacyMazes)) {
    const maze = generateMaze(date)
    assert.equal(
      createHash('sha256').update(JSON.stringify(maze)).digest('hex'),
      expected,
      date,
    )
  }
})

test('December 8 keeps the v2 layout and ranked replay after the v3 cutoff', () => {
  const maze = generateMaze('2026-12-08')
  assert.equal(maze.version, BRANCHING_MAZE_VERSION)
  assert.equal(maze.elements, undefined)
  assert.equal(
    createHash('sha256').update(JSON.stringify(maze)).digest('hex'),
    'cd3c4acff7cc0a3924680f430b946ce982828dd69ab3fedc908a1409b762593d',
  )
  const replay = replayRun(
    maze,
    '1.7d.td.eq.7f.m2.7f.te.ep.7e.m0.m2.1fe.10q.te.eq',
  )
  assert.equal(replay.timeMs, 2904)
  assert.equal(replay.elapsedMs, 2904)
  assert.equal(replay.segments.length, 16)
})

test('120 daily mazes and a week of training mazes meet the difficulty floors', () => {
  const first = Date.parse('2026-12-08')
  const cases = [
    ...Array.from({length: 120}, (_, index) => ({index, salt: undefined})),
    ...Array.from({length: 7}, (_, index) => ({index, salt: 'training-test'})),
  ]
  const dailyDurations: number[] = []
  const minInputs = [9, 11, 12, 15, 17, 18, 21]
  const minForks = [3, 3, 4, 5, 5, 6, 7]
  for (const {index, salt} of cases) {
    const date = utcDate(first + index * DAY_MS)
    const startedAt = performance.now()
    const maze = generateMaze(date, BRANCHING_MAZE_VERSION, salt)
    if (!salt) dailyDurations.push(performance.now() - startedAt)
    const day = (index + 1) % 7
    assert.equal(maze.size, 9 + 2 * day)
    assert.equal(maze.version, BRANCHING_MAZE_VERSION)
    assert.deepEqual(
      maze,
      generateMaze(date, BRANCHING_MAZE_VERSION, salt),
      date,
    )
    if (salt) {
      assert.notDeepEqual(
        maze.passages,
        generateMaze(date, BRANCHING_MAZE_VERSION).passages,
        date,
      )
      assert.notDeepEqual(
        maze.passages,
        generateMaze(date, BRANCHING_MAZE_VERSION, 'another-attempt').passages,
        date,
      )
    }

    const connected = new Set([maze.start])
    for (const cell of connected) {
      for (const direction of exits(maze, cell)) {
        const next = move(maze, cell, direction)
        assert.equal(move(maze, next, (direction + 2) % 4), cell)
        connected.add(next)
      }
    }
    assert.equal(connected.size, maze.size ** 2)
    assert.equal(
      [...connected].reduce((sum, cell) => sum + exits(maze, cell).length, 0),
      2 * (connected.size - 1),
    )
    const {log, timeMs} = routeLog(maze, 120)
    const replay = replayRun(maze, log)
    const route = solveMaze(maze)
    assert.equal(replay.timeMs, timeMs)
    assert.equal(
      replay.timeMs,
      (route.length - 1) * 66 + replay.segments.length * 120,
      date,
    )
    const inputFloor = minInputs[day]
    assert.ok(inputFloor !== undefined)
    assert.ok(replay.segments.length >= inputFloor, date)

    const routeCells = new Set(route)
    const forks = replay.segments.slice(1).filter(({path: [junction]}) =>
      exits(maze, junction).some(direction => {
        if (routeCells.has(move(maze, junction, direction))) return false
        const branch = traceCorridor(maze, junction, direction)
        assert.ok(branch)
        const steps = branch.path.length - 1
        return (
          steps >= 2 &&
          steps <= 6 &&
          exits(maze, branch.destination).length === 1
        )
      }),
    )
    const forkFloor = minForks[day]
    assert.ok(forkFloor !== undefined)
    assert.ok(forks.length >= forkFloor, date)
  }
  const median = dailyDurations.toSorted((a, b) => a - b)[60]
  assert.ok(
    median !== undefined && median < 50,
    `Median generation: ${median} ms`,
  )
})

test('an archived two-input replay keeps its original capped timing', () => {
  const maze = generateMaze('2026-12-07')
  const {segments, timeMs} = replayRun(maze, '2.1lu')
  assert.deepEqual(
    segments.map(({at, end}) => end - at),
    [520, 520],
  )
  assert.equal(timeMs, 1040)
})

test('new replays charge the full cost of a long detour in both directions', () => {
  // Use a stable layout so the timing fixture survives changes to v2 generation.
  const maze: Maze = {
    ...generateMaze('2026-12-17', 1),
    version: BRANCHING_MAZE_VERSION,
  }
  const {timeMs: best} = routeLog(maze)
  // This log takes a ten-cell dead end and returns.
  const {segments, timeMs} = replayRun(
    maze,
    '1.21d.21d.21e.4a1.10o.21c.m0.21e.181.1u2',
  )
  assert.equal(timeMs, best + 2 * 10 * 66)
  for (const {at, end, path} of segments)
    assert.equal(end - at, (path.length - 1) * 66)

  // The first glide exceeds the old cap, so a second input at 520 ms overlaps.
  assert.throws(() => replayRun(maze, '1.1lt'), /Invalid move timing/)
})

test('replay rejects walls, overlapping glides, incomplete runs, trailing moves and timeouts', () => {
  const maze = generateMaze('2026-12-07')
  const {log} = routeLog(maze)
  const [first = ''] = log.split('.')
  assert.equal(traceCorridor(maze, maze.start, 0), null)
  assert.throws(() => replayRun(maze, '0'), /hits a wall/)
  assert.throws(() => replayRun(maze, `${first}.0`), /Invalid move timing/)
  assert.throws(() => replayRun(maze, first), /does not reach the exit/)
  assert.throws(() => replayRun(maze, `${log}.0`), /Invalid move timing/)
  const lateMove = (MAX_TIME_MS * 4 + Number.parseInt(first, 36)).toString(36)
  assert.throws(() => replayRun(maze, lateMove), /timed out/)
  assert.throws(
    () => replayRun(maze, 'x'.repeat(MAX_LOG_LENGTH + 1)),
    /Invalid route log/,
  )
  assert.throws(() => replayRun(maze, '1..2'), /Invalid route log/)
})
