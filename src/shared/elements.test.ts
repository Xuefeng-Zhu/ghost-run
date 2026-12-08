import assert from 'node:assert/strict'
import {test} from 'node:test'
import {routeLog} from '../test/route-log.ts'
import {DAY_MS, utcDate} from './api.ts'
import {elementKinds, type Tile} from './elements.ts'
import {directionBetween, move} from './grid.ts'
import {ELEMENTS_MAZE_VERSION, generateMaze, type Maze} from './maze.ts'
import {advance, startRunner} from './movement.ts'
import {encodeLog, replayRun, segmentProgress} from './replay.ts'
import {isRecoverable} from './routes.ts'

function fixture(
  edges: [number, number][],
  elements: Record<number, Tile>,
  start: number,
  exit: number,
): Maze {
  const size = 5
  const passages = Array<number>(size * size).fill(0)
  for (const [from, to] of edges) {
    const direction = directionBetween(size, from, to)
    assert.ok(direction >= 0)
    passages[from] = (passages[from] ?? 0) | (1 << direction)
    passages[to] = (passages[to] ?? 0) | (1 << ((direction + 2) % 4))
  }
  return {
    size,
    passages,
    elements,
    start,
    exit,
    date: '2026-12-09',
    name: 'Fixture',
    version: ELEMENTS_MAZE_VERSION,
  }
}

const line: [number, number][] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
]
const fork: [number, number][] = [
  [5, 6],
  [6, 7],
  [7, 8],
  [8, 9],
  [7, 12],
  [12, 17],
]

function log(...steps: [at: number, direction: number][]) {
  return encodeLog(steps.map(([at, direction]) => ({at, direction})))
}

test('portal replays hold at the entrance and land without crossing intervening cells', () => {
  const maze = fixture(
    [
      [0, 1],
      [1, 2],
      [21, 22],
      [22, 23],
    ],
    {
      2: {kind: 'portal', to: 21, group: 0},
      21: {kind: 'portal', to: 2, group: 0},
    },
    0,
    23,
  )
  const replay = replayRun(maze, log([0, 1], [212, 1]))
  const [portal] = replay.segments
  assert.ok(portal)
  assert.deepEqual(portal.path, [0, 1, 2, 21])
  assert.equal(portal.arrivals?.at(-1)?.effect, 'portal')
  assert.equal(segmentProgress(portal, 211), 2)
  assert.equal(segmentProgress(portal, 212), 3)
  assert.equal(replay.timeMs, 344)
  assert.throws(
    () => replayRun(maze, log([0, 1], [211, 1])),
    /Invalid move timing/,
  )
})

test('mud and boosts set the arrival times for live movement and replays', () => {
  const maze = fixture(
    [...line, [3, 8]],
    {1: {kind: 'mud'}, 2: {kind: 'boost'}},
    0,
    4,
  )
  const replay = replayRun(maze, log([0, 1], [238, 1]))
  const [glide] = replay.segments
  assert.ok(glide)
  assert.deepEqual(
    glide.arrivals?.map(({at}) => at),
    [132, 172, 238],
  )
  assert.equal(segmentProgress(glide, 66), 0.5)
  assert.equal(segmentProgress(glide, 152), 1.5)
  assert.equal(replay.timeMs, 304)
  assert.throws(
    () => replayRun(maze, log([0, 1], [198, 1])),
    /Invalid move timing/,
  )
})

test('an orb pays once even if revisited and cannot shorten a glide', () => {
  const maze = fixture(
    [...line, [2, 7], [7, 12]],
    {12: {kind: 'orb', bit: 1}},
    0,
    4,
  )
  const replay = replayRun(
    maze,
    log([0, 1], [132, 2], [264, 0], [396, 2], [528, 0], [660, 1]),
  )
  assert.equal(replay.elapsedMs, 792)
  assert.equal(replay.timeMs, 492)
  assert.equal(
    replay.segments
      .flatMap(segment => segment.arrivals ?? [])
      .filter(a => a.effect === 'orb').length,
    1,
  )
  assert.throws(
    () => replayRun(maze, log([0, 1], [132, 2], [263, 0])),
    /Invalid move timing/,
  )
  assert.equal(replayRun(maze, routeLog(maze).log).timeMs, 228)
  assert.equal(replayRun(maze, log([0, 1], [132, 1])).timeMs, 264)
})

test('one-way tiles can be crossed only in the arrow direction', () => {
  const maze = fixture(line, {2: {kind: 'oneWay', direction: 1}}, 0, 4)
  assert.equal(replayRun(maze, log([0, 1])).timeMs, 264)
  assert.throws(
    () => replayRun({...maze, start: 3, exit: 0}, log([0, 3])),
    /hits a wall/,
  )
})

test('a gate blocks moves until the key is collected on another branch', () => {
  const maze = fixture(
    [
      [5, 6],
      [6, 7],
      [7, 8],
      [8, 9],
      [6, 1],
      [6, 11],
      [11, 16],
    ],
    {7: {kind: 'gate'}, 16: {kind: 'key'}},
    5,
    9,
  )
  assert.throws(() => replayRun(maze, log([0, 1], [66, 1])), /hits a wall/)
  const replay = replayRun(maze, log([0, 1], [66, 2], [198, 0], [330, 1]))
  assert.equal(replay.timeMs, 528)
  assert.equal(replay.segments[1]?.arrivals?.at(-1)?.effect, 'key')
  assert.deepEqual(replay.segments[3]?.path, [6, 7, 8, 9])
})

