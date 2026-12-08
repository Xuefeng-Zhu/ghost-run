import type {Tile} from './elements.ts'
import {DIRECTIONS, exits, move, neighbor, traceCorridor} from './grid.ts'
import {placeElements} from './placement.ts'
import type {SignedTrap} from './traps.ts'

export {DIRECTIONS, directionBetween, exits, move} from './grid.ts'

export const BRANCHING_MAZE_VERSION = 2
export const ELEMENTS_MAZE_VERSION = 3

export type Maze = {
  date: string
  name: string
  size: number
  start: number
  exit: number
  passages: number[]
  version?: typeof BRANCHING_MAZE_VERSION | typeof ELEMENTS_MAZE_VERSION
  elements?: Record<number, Tile>
  traps?: SignedTrap[]
}

export type Path = [number, number, ...number[]]

export function mazeVersionForDate(date: string) {
  if (date < '2026-12-08') return 1
  if (date < '2026-12-09') return BRANCHING_MAZE_VERSION
  return ELEMENTS_MAZE_VERSION
}

const DAYS = [
  {name: 'Deep Grid', size: 21, target: 142},
  {name: 'Backstreets', size: 9, target: 28},
  {name: 'Switchyard', size: 11, target: 42},
  {name: 'Underpass', size: 13, target: 58},
  {name: 'Night Market', size: 15, target: 76},
  {name: 'The Cut', size: 17, target: 96},
  {name: 'Dead Signal', size: 19, target: 118},
]

export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false
  const date = new Date(value)
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  )
}

function seededRandom(seed: string) {
  let state = 2166136261
  for (const char of seed)
    state = Math.imul(state ^ char.charCodeAt(0), 16777619)
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let bits = Math.imul(state ^ (state >>> 15), state | 1)
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296
  }
}

function carve(size: number, random: () => number, branching: boolean) {
  const passages = Array<number>(size * size).fill(0)
  const stack = [0]
  while (stack.length) {
    let pick = stack.length - 1
    // Grow some passages from recent cells to interrupt long corridors.
    if (branching && pick > 0 && random() < 0.2)
      pick -= Math.floor(random() * Math.min(5, stack.length))
    const index = stack[pick]
    if (index === undefined) break
    const available = DIRECTIONS.map((_, direction) => ({
      direction,
      next: neighbor(size, index, direction),
    })).filter(({next}) => next > 0 && !passages[next])

    const step = available.length
      ? available[Math.floor(random() * available.length)]
      : undefined
    if (!step) {
      stack.splice(pick, 1)
      continue
    }

    const {direction, next} = step
    passages[index] = (passages[index] ?? 0) | (1 << direction)
    passages[next] = 1 << ((direction + 2) % 4)
    stack.push(next)
  }
  return passages
}

// Geometry-only route used before placing elements.
export function solveMaze(maze: Maze) {
  const previous = Array<number>(maze.passages.length).fill(-1)
  previous[maze.start] = maze.start
  const queue = [maze.start]
  for (const index of queue) {
    if (index === maze.exit) {
      const route = [index]
      for (
        let parent = previous[index];
        parent !== undefined && parent >= 0;
        parent = previous[parent]
      ) {
        route.push(parent)
        if (parent === maze.start) break
      }
      return route.reverse()
    }
    for (const direction of exits(maze, index)) {
      const next = move(maze, index, direction)
      if (previous[next] !== -1) continue
      previous[next] = index
      queue.push(next)
    }
  }
  return []
}

function hasEnoughDecisions(maze: Maze, route: number[]) {
  const routeCells = new Set(route)
  // A tree has one solution route. Each junction along it stops the glide.
  let inputs = 1
  let nearDeadEnds = 0
  for (const cell of route.slice(1, -1)) {
    const options = exits(maze, cell)
    if (options.length < 3) continue
    inputs++
    const hasDeadEnd = options.some(direction => {
      if (routeCells.has(move(maze, cell, direction))) return false
      const branch = traceCorridor(maze, cell, direction)
      return (
        branch &&
        branch.path.length >= 3 &&
        branch.path.length <= 7 &&
        exits(maze, branch.destination).length === 1
      )
    })
    if (hasDeadEnd) nearDeadEnds++
  }
  const previousMinimum = Math.floor((2 * maze.size) / 3)
  const minInputs = Math.ceil(previousMinimum * 1.5)
  return inputs >= minInputs && nearDeadEnds >= Math.floor(maze.size / 3)
}

export function mazeDay(date: string) {
  if (!isDate(date)) throw new Error('Invalid puzzle date.')
  const day = DAYS[new Date(date).getUTCDay()]
  if (!day) throw new Error('Invalid puzzle date.')
  return day
}

export function generateMaze(
  date: string,
  version?: number,
  trainingAttempt?: string,
): Maze {
  version ??=
    trainingAttempt === undefined
      ? mazeVersionForDate(date)
      : ELEMENTS_MAZE_VERSION
  if (
    version !== 1 &&
    version !== BRANCHING_MAZE_VERSION &&
    version !== ELEMENTS_MAZE_VERSION
  )
    throw new Error('Unknown maze version.')
  const {name, size, target} = mazeDay(date)
  const seed =
    trainingAttempt === undefined
      ? `ghost-run/maze/v${version}/${date}`
      : `ghost-run/training/v${version}/${date}/${trainingAttempt}`
  const layout: Omit<Maze, 'passages'> = {
    date,
    name,
    size,
    start: 0,
    exit: size * size - 1,
    ...(version === 1 ? {} : {version}),
  }
  if (version !== ELEMENTS_MAZE_VERSION)
    return generateLayout(layout, target, seed)

  const decorate = (attemptSeed: string) => {
    const maze = generateLayout(layout, target, attemptSeed)
    return placeElements(
      maze,
      solveMaze(maze),
      seededRandom(`${attemptSeed}/elements`),
    )
  }
  // Keep retries bounded. The fixed seeds give each weekday a reserve layout.
  for (let attempt = 0; attempt < 24; attempt++) {
    const maze = decorate(`${seed}/${attempt}`)
    if (maze) return maze
  }
  for (let attempt = 0; attempt < 16; attempt++) {
    const maze = decorate(`ghost-run/elements/reserve/${size}/${attempt}`)
    if (maze) return maze
  }
  throw new Error('Could not place maze elements.')
}

function generateLayout(
  layout: Omit<Maze, 'passages'>,
  target: number,
  seed: string,
): Maze {
  const {size} = layout
  const random = seededRandom(seed)
  const branching = layout.version !== undefined
  const attemptLimit = branching ? 64 : 32
  let best: Maze | undefined
  let bestDistance = Infinity
  for (let attempt = 0; attempt < attemptLimit; attempt++) {
    const maze = {...layout, passages: carve(size, random, branching)}
    const route = solveMaze(maze)
    if (branching && !hasEnoughDecisions(maze, route)) continue
    const distance = Math.abs(route.length - 1 - target)
    if (distance < bestDistance) {
      best = maze
      bestDistance = distance
    }
    if (distance <= 4) return maze
  }
  // This reserve seed meets both difficulty floors for all seven board sizes.
  return (
    best ?? {
      ...layout,
      passages: carve(
        size,
        seededRandom(`ghost-run/maze/v2/reserve/40/${size}`),
        branching,
      ),
    }
  )
}
