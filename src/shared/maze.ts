export type Maze = {
  date: string
  name: string
  size: number
  start: number
  exit: number
  passages: number[]
}

export const MAZE_VERSION = 1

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

function carve(size: number, random: () => number) {
  const passages = Array<number>(size * size).fill(0)
  const stack = [0]
  for (let index = stack.at(-1); index !== undefined; index = stack.at(-1)) {
    const available = DIRECTIONS.map((_, direction) => ({
      direction,
      next: neighbor(size, index, direction),
    })).filter(({next}) => next > 0 && !passages[next])

    const step = available.length
      ? available[Math.floor(random() * available.length)]
      : undefined
    if (!step) {
      stack.pop()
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

export function generateMaze(date: string, version = MAZE_VERSION): Maze {
  if (version !== 1) throw new Error('Unknown maze version.')
  if (!isDate(date)) throw new Error('Invalid puzzle date.')
  const day = DAYS[new Date(date).getUTCDay()]
  if (!day) throw new Error('Invalid puzzle date.')
  const {name, size, target} = day
  const random = seededRandom(`ghost-run/maze/v1/${date}`)
  let best: Maze | undefined
  let bestDistance = Infinity
  for (let i = 0; i < 32; i++) {
    const maze = {
      date,
      name,
      size,
      start: 0,
      exit: size * size - 1,
      passages: carve(size, random),
    }
    const distance = Math.abs(solveMaze(maze).length - 1 - target)
    if (distance < bestDistance) {
      best = maze
      bestDistance = distance
    }
    if (distance <= 4) break
  }
  if (!best) throw new Error('Maze generation failed.')
  return best
}