test('ice overshoots a junction by one cell, stopping at the junction if straight is blocked', () => {
  const maze = fixture(fork, {6: {kind: 'ice'}}, 5, 17)
  const replay = replayRun(maze, log([0, 1], [198, 3], [264, 2]))
  assert.deepEqual(
    replay.segments.map(({path}) => path),
    [
      [5, 6, 7, 8],
      [8, 7],
      [7, 12, 17],
    ],
  )
  assert.equal(replay.timeMs, 396)
  const blocked = fixture(
    [
      [5, 6],
      [6, 7],
      [7, 2],
      [7, 12],
      [12, 17],
    ],
    maze.elements ?? {},
    5,
    17,
  )
  assert.equal(replayRun(blocked, log([0, 1], [132, 2])).timeMs, 264)
})

test('a conveyor pushes one cell at a stop and charges the extra cell', () => {
  const maze = fixture(fork, {7: {kind: 'conveyor', direction: 2}}, 5, 17)
  const replay = replayRun(maze, log([0, 1], [198, 2]))
  assert.deepEqual(
    replay.segments.map(({path}) => path),
    [
      [5, 6, 7, 12],
      [12, 17],
    ],
  )
  assert.equal(replay.timeMs, 264)
  assert.throws(
    () => replayRun(maze, log([0, 1], [132, 2])),
    /Invalid move timing/,
  )
  const passing = fixture(
    fork,
    {6: {kind: 'conveyor', direction: 3}, 7: {kind: 'conveyor', direction: 0}},
    5,
    17,
  )
  assert.deepEqual(
    advance(passing, startRunner(passing), 1, 0)?.segment.path,
    [5, 6, 7],
  )
})

test('120 daily layouts and a week of seeded training mazes are deterministic and recoverable', () => {
  const first = Date.parse('2026-12-09')
  const rotation = [
    {portal: 7, mud: 5, boost: 5, orb: 3, ice: 2},
    {portal: 2, mud: 2, ice: 1},
    {portal: 2, boost: 2, orb: 1},
    {portal: 3, mud: 3, oneWay: 1, key: 1, gate: 1},
    {boost: 3, orb: 2, oneWay: 2, conveyor: 1},
    {portal: 4, boost: 4, ice: 2, conveyor: 2},
    {portal: 5, mud: 4, oneWay: 2, key: 1, gate: 1},
  ]
  const durations: number[] = []
  for (let i = 0; i < 127; i++) {
    const training = i >= 120
    const date = utcDate(first + (training ? i - 122 : i) * DAY_MS)
    const salt = training ? 'attempt-a' : undefined
    const start = performance.now()
    const maze = generateMaze(date, undefined, salt)
    if (!training) durations.push(performance.now() - start)
    assert.deepEqual(maze, generateMaze(date, undefined, salt), date)
    assert.equal(maze.version, ELEMENTS_MAZE_VERSION, date)
    assert.ok(maze.elements, date)
    if (training) {
      const other = generateMaze(date, undefined, 'attempt-b')
      assert.notDeepEqual(maze.passages, other.passages, date)
    }
    assert.equal(maze.elements[maze.start], undefined, date)
    assert.equal(maze.elements[maze.exit], undefined, date)
    const counts: Record<string, number> = {}
    for (const [cell, tile] of Object.entries(maze.elements)) {
      counts[tile.kind] = (counts[tile.kind] ?? 0) + 1
      if (tile.kind === 'portal') {
        const visited = new Set([Number(cell)])
        let next = tile.to
        while (!visited.has(next)) {
          visited.add(next)
          const pad: Tile | undefined = maze.elements[next]
          assert.ok(pad?.kind === 'portal' && pad.group === tile.group, date)
          next = pad.to
        }
        assert.equal(next, Number(cell), date)
        assert.ok(visited.size === 2 || visited.size === 3, date)
      } else if (tile.kind === 'oneWay' || tile.kind === 'conveyor') {
        assert.ok(move(maze, Number(cell), tile.direction) >= 0, date)
      }
    }
    const day = new Date(date).getUTCDay()
    assert.deepEqual(counts, rotation[day], date)
    assert.equal(
      elementKinds(date).length,
      Object.keys(counts).length - Number(Boolean(counts.key)),
      date,
    )
    assert.ok(isRecoverable(maze), date)
    const route = routeLog(maze)
    const replay = replayRun(maze, route.log)
    assert.ok(replay.segments.length >= Math.floor((maze.size * 2) / 3), date)
    assert.equal(replay.timeMs, route.timeMs, date)
    assert.equal(replay.elapsedMs, route.elapsedMs, date)
  }
  const median = durations.toSorted((a, b) => a - b)[60]
  assert.ok(
    median !== undefined && median < 75,
    `Median generation: ${median} ms`,
  )
})
