import type {Maze, Path} from './maze.ts'

export const DIRECTIONS = [
  {x: 0, y: -1},
  {x: 1, y: 0},
  {x: 0, y: 1},
  {x: -1, y: 0},
]

export function neighbor(size: number, index: number, direction: number) {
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
export function traceCorridor(maze: Maze, start: number, direction: number) {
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
