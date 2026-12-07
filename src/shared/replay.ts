import {directionBetween, exits, type Maze, move} from './maze.ts'

export type Input = {at: number; direction: number}
export type Path = [number, number, ...number[]]
export type Segment = {at: number; end: number; path: Path}

export const COUNTDOWN = [1000, 1000, 1000, 420] as const
export const COUNTDOWN_MS = COUNTDOWN.reduce<number>(
  (total, duration) => total + duration,
  0,
)
export const MAX_LOG_LENGTH = 50_000
export const MAX_TIME_MS = 60 * 60 * 1000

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

export function moveDuration(path: number[]) {
  return Math.min(520, (path.length - 1) * 66)
}

// Preserve replay timing while easing into and out of each glide.
export function segmentProgress({at, end, path}: Segment, time: number) {
  const last = path.length - 1
  const progress = Math.min(
    last,
    Math.max(0, ((time - at) / (end - at)) * last),
  )
  const cell = Math.floor(progress)
  if (cell === last || (cell > 0 && cell < last - 1)) return progress
  const fraction = progress - cell
  const eased = fraction * fraction * (3 - 2 * fraction)
  return cell + fraction * 0.62 + eased * 0.38
}

// Each base-36 integer packs the delta from the previous input and a two-bit direction.
export function encodeLog(actions: Input[]) {
  let previous = 0
  return actions
    .map(({at, direction}) => {
      const packed = (at - previous) * 4 + direction
      previous = at
      return packed.toString(36)
    })
    .join('.')
}

export function replayRun(maze: Maze, log: unknown) {
  if (
    typeof log !== 'string' ||
    log.length > MAX_LOG_LENGTH ||
    !/^[0-9a-z]{1,5}(?:\.[0-9a-z]{1,5})*$/.test(log)
  ) {
    throw new Error('Invalid route log.')
  }

  let at = 0
  let timeMs = 0
  let index = maze.start
  const segments = log.split('.').map(value => {
    const packed = parseInt(value, 36)
    at += Math.floor(packed / 4)
    if (
      !Number.isSafeInteger(at) ||
      at < timeMs ||
      at > MAX_TIME_MS ||
      index === maze.exit
    ) {
      throw new Error('Invalid move timing.')
    }

    const step = traceMove(maze, index, packed % 4)
    if (!step) throw new Error('A replay move hits a wall.')
    const {path, destination} = step
    timeMs = at + moveDuration(path)
    index = destination
    return {at, end: timeMs, path}
  })

  if (timeMs > MAX_TIME_MS) throw new Error('Run timed out.')
  if (index !== maze.exit) throw new Error('The route does not reach the exit.')
  return {segments, timeMs}
}
