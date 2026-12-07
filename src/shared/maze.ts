export const BRANCHING_MAZE_VERSION = 2

export type Maze = {
  date: string
  name: string
  size: number
  start: number
  exit: number
  passages: number[]
  version?: typeof BRANCHING_MAZE_VERSION // Version 1 mazes omit this field.
}

export type Path = [number, number, ...number[]]

export function mazeVersionForDate(date: string) {
  return date < '2026-12-08' ? 1 : BRANCHING_MAZE_VERSION
}

export const DIRECTIONS = [
  {x: 0, y: -1},
  {x: 1, y: 0},
  {x: 0, y: 1},
  {x: -1, y: 0},
]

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

function neighbor(size: number, index: number, direction: number) {
  const delta = DIRECTIONS[direction]
  if (!delta) return -1
  const x = (index % size) + delta.x
  const y = Math.floor(index / size) + delta.y
  return x >= 0 && x < size && y >= 0 && y < size ? y * size + x : -1
}

export function move(maze: Maze, index: number, direction: number) {
  if (!((maze.passages[index] ?? 0) & (1 << direction))) return -1
  return neighbor(maze.size, index, direction)
}

export function exits(maze: Maze, index: number) {
  return DIRECTIONS.flatMap((_, direction) =>
    move(maze, index, direction) >= 0 ? [direction] : [],
  )
}

export function directionBetween(size: number, from: number, to: number) {
  return DIRECTIONS.findIndex(
    (_, direction) => neighbor(size, from, direction) === to,
  )
}

// A turn follows the corridor, including bends, until the next decision point.
export function traceMove(maze: Maze, start: number, direction: number) {
  let current = move(maze, start, direction)
  if (current < 0) return null
  let previous = start
  const path: Path = [start, current]
  while (current !== maze.exit && current !== maze.start) {
    const back = directionBetween(maze.size, current, previous)
    const [onward, alternative] = exits(maze, current).filter(
      option => option !== back,
    )
    if (onward === undefined || alternative !== undefined) break
    previous = current
    current = move(maze, current, onward)
    path.push(current)
  }
  return {path, destination: current}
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
      const branch = traceMove(maze, cell, direction)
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
  version: number = mazeVersionForDate(date),
  trainingAttempt?: string,
): Maze {
  if (version !== 1 && version !== BRANCHING_MAZE_VERSION)
    throw new Error('Unknown maze version.')
  const {name, size, target} = mazeDay(date)
  const seed =
    trainingAttempt === undefined
      ? `ghost-run/maze/v${version}/${date}`
      : `ghost-run/training/v${version}/${date}/${trainingAttempt}`
  const random = seededRandom(seed)
  const branching = version === BRANCHING_MAZE_VERSION
  const layout: Omit<Maze, 'passages'> = {
    date,
    name,
    size,
    start: 0,
    exit: size * size - 1,
    ...(branching ? {version} : {}),
  }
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
